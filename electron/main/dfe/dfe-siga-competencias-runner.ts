import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import { logger } from '../logger'
import { withCompanyLease, renewCompanyLease } from './dfe-company-lease'
import { executarColetaSiga, type SigaXlsxFonte } from './dfe-siga-coleta'
import {
  classificarFalhaSiga,
  createSigaSessaoFonte,
  mascararSegredos,
  mesesDoPeriodo,
  SigaNaoContribuinteError,
  type SigaSessaoManager,
} from './dfe-siga-sessao-fonte'
import { escolherCertificadoSiga, resolveDfeAnchorCnpj } from './dfe-transport'
import * as competenciasRepo from './repositories/dfe-siga-competencias'
import * as recuperacaoRepo from './repositories/dfe-siga-recuperacao'

/**
 * Orquestração durável da coleta SIGA por competência.
 *
 * - O planejador garante uma linha por empresa+modelo+mês (nunca o futuro).
 * - O runner processa as linhas devidas agrupadas por empresa: UMA sessão SIGA
 *   por empresa (cache da fonte), status gravado mês a mês, falha de um mês não
 *   derruba os outros (eles continuam na fila).
 * - Mês corrente nunca fecha: fica `parcial` e é reconsultado no dia seguinte.
 */

/** Teto de um plano (20 anos), igual ao limite de recuperação do DF-e. */
export const MAX_MESES_PLANO = 240
/** Backoff por competência que falhou (5 min, 15 min, 1 h, 6 h). */
const BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 6 * 60 * 60_000]
/** TTL do lease de empresa renovado a cada mês processado. */
const LEASE_TTL_MS = 10 * 60_000

export function mesCorrente(agora: Date = new Date()): string {
  return `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}`
}

function amanhaCedo(agora: Date): string {
  const amanha = new Date(agora.getTime() + 24 * 60 * 60_000)
  amanha.setHours(3, 0, 0, 0)
  return amanha.toISOString()
}

function backoffMs(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts, 1) - 1, BACKOFF_MS.length - 1)]!
}

export interface PlanejarCompetenciasInput {
  companyId: string
  cnpj: string
  modelos: Array<'55' | '65'>
  periodoIni: string
  periodoFim: string
  /** Direções planejadas (default SAIDA). ENTRADA é usada só para NFC-e. */
  tiposOperacao?: Array<'SAIDA' | 'ENTRADA'>
  origem?: string
  /** Relógio injetável (mês corrente). */
  agora?: Date
}

/**
 * Garante as linhas de todas as competências do período (AAAA-MM), mês a mês.
 * Nunca planeja o futuro e nunca reabre uma linha existente (idempotente).
 */
export function planejarCompetenciasSiga(
  db: AppDatabase,
  input: PlanejarCompetenciasInput,
): number {
  const meses = mesesDoPeriodo(input.periodoIni, input.periodoFim, MAX_MESES_PLANO)
  const corrente = mesCorrente(input.agora ?? new Date())
  let criadas = 0
  for (const modelo of new Set(input.modelos)) {
    for (const tipoOperacao of new Set<'SAIDA' | 'ENTRADA'>(input.tiposOperacao ?? ['SAIDA'])) {
      for (const competencia of meses) {
        if (competencia > corrente) continue
        const r = competenciasRepo.ensure(db, {
          companyId: input.companyId,
          cnpj: input.cnpj,
          modelo,
          competencia,
          tipoOperacao,
          origem: input.origem,
        })
        if (r.created) criadas += 1
      }
    }
  }
  return criadas
}

export interface SigaCompetenciasRunnerDeps {
  db: AppDatabase
  /** Gerenciador de sessões (fonte SIGA). Ausente = só `fonte` injetada. */
  sessions?: SigaSessaoManager
  /** Fonte injetável (testes/spikes). */
  fonte?: SigaXlsxFonte
  broadcast?: (canal: string, payload?: unknown) => void
  audit?: (
    tipo: string,
    entidade: string,
    id: string | null,
    meta?: Record<string, unknown>,
  ) => void
  now?: () => number
  limite?: number
  /** Raiz do acervo para importar XMLs devolvidos pelo SIGA. */
  rootPath?: string
}

