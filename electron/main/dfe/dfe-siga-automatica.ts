import { sql } from 'drizzle-orm'
import { BUILTIN_SERVICE_IDS } from '../../../shared/constants'
import type { AppDatabase } from '../db/database'
import { listClients } from '../db/repositories/clients'
import { logger } from '../logger'
import * as documentsRepo from './repositories/dfe-documents'
import { executarColetaSiga, type SigaXlsxFonte } from './dfe-siga-coleta'
import { SigaNaoContribuinteError } from './dfe-siga-sessao-fonte'
import { verificarMemoriaEmpresa } from './siga-driver'
import { listDfeLinkedCertificateCandidates, resolveDfeAnchorCnpj } from './dfe-transport'
import type { SigaChaveExtraida } from './dfe-siga-xlsx'
import { withCompanyLease } from './dfe-company-lease'
import type { MandatoRuntime } from './dfe-saida-status'

/**
 * Coleta automática de chaves de acesso de saída (SAÍDA/EMISSOR) do SIGA.
 *
 * Fluxo (100% por baixo dos panos, sem UI):
 *   1. por empresa elegível (PJ ativa com e-CNPJ vinculado no cofre), executar
 *      a coleta via `fonte` (falha fechada se não calibrada);
 *   2. as chaves válidas alimentam a fila do portal CE (`dfe_portal_jobs`,
 *      origem 'siga-xlsx') e criam o registro do documento com status
 *      COLETANDO (autorizada/cancelada) ou DENEGADO (denegada);
 *   3. o download no portal e a ingestão posterior atualizam o status.
 *
 * Modelos em prioridade: NF-e (55) antes de NFC-e (65).
 */

export interface SigaAutomaticaTickDeps {
  db: AppDatabase
  /** Fonte SIGA; ausente = tick registrado como não calibrado (nada roda). */
  fonte?: SigaXlsxFonte
  now?: () => number
  /** Restringe a estas empresas (disparo manual). Omitido = todas as elegíveis. */
  companyIds?: string[]
  /** Modelos consultados, em prioridade (default 55 e 65). */
  modelos?: Array<'55' | '65'>
  /** Janela de competências (AAAA-MM) repassada à fonte. */
  periodoIni?: string
  periodoFim?: string
  /**
   * Teto de empresas por tick (worker). A ordem é a menos recentemente
   * atendida no SIGA, para rotacionar sem martelar o portal.
   */
  maxEmpresas?: number
  /**
   * Mandato em runtime. Numa ação manual o bloqueio NÃO é contornado: empresa
   * pausada ou fora de `shadow` é devolvida no resumo com o motivo, sem abrir
   * sessão.
   */
  mandato?: MandatoRuntime
}

export interface SigaEmpresaModeloResumo {
  modelo: '55' | '65'
  layout: 'indicadores' | 'analitico' | null
  chavesUnicas: number
  enfileiradas: number
  rejeitadas: number
  diagnosticos: string[]
}

export interface SigaEmpresaResumo {
  companyId: string
  enfileiradas: number
  coletando: number
  denegados: number
  /** A empresa não aparece como contribuinte no SIGA: nada a coletar. */
  naoContribuinte?: boolean
  /** A empresa foi pulada pelo mandato (pausa/modo), sem abrir sessão. */
  bloqueada?: boolean
  /** Motivo da falha da empresa (null = coleta concluída). */
  erro: string | null
  modelos: SigaEmpresaModeloResumo[]
}

export interface SigaAutomaticaTickResult {
  empresas: number
  enfileiradas: number
  coletando: number
  denegados: number
  /** Quantidade de empresas que falharam nesta rodada. */
  erros: number
  /** Empresas que não são contribuintes no SIGA (não é falha). */
  semContribuinte: number
  status: 'ok' | 'não-calibrada' | 'sem-empresas'
  /** Contagens por empresa processada (alimenta o dock da busca). */
  porEmpresa: SigaEmpresaResumo[]
  /** Empresas puladas pelo mandato nesta chamada (só quando > 0). */
  bloqueadas?: number
}

const MODELOTIPO: Record<'55' | '65', { modelo: '55' | '65'; tipo: string }> = {
  '55': { modelo: '55', tipo: 'NF-e' },
  '65': { modelo: '65', tipo: 'NFC-e' },
}

/** Cria (ou confirma) o registro do documento para uma chave coletada. */
function registrarDocumentoPendente(
  db: AppDatabase,
  input: { companyId: string; chave: SigaChaveExtraida; consultaCnpj?: string | null },
): void {
  const meta = MODELOTIPO[input.chave.modelo]
  const status =
    input.chave.situacao === 'cancelada'
      ? 'CANCELADO'
      : input.chave.situacao === 'denegada'
        ? 'DENEGADO'
        : 'COLETANDO'
  // Proveniência: a coleta SIGA é feita pelo CNPJ-âncora da empresa (que pode
  // ser o e-CNPJ da contabilidade vinculado ao cliente). Gravar esse CNPJ como
  // consulta preserva a rastreabilidade e evita que a nota seja tratada como
  // coletada pelo próprio emitente quando não for.
  documentsRepo.upsert(db, {
    companyId: input.companyId,
    chaveAcesso: input.chave.chaveAcesso,
    modelo: meta.modelo,
    tipo: meta.tipo,
    status,
    emitenteCnpj: input.chave.emitenteCnpj,
    consultaCnpj: input.consultaCnpj ?? null,
  })
}

