import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import { logger } from '../logger'
import { withCompanyLease, renewCompanyLease } from './dfe-company-lease'
import { executarColetaSiga, type SigaXlsxFonte } from './dfe-siga-coleta'
import {
  createSigaSessaoFonte,
  mascararSegredos,
  mesesDoPeriodo,
  type SigaSessaoManager,
} from './dfe-siga-sessao-fonte'
import { listDfeLinkedCertificateCandidates, resolveDfeAnchorCnpj } from './dfe-transport'
import * as competenciasRepo from './repositories/dfe-siga-competencias'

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
  erro: string | null
}

export interface SigaCompetenciasRunnerResultado {
  processados: number
  concluidos: number
  parciais: number
  erros: number
  chaves: number
  enfileiradas: number
  porEmpresa: SigaCompetenciasEmpresaResumo[]
}

function criarFonte(deps: SigaCompetenciasRunnerDeps): SigaXlsxFonte | null {
  if (deps.fonte) return deps.fonte
  if (!deps.sessions) return null
  return createSigaSessaoFonte({
    sessions: deps.sessions,
    resolveCertificateId: (companyId) =>
      listDfeLinkedCertificateCandidates(deps.db, companyId)[0]?.id ?? null,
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
    chaves: 0,
    enfileiradas: 0,
    porEmpresa: [],
  }

  for (const [companyId, jobs] of porEmpresa) {
    const resumoEmpresa: SigaCompetenciasEmpresaResumo = {
      companyId,
      meses: 0,
      chaves: 0,
      enfileiradas: 0,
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
        competenciasRepo.finalizar(deps.db, job.id, {
          status: 'erro',
          attempts: job.attempts + 1,
          nextRetryAt: new Date(agoraMs + backoffMs(job.attempts + 1)).toISOString(),
          lastError: motivo,
        })
      }
      resumoEmpresa.erro = motivo
      resultado.erros += jobs.length
      resultado.porEmpresa.push(resumoEmpresa)
      continue
    }

    const cnpjsPermitidos = [
      ...new Set([cnpj, (cliente.document ?? '').replace(/\D/g, '')]),
    ].filter((c) => /^\d{14}$/.test(c))
    const executado = await withCompanyLease(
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
            // Mês corrente nunca fecha: notas continuam entrando.
            const parcial = job.competencia >= mesCorrente(agora)
            competenciasRepo.finalizar(deps.db, job.id, {
              status: parcial
                ? 'parcial'
                : chaves > 0 || xmlsImportados > 0
                  ? 'concluido'
                  : 'sem-dados',
              attempts: 0,
              nextRetryAt: parcial ? amanhaCedo(agora) : null,
              lastError: null,
              chaves,
              enfileiradas,
              documentadas: (m?.chaves.length ?? 0) + xmlsImportados,
            })
            resumoEmpresa.chaves += chaves
            resumoEmpresa.enfileiradas += enfileiradas
            resultado.chaves += chaves
            resultado.enfileiradas += enfileiradas
            if (parcial) resultado.parciais += 1
            else resultado.concluidos += 1
          } catch (err) {
            const mensagem = mascararSegredos(
              err instanceof Error ? err.message : String(err),
            ).slice(0, 300)
            const attempts = job.attempts + 1
            competenciasRepo.finalizar(deps.db, job.id, {
              status: 'erro',
              attempts,
              nextRetryAt: new Date(agoraMs + backoffMs(attempts)).toISOString(),
              lastError: mensagem,
            })
            resumoEmpresa.erro = mensagem
            resultado.erros += 1
            logger.warn('dfe.siga_competencias.falhou', {
              companyId,
              competencia: job.competencia,
              modelo: job.modelo,
              message: mensagem,
            })
          }
          renewCompanyLease(companyId, { ttlMs: LEASE_TTL_MS })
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
    }
    resultado.porEmpresa.push(resumoEmpresa)
  }

  if (resultado.processados > 0 || resultado.erros > 0) {
    const resumo = {
      processados: resultado.processados,
      concluidos: resultado.concluidos,
      parciais: resultado.parciais,
      erros: resultado.erros,
      chaves: resultado.chaves,
      enfileiradas: resultado.enfileiradas,
    }
    logger.info('dfe.siga_competencias.lote', resumo)
    deps.audit?.('dfe.siga_competencias', 'app', null, resumo)
    deps.broadcast?.('dfe:progress', { origem: 'siga-competencias', ...resumo })
  }
  return resultado
}