export interface SigaCompetenciasRunnerInput {
  companyIds?: string[]
  modelos?: Array<'55' | '65'>
  limite?: number
}

export interface SigaCompetenciasEmpresaResumo {
  companyId: string
  meses: number
  chaves: number
  enfileiradas: number
  /** Linhas encerradas por não ser contribuinte no SIGA. */
  semDados: number
  /** Linhas adiadas pelo orçamento durável de recuperação de sessão. */
  adiadas: number
  erro: string | null
}

export interface SigaCompetenciasRunnerResultado {
  processados: number
  concluidos: number
  parciais: number
  erros: number
  /** Competências encerradas como `sem-dados` (empresa não é contribuinte). */
  semDados: number
  /** Competências adiadas pelo orçamento de recuperação (sem nova tentativa). */
  adiadas: number
  /**
   * Próximo instante em que há trabalho devido (recuperação, backoff de linha
   * ou teto de lote). O worker agenda o próximo tick por aqui — sem isso um
   * backoff de 5 min só valeria no tick seguinte (6 h).
   */
  proximaEm: string | null
  chaves: number
  enfileiradas: number
  porEmpresa: SigaCompetenciasEmpresaResumo[]
}

function criarFonte(deps: SigaCompetenciasRunnerDeps): SigaXlsxFonte | null {
  if (deps.fonte) return deps.fonte
  if (!deps.sessions) return null
  return createSigaSessaoFonte({
    sessions: deps.sessions,
    // O certificado é o do MESMO CNPJ usado na rota (âncora), nunca "o
    // primeiro vinculado": sessão de outro estabelecimento gera veredito
    // falso de não-contribuinte.
    resolveCertificateId: (companyId) => {
      const cliente = getClient(deps.db, companyId)
      const alvo = cliente ? resolveDfeAnchorCnpj(deps.db, companyId, cliente.document) : null
      return escolherCertificadoSiga(deps.db, companyId, alvo)?.id ?? null
    },
  })
}

