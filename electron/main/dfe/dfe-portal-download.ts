import os from 'node:os'
import path from 'node:path'
import type { AppDatabase } from '../db/database'
import type { AppSettings } from '../../../shared/types'
import { NfePortalCeClient, type NfePortalCeConsultaResult } from './nfe-portal-ce-client'
import {
  consultarProtocoloNfe,
  type ConsultaProtocoloResultado,
} from './nfe-consulta-protocolo-client'
import {
  companySaidaCnpjSet,
  emitentePertenceAEmpresa,
  ingestEmittedBatch,
} from './dfe-saida-ingest'
import { resolveDfeTransportsAsync } from './dfe-transport'
import { baixarXmlSvrsComLimite } from './dfe-svrs-consumo'
import type { SvrsDownloadXmlResult } from './svrs-download-xml-client'
import { sanitizeDfePortalError } from './dfe-error-sanitize'
import * as docRepo from './repositories/dfe-documents'
import * as jobRepo from './repositories/dfe-portal-jobs'
import type { DfePortalJob, DfePortalJobStatus } from './repositories/dfe-portal-jobs'
import * as runsRepo from './repositories/dfe-saida-runs'

/**
 * Executa UM job da fila do portal: consulta a chave no portal da SEFAZ-CE
 * (mTLS) e, quando o XML vem, ingere no acervo de SAÍDA.
 *
 * Regras:
 * - nunca resolve captcha: marca `captcha` e agenda retry longo (humano decide);
 * - nunca usa certificado sem vínculo explícito com a empresa;
 * - nunca arquiva nota cujo emitente (embutido na chave) não seja da empresa;
 * - todo resultado é persistido no job + trilha (`dfe_saida_runs`).
 */

const HORA_MS = 60 * 60_000
const BACKOFF_MS = [HORA_MS, 4 * HORA_MS, 12 * HORA_MS, 24 * HORA_MS, 72 * HORA_MS]
export const PORTAL_MAX_ATTEMPTS = 5
export const PORTAL_LEASE_MS = 5 * 60_000
export const PORTAL_CAPTCHA_RETRY_MS = 6 * HORA_MS

export function portalBackoffMs(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), BACKOFF_MS.length - 1)]!
}

export interface DfePortalTransporte {
  fetchImpl: typeof fetch
  cnpj: string
}

export interface DfePortalDownloadDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault: unknown
  broadcast?: (channel: string, payload: unknown) => void
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  now?: () => number
  /** Seam de teste: consulta no portal. Default: NfePortalCeClient com o fetch mTLS. */
  consultarPorChave?: (input: {
    chave: string
    fetchImpl: typeof fetch
  }) => Promise<NfePortalCeConsultaResult>
  /** Seam de teste: resolução do transporte mTLS. Default: cofre/loja do Windows. */
  resolveTransporte?: (companyId: string) => Promise<DfePortalTransporte | null>
  /** Seam de teste: consulta de protocolo (status/cancelamento) por chave. */
  consultarProtocolo?: (input: {
    chave: string
    fetchImpl: typeof fetch
    tpAmb: '1' | '2'
  }) => Promise<ConsultaProtocoloResultado>
  /** Seam de teste: ingestão do XML. Default: ingestEmittedBatch. */
  ingerir?: typeof ingestEmittedBatch
  /** Seam de teste: download no Portal SVRS. Default: cliente real mTLS. */
  baixarXmlSvrs?: (input: {
    fetchImpl: typeof fetch
    chave: string
  }) => Promise<SvrsDownloadXmlResult>
}

export interface DfePortalJobOutcome {
  jobId: string
  companyId: string
  chaveAcesso: string
  status: DfePortalJobStatus | 'ocupado'
  detail: string
  imported: number
}

function rootPathOf(deps: DfePortalDownloadDeps): string {
  return deps.getSettings().filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
}

function registrarRun(
  deps: DfePortalDownloadDeps,
  job: DfePortalJob,
  input: {
    status: string
    reasonCode: string
    detail: string
    sessionId?: string | null
    docsImported?: number
  },
): void {
  const aamm = job.chaveAcesso.slice(2, 6)
  const competencia = /^\d{4}$/.test(aamm) ? `20${aamm.slice(0, 2)}-${aamm.slice(2, 4)}` : null
  try {
    runsRepo.recordDfeSaidaRun(deps.db, {
      companyId: job.companyId,
      cnpj: job.cnpj,
      competencia,
      action: 'baixar',
      origin: 'worker',
      status:
        input.status === 'importado'
          ? 'ok'
          : input.status === 'captcha'
            ? 'manual'
            : input.status === 'pendente'
              ? 'skipped'
              : 'erro',
      reasonCode: input.reasonCode,
      detail: sanitizeDfePortalError(input.detail, 300),
      sessionId: input.sessionId ?? null,
      docsImported: input.docsImported ?? 0,
    })
  } catch {
    /* rastreabilidade nunca bloqueia a coleta */
  }
}