/**
 * Última sessão SIGA aberta por cliente. Alimenta a rotação do teto por tick:
 * quem foi atendido há mais tempo vem primeiro.
 */
function ultimaSessaoSigaPorCliente(db: AppDatabase): Map<string, string> {
  const mapa = new Map<string, string>()
  try {
    const linhas = db.all<{ client_id: string; ultimo: string }>(
      sql`select client_id, max(opened_at) as ultimo from sessions
          where service_id = ${BUILTIN_SERVICE_IDS.sigaSefazCe}
          group by client_id`,
    )
    for (const linha of linhas) mapa.set(linha.client_id, linha.ultimo)
  } catch {
    /* tabela ausente em teste: sem histórico */
  }
  return mapa
}

export interface SigaEmpresaElegivel {
  companyId: string
  document: string
  anchor: string
}

/**
 * Empresas elegíveis para a coleta SIGA: PJ ativa, UF=CE, documento válido,
 * e-CNPJ vinculado e CNPJ-âncora resolvido. Com `maxEmpresas`, rotaciona pela
 * última sessão SIGA de cada empresa (menos recente primeiro).
 */
export function listarEmpresasElegiveisSiga(
  db: AppDatabase,
  maxEmpresas?: number,
  companyIds?: string[],
  /**
   * Filtro aplicado ANTES do teto por tick. O worker usa para excluir
   * empresas pausadas/`off` da rotação: uma empresa bloqueada não pode
   * consumir a vaga de quem pode coletar.
   */
  filtrar?: (companyId: string) => boolean,
): SigaEmpresaElegivel[] {
  const restritas = companyIds ? new Set(companyIds) : null
  // UF do endereço decide o portal estadual: o SIGA é da SEFAZ-CE. Empresa
  // sem UF preenchida também fica de fora (fail-closed: nunca coleta no
  // portal errado).
  let clientes = listClients(db).filter(
    (c) =>
      c.type === 'PJ' &&
      c.status === 'active' &&
      (c.uf ?? '').toUpperCase() === 'CE' &&
      (c.document ?? '').replace(/\D/g, '').length === 14 &&
      (!restritas || restritas.has(c.id)) &&
      (!filtrar || filtrar(c.id)),
  )
  // Teto por tick com rotação pelo menos recentemente atendido: evita saturar
  // o SIGA (503) e garante que todas as empresas sejam visitadas ao longo do dia.
  if (maxEmpresas && clientes.length > maxEmpresas) {
    const ultima = ultimaSessaoSigaPorCliente(db)
    clientes = [...clientes]
      .sort((a, b) => (ultima.get(a.id) ?? '').localeCompare(ultima.get(b.id) ?? ''))
      .slice(0, maxEmpresas)
  }
  const elegiveis: SigaEmpresaElegivel[] = []
  for (const cliente of clientes) {
    // Elegível: precisa de e-CNPJ vinculado no cofre (o certificado é usado
    // para entrar no SIGA e para o download no portal CE).
    if (listDfeLinkedCertificateCandidates(db, cliente.id).length === 0) continue
    const anchor = resolveDfeAnchorCnpj(db, cliente.id, cliente.document)
    if (!anchor) continue
    elegiveis.push({ companyId: cliente.id, document: cliente.document ?? '', anchor })
  }
  return elegiveis
}

