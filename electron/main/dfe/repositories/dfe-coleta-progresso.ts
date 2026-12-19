import { and, eq, inArray } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeChaveJobs, dfePortalJobs, dfeStatusChecks } from '../../db/schema'

/**
 * Progresso de coleta por chave, para a UI mostrar o que está acontecendo de
 * verdade (em vez de um "Coletando" eterno). Lê as três filas duráveis:
 * `dfe_chave_jobs` (DF-e/SVRS), `dfe_portal_jobs` (portal CE) e
 * `dfe_status_checks` (consulta de situação).
 */
export type DfeColetaFase =
  | 'na-fila'
  | 'consultando'
  | 'baixando'
  | 'aguardando'
  | 'bloqueado'
  | 'concluido'
  | 'sem-acesso'
  | 'erro'

export interface DfeColetaProgresso {
  chaveAcesso: string
  fase: DfeColetaFase
  /** Fila que forneceu a informação: chave | portal | status. */
  fonte: 'chave' | 'portal' | 'status'
  /** Texto curto e humano (nunca contém chave/CNPJ completos). */
  detalhe: string | null
  /** Próxima tentativa agendada (ISO) ou null. */
  proximaEm: string | null
  tentativas: number
  atualizadoEm: string | null
}

function faseDaChave(status: string, nextRetryAt: string | null): DfeColetaFase {
  switch (status) {
    case 'pendente':
      return 'na-fila'
    case 'consultando':
      return 'consultando'
    case 'baixado':
    case 'evento':
      return 'concluido'
    case 'aguardando_ciencia':
      return 'aguardando'
    case 'sem_acesso':
    case 'nao_distribuivel':
      return 'sem-acesso'
    case 'bloqueado':
      return 'bloqueado'
    case 'nao_encontrado':
      return 'erro'
    case 'erro':
      return nextRetryAt ? 'aguardando' : 'erro'
    case 'portal':
      return 'baixando'
    case 'cancelado':
      return 'erro'
    default:
      return 'na-fila'
  }
}

function faseDoPortal(status: string, nextRetryAt: string | null): DfeColetaFase {
  switch (status) {
    case 'pendente':
      return 'na-fila'
    case 'baixando':
      return 'baixando'
    case 'importado':
    case 'ja_arquivado':
      return 'concluido'
    case 'captcha':
      // O portal CE com captcha está fora do fluxo automático; a chave é
      // migrada para o SVRS, então isso não é um bloqueio da SEFAZ.
      return 'aguardando'
    case 'erro':
      return nextRetryAt ? 'aguardando' : 'erro'
    case 'cancelado':
      return 'erro'
    default:
      return 'na-fila'
  }
}

function faseDoStatus(situacao: string): DfeColetaFase {
  if (situacao === 'consultando') return 'consultando'
  if (situacao === 'bloqueada') return 'bloqueado'
  if (situacao === 'erro') return 'aguardando'
  // A consulta de situação NUNCA baixa o XML: mesmo "autorizada", o documento
  // continua aguardando o arquivo. Só o status do PRÓPRIO documento (COMPLETO)
  // pode ser exibido como concluído.
  return 'aguardando'
}

/**
 * Progresso das chaves pedidas. Devolve uma linha por chave conhecida; chaves
 * sem nenhum registro ficam fora do mapa (a UI cai no rótulo padrão).
 */
export function progressoPorChaves(
  db: AppDatabase,
  companyId: string | null | undefined,
  chaves: string[],
): DfeColetaProgresso[] {
  const limpas = [
    ...new Set(chaves.map((c) => c.replace(/\D/g, '')).filter((c) => c.length === 44)),
  ]
  if (limpas.length === 0) return []
  const escopo = companyId && companyId !== 'all' ? companyId : null
  const saida = new Map<string, DfeColetaProgresso>()

  // A fila que baixa o XML (chave/portal) manda mais que a consulta de
  // situação: esta última só confirma o estado fiscal, nunca a chegada do
  // arquivo. Sem a precedência, uma linha de status mais recente esconderia
  // um download em andamento.
  const PRIORIDADE: Record<DfeColetaProgresso['fonte'], number> = { chave: 3, portal: 2, status: 1 }
  const registrar = (p: DfeColetaProgresso): void => {
    const atual = saida.get(p.chaveAcesso)
    if (
      !atual ||
      PRIORIDADE[p.fonte] > PRIORIDADE[atual.fonte] ||
      (PRIORIDADE[p.fonte] === PRIORIDADE[atual.fonte] &&
        String(p.atualizadoEm ?? '') >= String(atual.atualizadoEm ?? ''))
    ) {
      saida.set(p.chaveAcesso, p)
    }
  }

  const jobsChave = db
    .select()
    .from(dfeChaveJobs)
    .where(
      escopo
        ? and(eq(dfeChaveJobs.companyId, escopo), inArray(dfeChaveJobs.chaveAcesso, limpas))
        : inArray(dfeChaveJobs.chaveAcesso, limpas),
    )
    .all()
  for (const j of jobsChave) {
    registrar({
      chaveAcesso: j.chaveAcesso,
      fase: faseDaChave(j.status, j.nextRetryAt ?? null),
      fonte: 'chave',
      detalhe: j.lastError ?? (j.cstat ? `cStat ${j.cstat}` : null),
      proximaEm: j.nextRetryAt ?? null,
      tentativas: j.attempts ?? 0,
      atualizadoEm: j.updatedAt ?? null,
    })
  }

  const jobsPortal = db
    .select()
    .from(dfePortalJobs)
    .where(
      escopo
        ? and(eq(dfePortalJobs.companyId, escopo), inArray(dfePortalJobs.chaveAcesso, limpas))
        : inArray(dfePortalJobs.chaveAcesso, limpas),
    )
    .all()
  for (const j of jobsPortal) {
    registrar({
      chaveAcesso: j.chaveAcesso,
      fase: faseDoPortal(j.status, j.nextRetryAt ?? null),
      fonte: 'portal',
      detalhe: j.lastError ?? (j.httpStatus ? `HTTP ${j.httpStatus}` : null),
      proximaEm: j.nextRetryAt ?? null,
      tentativas: j.attempts ?? 0,
      atualizadoEm: j.updatedAt ?? null,
    })
  }

  const checks = db
    .select()
    .from(dfeStatusChecks)
    .where(
      escopo
        ? and(eq(dfeStatusChecks.companyId, escopo), inArray(dfeStatusChecks.chaveAcesso, limpas))
        : inArray(dfeStatusChecks.chaveAcesso, limpas),
    )
    .all()
  for (const c of checks) {
    registrar({
      chaveAcesso: c.chaveAcesso,
      fase: faseDoStatus(c.situacao),
      fonte: 'status',
      detalhe: c.xmotivo ?? c.lastError ?? (c.cstat ? `cStat ${c.cstat}` : null),
      proximaEm: c.proximaConsultaAt ?? null,
      tentativas: c.attempts ?? 0,
      atualizadoEm: c.ultimaConsultaAt ?? c.updatedAt ?? null,
    })
  }

  return [...saida.values()]
}