function finalizar(
  deps: DfePortalDownloadDeps,
  job: DfePortalJob,
  patch: jobRepo.ReleasePortalJobPatch,
  detail: string,
  imported = 0,
): DfePortalJobOutcome {
  jobRepo.release(deps.db, job.id, patch)
  registrarRun(deps, job, {
    status: patch.status === 'importado' ? 'ok' : patch.status === 'captcha' ? 'manual' : 'erro',
    reasonCode: patch.status,
    detail,
    docsImported: imported,
  })
  try {
    deps.audit?.('dfe.portal_chave', 'dfe_portal_job', job.id, {
      companyId: job.companyId,
      status: patch.status,
      attempts: patch.attempts,
      detail: sanitizeDfePortalError(detail),
    })
  } catch {
    /* auditoria nunca bloqueia */
  }
  deps.broadcast?.('dfe:changed', { companyId: job.companyId })
  return {
    jobId: job.id,
    companyId: job.companyId,
    chaveAcesso: job.chaveAcesso,
    status: patch.status,
    detail,
    imported,
  }
}

/**
 * Processa um job JÁ RESERVADO (`claim` feito pelo worker). Nunca lança:
 * cada saída vira um patch de estado persistido.
 */
export async function processarJobPortal(
  deps: DfePortalDownloadDeps,
  job: DfePortalJob,
): Promise<DfePortalJobOutcome> {
  const db = deps.db
  const nowMs = deps.now?.() ?? Date.now()
  const attempts = job.attempts + 1

  if (!deps.isVaultUnlocked()) {
    return finalizar(
      deps,
      job,
      { status: 'pendente', nextRetryAt: new Date(nowMs + HORA_MS).toISOString() },
      'cofre-bloqueado',
    )
  }

  if (!/^\d{44}$/.test(job.chaveAcesso)) {
    return finalizar(
      deps,
      job,
      { status: 'erro', attempts, nextRetryAt: null, lastError: 'chave inválida' },
      'chave-invalida',
    )
  }

  // Já arquivado: nem abre conexão.
  try {
    const existente = docRepo.getByChave(db, job.companyId, job.chaveAcesso)
    if (existente && (existente.status === 'COMPLETO' || existente.status === 'CANCELADO')) {
      return finalizar(
        deps,
        job,
        { status: 'ja_arquivado', documentId: existente.id },
        'ja-arquivado',
      )
    }
  } catch {
    /* segue para o portal */
  }

  let transporte: DfePortalTransporte | null = null
  try {
    transporte = deps.resolveTransporte
      ? await deps.resolveTransporte(job.companyId)
      : ((await resolveDfeTransportsAsync(db, deps.vault, job.companyId))[0] ?? null)
  } catch {
    transporte = null
  }
  if (!transporte?.fetchImpl) {
    return finalizar(
      deps,
      job,
      {
        status: 'erro',
        attempts,
        nextRetryAt:
          attempts >= PORTAL_MAX_ATTEMPTS
            ? null
            : new Date(nowMs + portalBackoffMs(attempts)).toISOString(),
        lastError: 'nenhum e-CNPJ com material disponível',
      },
      'sem-certificado',
    )
  }

  // Nunca consulta nota de terceiro: o emitente embutido na chave (6–20)
  // precisa pertencer à empresa dona do certificado.
  const emitenteDaChave = job.chaveAcesso.slice(6, 20)
  const companySet = companySaidaCnpjSet(db, job.companyId, transporte.cnpj)
  if (!emitentePertenceAEmpresa(emitenteDaChave, companySet)) {
    return finalizar(
      deps,
      job,
      {
        status: 'erro',
        attempts,
        nextRetryAt: null,
        lastError: 'emitente da chave não pertence à empresa',
      },
      'chave-de-outra-empresa',
    )
  }

  // Protocolo (SOAP mTLS, sem captcha): confirma a chave, detecta cancelamento
  // e aproveita nfeProc se o serviço devolver. Falha nunca bloqueia o portal.
  // Em testes com seam do portal injetado, o protocolo só roda se injetado.
  let protocolo: ConsultaProtocoloResultado | null = null
  if (deps.consultarProtocolo || !deps.consultarPorChave) {
    try {
      const consultarProtocolo = deps.consultarProtocolo ?? consultarProtocoloNfe
      protocolo = await consultarProtocolo({
        chave: job.chaveAcesso,
        fetchImpl: transporte.fetchImpl,
        tpAmb: '1',
      })
    } catch {
      protocolo = null
    }
  }
  const modeloDaChave = job.chaveAcesso.slice(20, 22)
  if (protocolo?.cancelada && !protocolo.xml) {
    let documentId = job.documentId
    try {
      const documento = docRepo.upsert(db, {
        companyId: job.companyId,
        chaveAcesso: job.chaveAcesso,
        modelo: modeloDaChave,
        tipo: modeloDaChave === '65' ? 'NFC-e' : 'NF-e',
        status: 'CANCELADO',
        emitenteCnpj: emitenteDaChave,
      })
      documentId = documento.id
    } catch {
      /* mantém o vínculo anterior */
    }
    return finalizar(
      deps,
      job,
      { status: 'ja_arquivado', documentId },
      `cancelada:${protocolo.cStat}`,
    )
  }

  // Portal SVRS por certificado (mTLS): resolve a nota própria sem captcha.
  // Roda na produção ou com seam explícito; quando o teste injeta o portal CE,
  // não faz rede por conta própria.
  if (deps.baixarXmlSvrs || !deps.consultarPorChave) {
    const baixar = deps.baixarXmlSvrs ?? ((svrsInput) => baixarXmlSvrsComLimite(db, svrsInput))
    try {
      const svrs = await baixar({ fetchImpl: transporte.fetchImpl, chave: job.chaveAcesso })
      if (svrs.status === 'xml' && svrs.xml) {
        const ingerir = deps.ingerir ?? ingestEmittedBatch
        const ing = await ingerir(
          db,
          rootPathOf(deps),
          job.companyId,
          [{ name: `svrs-${job.chaveAcesso}.xml`, data: Buffer.from(svrs.xml) }],
          { consultaCnpj: transporte.cnpj },
        )
        if (ing.importados + ing.atualizados > 0) {
          const documento = docRepo.getByChave(db, job.companyId, job.chaveAcesso)
          return finalizar(
            deps,
            job,
            { status: 'importado', attempts, documentId: documento?.id ?? null },
            'portal-svrs',
          )
        }
      }
    } catch {
      /* SVRS é atalho: falha nunca bloqueia o portal */
    }
  }

  const consultar =
    deps.consultarPorChave ??
    ((input: { chave: string; fetchImpl: typeof fetch }) =>
      new NfePortalCeClient({ fetchImpl: input.fetchImpl }).consultarPorChave(input.chave))

  let resultado: NfePortalCeConsultaResult
  if (protocolo?.xml) {
    // O serviço de protocolo devolveu o documento completo: ingere direto.
    resultado = {
      status: 'xml',
      detail: `protocolo:${protocolo.cStat}`,
      xml: protocolo.xml,
    }
  } else {
    try {
      resultado = await consultar({ chave: job.chaveAcesso, fetchImpl: transporte.fetchImpl })
    } catch (err) {
      return finalizar(
        deps,
        job,
        {
          status: 'erro',
          attempts,
          nextRetryAt:
            attempts >= PORTAL_MAX_ATTEMPTS
              ? null
              : new Date(nowMs + portalBackoffMs(attempts)).toISOString(),
          lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err)),
        },
        protocolo ? `protocolo:${protocolo.cStat}` : 'falha-na-consulta',
      )
    }
  }

  if (resultado.status === 'captcha') {
    const detalheProtocolo = protocolo ? ` (protocolo ${protocolo.cStat})` : ''
    return finalizar(
      deps,
      job,
      {
        status: 'captcha',
        attempts,
        nextRetryAt: new Date(nowMs + PORTAL_CAPTCHA_RETRY_MS).toISOString(),
        lastError: `portal pediu captcha: intervenção humana${detalheProtocolo}`,
      },
      'captcha',
    )
  }

  if (resultado.status !== 'xml' || !resultado.xml?.length) {
    const detalhe = `${resultado.status}:${resultado.detail}`
    return finalizar(
      deps,
      job,
      {
        status: 'erro',
        attempts,
        nextRetryAt:
          attempts >= PORTAL_MAX_ATTEMPTS
            ? null
            : new Date(nowMs + portalBackoffMs(attempts)).toISOString(),
        lastError: sanitizeDfePortalError(detalhe),
      },
      detalhe,
    )
  }

  try {
    const ingerir = deps.ingerir ?? ingestEmittedBatch
    const result = await ingerir(
      db,
      rootPathOf(deps),
      job.companyId,
      [{ name: `${job.chaveAcesso}.xml`, data: resultado.xml }],
      { consultaCnpj: transporte.cnpj },
    )
    const importados = result.importados + result.atualizados
    if (importados > 0) {
      const doc = docRepo.getByChave(db, job.companyId, job.chaveAcesso)
      return finalizar(
        deps,
        job,
        { status: 'importado', attempts, nextRetryAt: null, documentId: doc?.id ?? null },
        `importados=${result.importados} atualizados=${result.atualizados}`,
        importados,
      )
    }
    const motivo = result.rejeitados[0]?.reason ?? 'xml-sem-novidade'
    return finalizar(
      deps,
      job,
      {
        status: 'erro',
        attempts,
        nextRetryAt:
          attempts >= PORTAL_MAX_ATTEMPTS
            ? null
            : new Date(nowMs + portalBackoffMs(attempts)).toISOString(),
        lastError: motivo,
      },
      motivo,
    )
  } catch (err) {
    return finalizar(
      deps,
      job,
      {
        status: 'erro',
        attempts,
        nextRetryAt:
          attempts >= PORTAL_MAX_ATTEMPTS
            ? null
            : new Date(nowMs + portalBackoffMs(attempts)).toISOString(),
        lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err)),
      },
      'falha-na-ingestao',
    )
  }
}
