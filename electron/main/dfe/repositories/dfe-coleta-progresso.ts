import { and, desc, eq, inArray, lte, notInArray, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { getClient } from '../../db/repositories/clients'
import { dfeChaveJobs, dfeStatusChecks } from '../../db/schema'
import { dueWhere } from './dfe-chave-jobs'

/**
 * Progresso de coleta por chave, para a UI mostrar o que está acontecendo de
 * verdade (em vez de um "Coletando" eterno). Lê as duas filas duráveis do
 * fluxo DF-e: `dfe_chave_jobs` (recuperação por chave) e `dfe_status_checks`
 * (consulta de situação).
 */

/** Modelos DF-e acompanhados pela Central (NF-e, CT-e/CT-e OS e MDF-e). */
const MODELOS_DFE = ['55', '57', '58', '67'] as const

/** Origens da coleta legada (SIGA/SVRS/portal CE): fora da fila DF-e. */
const ORIGENS_LEGADAS = ['siga-xlsx', 'portal-backfill', 'documento-resumo', 'validacao-svrs']

/** Modelo embutido na chave (posições 21–22, base 1) pertence ao fluxo DF-e. */
function modeloDfeValido() {
  return inArray(sql<string>`substr(${dfeChaveJobs.chaveAcesso}, 21, 2)`, [...MODELOS_DFE])
}

function origemDfeValida() {
  return notInArray(dfeChaveJobs.origem, ORIGENS_LEGADAS)
}

/** Restringe as consultas da fila ao escopo DF-e (modelo e origem válidos). */
function filtroDfe() {
  return [modeloDfeValido(), origemDfeValida()]
}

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
  /** Fila que forneceu a informação: chave | status. */
  fonte: 'chave' | 'status'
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

  // A fila que baixa o XML (chave) manda mais que a consulta de situação:
  // esta última só confirma o estado fiscal, nunca a chegada do arquivo. Sem
  // a precedência, uma linha de status mais recente esconderia um download em
  // andamento.
  const PRIORIDADE: Record<DfeColetaProgresso['fonte'], number> = { chave: 2, status: 1 }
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
      and(
        ...(escopo ? [eq(dfeChaveJobs.companyId, escopo)] : []),
        inArray(dfeChaveJobs.chaveAcesso, limpas),
        ...filtroDfe(),
      ),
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

/**
 * Nota candidata do momento: o job que a fila de chaves está processando AGORA
 * (status `consultando`) ou, se nada está em voo, o próximo que o worker vai
 * pegar (mesma ordem FIFO de `listDue`). A UI mostra essa legenda para o
 * usuário ver progresso real, não só um spinner.
 *
 * `posicao`/`naFila` contam a fila devida no instante da consulta; a chave é
 * mascarada na UI, nunca logada inteira.
 */
export interface DfeColetaCandidato {
  chaveAcesso: string
  empresa: string
  /** Modelo pela chave (55/57/58/67). */
  modelo: string
  numero: string | null
  serie: string | null
  fase: DfeColetaFase
  detalhe: string | null
  tentativas: number
  proximaEm: string | null
  atualizadoEm: string | null
  /** 1 = é o job em execução ou o próximo da fila. */
  posicao: number
  /** Tamanho da fila devida (inclui o candidato em execução). */
  naFila: number
  /** Há um job com claim ativo neste instante. */
  executando: boolean
}

/** Campos número/série no layout da chave de NF-e (modelo 55). */
function numeroSerieDaChave(
  chave: string,
  modelo: string,
): { numero: string | null; serie: string | null } {
  if (modelo !== '55') return { numero: null, serie: null }
  const serie = String(Number(chave.slice(22, 25)))
  const numero = String(Number(chave.slice(25, 34)))
  return { numero, serie }
}

export function candidatoDaFila(
  db: AppDatabase,
  companyId: string | null | undefined,
  agoraIso: string,
): DfeColetaCandidato | null {
  const escopo = companyId && companyId !== 'all' ? companyId : null
  const ativo = db
    .select()
    .from(dfeChaveJobs)
    .where(
      and(
        ...(escopo ? [eq(dfeChaveJobs.companyId, escopo)] : []),
        eq(dfeChaveJobs.status, 'consultando'),
        ...filtroDfe(),
      ),
    )
    .orderBy(desc(dfeChaveJobs.updatedAt))
    .get()
  const proximo = ativo
    ? null
    : db
        .select()
        .from(dfeChaveJobs)
        .where(
          and(
            ...(escopo ? [eq(dfeChaveJobs.companyId, escopo)] : []),
            dueWhere(agoraIso),
            ...filtroDfe(),
          ),
        )
        .orderBy(dfeChaveJobs.createdAt)
        .limit(1)
        .get()
  const job = ativo ?? proximo
  if (!job) return null
  const fila =
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeChaveJobs)
      .where(
        and(
          ...(escopo ? [eq(dfeChaveJobs.companyId, escopo)] : []),
          dueWhere(agoraIso),
          ...filtroDfe(),
        ),
      )
      .get()?.n ?? 0
  const antes = ativo
    ? 0
    : (db
        .select({ n: sql<number>`count(*)` })
        .from(dfeChaveJobs)
        .where(
          and(
            ...(escopo ? [eq(dfeChaveJobs.companyId, escopo)] : []),
            dueWhere(agoraIso),
            lte(dfeChaveJobs.createdAt, job.createdAt),
            ...filtroDfe(),
          ),
        )
        .get()?.n ?? 0)
  const modelo = job.chaveAcesso.slice(20, 22)
  const empresa = getClient(db, job.companyId)?.name ?? ''
  return {
    chaveAcesso: job.chaveAcesso,
    empresa,
    modelo,
    ...numeroSerieDaChave(job.chaveAcesso, modelo),
    fase: faseDaChave(job.status, job.nextRetryAt ?? null),
    detalhe: job.lastError ?? (job.cstat ? `cStat ${job.cstat}` : null),
    tentativas: job.attempts ?? 0,
    proximaEm: job.nextRetryAt ?? null,
    atualizadoEm: job.updatedAt ?? null,
    posicao: ativo ? 1 : Math.max(1, antes),
    naFila: fila + (ativo ? 1 : 0),
    executando: Boolean(ativo),
  }
}