export async function processarCompetenciasSiga(
  deps: SigaCompetenciasRunnerDeps,
  input: SigaCompetenciasRunnerInput = {},
): Promise<SigaCompetenciasRunnerResultado> {
  const agoraMs = deps.now?.() ?? Date.now()
  const agora = new Date(agoraMs)
  const nowIso = agora.toISOString()
  const limite = input.limite ?? deps.limite ?? 40

  competenciasRepo.recoverStale(deps.db, nowIso)
  // Reabre vereditos de não-contribuinte que expiraram (30 d), tornando o
  // terminal temporário: evita falso-positivo permanente por timeout curto.
  competenciasRepo.reabrirSemDadosExpirados(deps.db, nowIso)
  // Lista explícita VAZIA significa "nenhuma empresa", nunca "todas": o repo
  // trata [] como ausência de filtro e a lane antiga não pode drenar empresas
  // que pertencem ao orquestrador (modo `on`) ou estão bloqueadas.
  if (input.companyIds && input.companyIds.length === 0) {
    return {
      processados: 0,
      concluidos: 0,
      parciais: 0,
      erros: 0,
      semDados: 0,
      adiadas: 0,
      proximaEm: null,
      chaves: 0,
      enfileiradas: 0,
      porEmpresa: [],
    }
  }
  const due = competenciasRepo.listDue(deps.db, nowIso, limite, {
    companyIds: input.companyIds,
    modelos: input.modelos,
  })
  const porEmpresa = new Map<string, typeof due>()
  for (const job of due) {
    const lista = porEmpresa.get(job.companyId) ?? []
    lista.push(job)
    porEmpresa.set(job.companyId, lista)
  }

  const resultado: SigaCompetenciasRunnerResultado = {
    processados: 0,
    concluidos: 0,
    parciais: 0,
    erros: 0,
    semDados: 0,
    adiadas: 0,
    proximaEm: null,
    chaves: 0,
    enfileiradas: 0,
    porEmpresa: [],
  }
  let proximaEm: string | null = null
  const considerarProxima = (iso: string | null | undefined): void => {
    if (!iso) return
    if (proximaEm === null || iso < proximaEm) proximaEm = iso
  }

  for (const [companyId, jobs] of porEmpresa) {
    const resumoEmpresa: SigaCompetenciasEmpresaResumo = {
      companyId,
      meses: 0,
      chaves: 0,
      enfileiradas: 0,
      semDados: 0,
      adiadas: 0,
      erro: null,
    }
    const cliente = getClient(deps.db, companyId)
    const fonte = criarFonte(deps)
    const cnpj = cliente ? resolveDfeAnchorCnpj(deps.db, companyId, cliente.document) : null
    if (!cliente || !cnpj || !fonte) {
      const motivo = !cliente
        ? 'cliente não encontrado'
        : !cnpj
          ? 'empresa sem CNPJ-âncora'
          : 'fonte SIGA indisponível'
      for (const job of jobs) {
        const retry = new Date(agoraMs + backoffMs(job.attempts + 1)).toISOString()
        competenciasRepo.finalizar(deps.db, job.id, {
          status: 'erro',
          attempts: job.attempts + 1,
          nextRetryAt: retry,
          lastError: motivo,
        })
        considerarProxima(retry)
      }
      resumoEmpresa.erro = motivo
      resultado.erros += jobs.length
      resultado.porEmpresa.push(resumoEmpresa)
      continue
    }

    const cnpjsPermitidos = [
      ...new Set([cnpj, (cliente.document ?? '').replace(/\D/g, '')]),
    ].filter((c) => /^\d{14}$/.test(c))

    // Orçamento durável de recuperação: empresa em backoff não abre sessão de
    // novo; as linhas são adiadas para o prazo sem consumir tentativa.
    const recuperacao = recuperacaoRepo.podeTentar(deps.db, companyId, nowIso)
    if (!recuperacao.permitido) {
      const espera = recuperacao.estado
      const motivo = `Recuperação de sessão em espera (${espera?.fase ?? 'backoff'}) até ${espera?.proximaEm ?? nowIso}.`
      const adiadas = competenciasRepo.adiarEmpresa(
        deps.db,
        companyId,
        espera?.proximaEm ?? nowIso,
        motivo,
      )
      resumoEmpresa.adiadas = adiadas
      resultado.adiadas += adiadas
      considerarProxima(espera?.proximaEm)
      resultado.porEmpresa.push(resumoEmpresa)
      continue
    }

    let falhaRegistrada = false
    let recuperacaoProxima: string | null = null
    const executado = await withCompanyLease(
      deps.db,
      companyId,
      async () => {
        for (const job of jobs) {
          if (!competenciasRepo.claim(deps.db, job.id, nowIso, LEASE_TTL_MS)) continue
          resumoEmpresa.meses += 1
          resultado.processados += 1
          try {
            const resumo = await executarColetaSiga({
              db: deps.db,
              fonte,
              companyId,
              cnpj,
              cnpjsPermitidos,
              modelos: [job.modelo as '55' | '65'],
              tipoOperacao: job.tipoOperacao === 'ENTRADA' ? 'ENTRADA' : 'SAIDA',
              periodoIni: job.competencia,
              periodoFim: job.competencia,
              manterSessao: true,
              // SIGA é fonte de CHAVES; o XML sai do Portal SVRS por
              // certificado (decisão do dono em 18/dez/2026).
              formatoArquivo: 'XLSX',
              rootPath: deps.rootPath,
            })
            const m = resumo.modelos[0]
            const chaves = m?.chavesUnicas ?? 0
            const enfileiradas = m?.enfileiradas ?? 0
            const xmlsImportados = m?.xmlsImportados ?? 0
            // Coleta INCOMPLETA no SIGA (página que falhou no meio da listagem
            // ou portal anunciando N documentos sem nenhuma chave extraída)
            // nunca é "mês vazio": vira `parcial` com rechecagem amanhã, para
            // não fechar o mês como sem-dados só porque a coleta quebrou.
            const diagnosticoIncompleto = (m?.diagnosticos ?? []).find(
              (d) => d.startsWith('itens-parcial') || /^itens-total-\d+-sem-chaves$/.test(d),
            )
            const incompleta = diagnosticoIncompleto !== undefined
            // Mês corrente nunca fecha: notas continuam entrando.
            const parcial = job.competencia >= mesCorrente(agora) || incompleta
            const retomada = parcial ? amanhaCedo(agora) : null
            const semChaves = chaves === 0 && xmlsImportados === 0
            // Um mês fechado sem chaves não é silêncio: guarda o diagnóstico
            // (indicadores sem chave) para distinguir "mês vazio de verdade"
            // de "coleta incompleta" (acima).
            const motivoSemDados =
              !parcial && semChaves
                ? (m?.diagnosticos?.[0] ??
                  (m?.layout === 'indicadores'
                    ? 'SIGA devolveu só Indicadores (sem chaves de acesso).'
                    : 'SIGA respondeu sem chaves nem XML para o mês.'))
                : null
            const motivoIncompleta = incompleta
              ? `Coleta incompleta no SIGA: ${diagnosticoIncompleto}`
              : null
            competenciasRepo.finalizar(deps.db, job.id, {
              status: parcial ? 'parcial' : semChaves ? 'sem-dados' : 'concluido',
              attempts: 0,
              nextRetryAt: retomada,
              lastError: motivoIncompleta ?? motivoSemDados,
              chaves,
              enfileiradas,
              documentadas: (m?.chaves.length ?? 0) + xmlsImportados,
            })
            if (motivoIncompleta) resumoEmpresa.erro = resumoEmpresa.erro ?? motivoIncompleta
            considerarProxima(retomada)
            resumoEmpresa.chaves += chaves
            resumoEmpresa.enfileiradas += enfileiradas
            resultado.chaves += chaves
            resultado.enfileiradas += enfileiradas
            // Sessão funcionou: zera o ciclo de recuperação da empresa.
            recuperacaoRepo.registrarSucesso(deps.db, { companyId, agoraIso: nowIso })
            if (parcial) resultado.parciais += 1
            else resultado.concluidos += 1
          } catch (err) {
            const mensagem = mascararSegredos(
              err instanceof Error ? err.message : String(err),
            ).slice(0, 300)
            // Seleção de contribuintes vazia NÃO é veredito certo na primeira
            // vez: a página pode estar vazia por sessão não autenticada,
            // atraso da SPA ou clique que não navegou. Cada veredito consome
            // uma tentativa durável de TODAS as linhas abertas da empresa e
            // entra no prazo da recuperação; só a repetição em rodadas
            // independentes encerra o mês como sem-dados.
            if (err instanceof SigaNaoContribuinteError) {
              if (!falhaRegistrada) {
                falhaRegistrada = true
                const recuperado = recuperacaoRepo.registrarFalha(deps.db, {
                  companyId,
                  motivo: mensagem,
                  classe: 'CONTRATO',
                  agoraIso: nowIso,
                })
                recuperacaoProxima = recuperado.proximaEm
                logger.info('dfe.siga_competencias.recuperacao', {
                  companyId,
                  classe: recuperado.classe,
                  fase: recuperado.fase,
                  ciclos: recuperado.ciclos,
                  proximaEm: recuperado.proximaEm,
                })
              }
              const retryEfetivo =
                recuperacaoProxima ?? new Date(agoraMs + backoffMs(job.attempts + 1)).toISOString()
              const veredito = competenciasRepo.registrarVereditoSemContribuinte(
                deps.db,
                companyId,
                {
                  motivo: mensagem,
                  proximaEm: retryEfetivo,
                },
              )
              try {
                deps.audit?.('dfe.siga_veredito_sem_contribuinte', 'client', companyId, {
                  cnpj,
                  tentativas: veredito.tentativas,
                  terminal: veredito.terminal,
                  proximaEm: veredito.terminal ? null : retryEfetivo,
                  motivo: veredito.motivo,
                })
              } catch {
                /* auditoria nunca bloqueia a coleta */
              }
              considerarProxima(retryEfetivo)
              if (veredito.terminal) {
                resumoEmpresa.semDados += veredito.linhas
                resultado.semDados += veredito.linhas
                logger.info('dfe.siga_competencias.nao_contribuinte', {
                  companyId,
                  encerradas: veredito.linhas,
                  message: veredito.motivo,
                })
              } else {
                resumoEmpresa.erro = veredito.motivo
                resultado.erros += 1
                logger.warn('dfe.siga_competencias.falhou', {
                  companyId,
                  competencia: job.competencia,
                  modelo: job.modelo,
                  message: veredito.motivo,
                })
              }
              break
            }
            const attempts = job.attempts + 1
            const retryLinha = new Date(agoraMs + backoffMs(attempts)).toISOString()
            // Uma falha por empresa por rodada alimenta o orçamento durável
            // (L1→L4), agora pela CLASSE da falha: sessão/certificado escalam a
            // cascata; contrato/throttle/captcha têm prazo próprio e nunca
            // limpam a partição. Os meses seguintes não queimam o mesmo ciclo.
            if (!falhaRegistrada) {
              falhaRegistrada = true
              const classe = classificarFalhaSiga(err)
              const recuperado = recuperacaoRepo.registrarFalha(deps.db, {
                companyId,
                motivo: mensagem,
                classe,
                agoraIso: nowIso,
              })
              recuperacaoProxima = recuperado.proximaEm
              logger.info('dfe.siga_competencias.recuperacao', {
                companyId,
                classe,
                fase: recuperado.fase,
                ciclos: recuperado.ciclos,
                proximaEm: recuperado.proximaEm,
              })
            }
            // A linha não pode vencer antes do portão durável da empresa:
            // acordar cedo só faria o worker gastar um giro para adiar de novo.
            const retryEfetivo =
              recuperacaoProxima && recuperacaoProxima > retryLinha
                ? recuperacaoProxima
                : retryLinha
            competenciasRepo.finalizar(deps.db, job.id, {
              status: 'erro',
              attempts,
              nextRetryAt: retryEfetivo,
              lastError: mensagem,
            })
            considerarProxima(retryEfetivo)
            resumoEmpresa.erro = mensagem
            resultado.erros += 1
            logger.warn('dfe.siga_competencias.falhou', {
              companyId,
              competencia: job.competencia,
              modelo: job.modelo,
              message: mensagem,
            })
          }
          renewCompanyLease(deps.db, companyId, { ttlMs: LEASE_TTL_MS })
        }
        return true
      },
      { ttlMs: LEASE_TTL_MS, nowMs: agoraMs },
    )
    try {
      await fonte.encerrar?.(companyId)
    } catch {
      /* sessão já encerrada */
    }
    if (executado === null) {
      resumoEmpresa.erro = resumoEmpresa.erro ?? 'empresa ocupada por outra coleta'
      // Lease ocupado por outra execução: volta em breve para não perder a vez.
      considerarProxima(new Date(agoraMs + 60_000).toISOString())
    }
    resultado.porEmpresa.push(resumoEmpresa)
  }

  // Sobrou fila devida além do teto do lote: o próximo giro é curto.
  if (due.length >= limite) considerarProxima(new Date(agoraMs + 30_000).toISOString())
  // Nada devido agora não é "sem dados": linhas em backoff (ou recuperação)
  // têm prazo futuro e o próximo giro deve acordar exatamente nele.
  considerarProxima(
    competenciasRepo.proximaRetomada(
      deps.db,
      nowIso,
      input.companyIds?.length ? input.companyIds : undefined,
    ),
  )
  resultado.proximaEm = proximaEm

  if (resultado.processados > 0 || resultado.erros > 0 || resultado.adiadas > 0) {
    const resumo = {
      processados: resultado.processados,
      concluidos: resultado.concluidos,
      parciais: resultado.parciais,
      erros: resultado.erros,
      semDados: resultado.semDados,
      adiadas: resultado.adiadas,
      proximaEm: resultado.proximaEm,
      chaves: resultado.chaves,
      enfileiradas: resultado.enfileiradas,
    }
    logger.info('dfe.siga_competencias.lote', resumo)
    deps.audit?.('dfe.siga_competencias', 'app', null, resumo)
    deps.broadcast?.('dfe:progress', { origem: 'siga-competencias', ...resumo })
  }
  return resultado
}