export async function runSigaAutomaticoTick(
  deps: SigaAutomaticaTickDeps,
): Promise<SigaAutomaticaTickResult> {
  if (!deps.fonte) {
    return {
      empresas: 0,
      enfileiradas: 0,
      coletando: 0,
      denegados: 0,
      erros: 0,
      semContribuinte: 0,
      status: 'não-calibrada',
      porEmpresa: [],
    }
  }
  const todasElegiveis = listarEmpresasElegiveisSiga(deps.db, deps.maxEmpresas, deps.companyIds)
  // Mandato: ação manual também não fura pausa nem modo. Empresa bloqueada
  // volta no resumo com o motivo, sem sessão e sem tentativa.
  const elegiveis: SigaEmpresaElegivel[] = []
  const bloqueadas: SigaEmpresaResumo[] = []
  for (const empresa of todasElegiveis) {
    const estado = deps.mandato?.estado(empresa.companyId)
    if (estado && (estado.pausada || estado.modo !== 'shadow')) {
      bloqueadas.push({
        companyId: empresa.companyId,
        enfileiradas: 0,
        coletando: 0,
        denegados: 0,
        bloqueada: true,
        erro: estado.motivo ?? `Modo ${estado.modo}: a lane antiga não coleta esta empresa.`,
        modelos: [],
      })
      continue
    }
    elegiveis.push(empresa)
  }
  const modelos = [...new Set(deps.modelos ?? ['55', '65'])].filter(
    (m): m is '55' | '65' => m === '55' || m === '65',
  )
  const resultado: SigaAutomaticaTickResult = {
    empresas: 0,
    enfileiradas: 0,
    coletando: 0,
    denegados: 0,
    erros: 0,
    semContribuinte: 0,
    status: 'ok',
    porEmpresa: [],
  }
  for (const { companyId, document, anchor } of elegiveis) {
    resultado.empresas += 1
    const daEmpresa: SigaEmpresaResumo = {
      companyId,
      enfileiradas: 0,
      coletando: 0,
      denegados: 0,
      erro: null,
      modelos: [],
    }
    // Verificar memória de não-contribuinte (24h TTL) antes de tentar coleta
    const memoriaNaoContribuinteEmpresa = verificarMemoriaEmpresa(anchor, Date.now())
    if (memoriaNaoContribuinteEmpresa) {
      // Empresa já foi verificada como não-contribuinte - não tentar novamente
      daEmpresa.naoContribuinte = true
      daEmpresa.erro = 'Empresa já verificada como não contribuinte no SIGA (memorizado)'
      daEmpresa.modelos = []
      resultado.semContribuinte += 1
      continue
    }
    try {
      const resumo = await withCompanyLease(deps.db, companyId, () =>
        executarColetaSiga({
          db: deps.db,
          fonte: deps.fonte!,
          companyId,
          cnpj: anchor,
          cnpjsPermitidos: [...new Set([anchor, document.replace(/\D/g, '')])].filter((c) =>
            /^\d{14}$/.test(c),
          ),
          modelos,
          periodoIni: deps.periodoIni,
          periodoFim: deps.periodoFim,
        }),
      )
      if (!resumo) {
        // Mesmo lease durável do worker/orquestrador: uma execução por empresa.
        daEmpresa.erro = 'empresa ocupada por outra coleta'
        resultado.erros += 1
        continue
      }
      daEmpresa.modelos = resumo.modelos.map((modeloResumo) => ({
        modelo: modeloResumo.modelo,
        layout: modeloResumo.layout,
        chavesUnicas: modeloResumo.chavesUnicas,
        enfileiradas: modeloResumo.enfileiradas,
        rejeitadas: modeloResumo.rejeitadas,
        diagnosticos: modeloResumo.diagnosticos.slice(0, 10),
      }))
      for (const modeloResumo of resumo.modelos) {
        resultado.enfileiradas += modeloResumo.enfileiradas
        daEmpresa.enfileiradas += modeloResumo.enfileiradas
        for (const chave of modeloResumo.chaves) {
          if (chave.situacao === 'denegada') {
            resultado.denegados += 1
            daEmpresa.denegados += 1
          } else {
            resultado.coletando += 1
            daEmpresa.coletando += 1
          }
          registrarDocumentoPendente(deps.db, {
            companyId,
            chave,
            consultaCnpj: anchor,
          })
        }
      }
    } catch (err) {
      // Não é contribuinte no SIGA: veredito, não falha. A empresa é pulada e
      // o tick segue; a UI mostra o motivo informativo em vez de erro.
      if (err instanceof SigaNaoContribuinteError) {
        daEmpresa.naoContribuinte = true
        resultado.semContribuinte += 1
        logger.info('dfe.siga_automatica.nao_contribuinte', { companyId })
      } else {
        // Falha por empresa não derruba o tick, mas fica registrada no log e no
        // resumo devolvido (antes só existia console.warn, invisível no app).
        const mensagem = err instanceof Error ? err.message : String(err)
        daEmpresa.erro = mensagem.slice(0, 300)
        resultado.erros += 1
        logger.warn('dfe.siga_automatica.failed', {
          companyId,
          message: mensagem.slice(0, 500),
        })
      }
    } finally {
      resultado.porEmpresa.push(daEmpresa)
      // Uma linha por empresa: contagens e diagnóstico (nunca chave/token).
      logger.info('dfe.siga_automatica.empresa', {
        companyId: daEmpresa.companyId,
        enfileiradas: daEmpresa.enfileiradas,
        coletando: daEmpresa.coletando,
        denegados: daEmpresa.denegados,
        erro: daEmpresa.erro,
        modelos: daEmpresa.modelos
          .map(
            (m) =>
              `${m.modelo}:${m.layout ?? '-'}:chaves=${m.chavesUnicas}:fila=${m.enfileiradas}:rej=${m.rejeitadas}${
                m.diagnosticos.length ? `:${m.diagnosticos.slice(0, 3).join('+')}` : ''
              }`,
          )
          .join(' '),
      })
    }
  }
  if (bloqueadas.length > 0) {
    resultado.bloqueadas = bloqueadas.length
    resultado.porEmpresa.push(...bloqueadas)
  }
  if (resultado.empresas === 0) {
    resultado.status = 'sem-empresas'
  }
  return resultado
}
