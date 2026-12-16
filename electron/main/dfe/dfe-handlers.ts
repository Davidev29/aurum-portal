import type { ZodType } from 'zod'
import { z } from 'zod'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { AppError } from '../errors'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as serviceNsuRepo from './repositories/dfe-service-nsu-control'
import * as syncLogRepo from './repositories/dfe-sync-logs'
import * as inboxRepo from './repositories/dfe-inbox'
import { syncCompany, syncAllCompanies } from './dfe-sync'
import { syncServiceCompany } from './dfe-sync-servico'
import { ufCodigoIbge } from './dfe-servico-distribuicao'
import { enviarManifestacao } from './dfe-manifestacao-client'
import { processarCiencia } from './dfe-manifestacao-job'
import { readFile } from 'node:fs/promises'
import { getClient } from '../db/repositories/clients'
import type { SessionOpenRequest, SessionOpenResult } from '../../../shared/types'
import {
  listDfeLinkedCertificateCandidates,
  resolveDfeAnchorCnpj,
  resolveDfeTransportsAsync,
} from './dfe-transport'
import { ingestEmittedBatch } from './dfe-saida-ingest'
import { sanitizeDfePortalError } from './dfe-error-sanitize'
import {
  beginSaidaPortalCollection,
  clearSaidaPortalCollectionFor,
  executeSaidaPortalStep,
  getPendingSaidaCollection,
  type DfeSaidaPortalStage,
} from './dfe-saida-portal'
import * as coverageRepo from './repositories/dfe-saida-coverage'
import * as saidaRunsRepo from './repositories/dfe-saida-runs'
import * as chaveJobsRepo from './repositories/dfe-chave-jobs'
import * as portalJobsRepo from './repositories/dfe-portal-jobs'
import { runDfePortalTick } from './dfe-portal-worker'
import { runDfeSaidaTickNow } from './dfe-saida-worker'
import { enqueueChavesText, runChaveRecoveryTick } from './dfe-chave-recovery'
import { addMonths } from './dfe-saida-intelligence'
import { isCompleteDfeXml, readStoredXml } from './dfe-storage'
import { generateDfePdf, reconstructDfeXml } from './dfe-pdf'
import { getDfeWorkerStatus, runDfeIntegritySweepNow } from './dfe-integrity-worker'

export interface DfeHandle {
  <TInput, TResult>(
    channel: string,
    schema: ZodType<TInput> | null,
    fn: (input: TInput, event: IpcMainInvokeEvent) => TResult | Promise<TResult>,
  ): void
}

export interface DfeHandlerDeps {
  handle: DfeHandle
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  vault?: unknown
  broadcast?: (channel: string, payload: unknown) => void
  /**
   * Sessões de portal (SessionManager) para a coleta de emitidas no DT-e.
   * Opcional: sem ele, os canais de portal retornam UNAVAILABLE orientando
   * o uso da importação manual de XML/ZIP.
   */
  sessions?: {
    open(input: SessionOpenRequest): Promise<SessionOpenResult>
    executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
    list(): Array<{ id: string; status: string; background?: boolean }>
    reveal?(id: string): void
    focus?(id: string): void
    close?(id: string): void
  }
  /** Diálogo de arquivos injetado pelo registro IPC (janela pai correta). */
  showOpenDialog?: (
    event: IpcMainInvokeEvent,
    options: {
      title?: string
      properties?: Array<'openFile' | 'openDirectory' | 'multiSelections'>
      filters?: Array<{ name: string; extensions: string[] }>
    },
  ) => Promise<{ canceled: boolean; filePaths: string[] }>
}

function assertEnabled(deps: DfeHandlerDeps): void {
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) {
    throw new AppError('UNAVAILABLE', 'Modulo DF-e desativado')
  }
  if (!deps.isVaultUnlocked()) {
    throw new AppError('FORBIDDEN', 'Cofre bloqueado')
  }
}

// Canais aditivos de observabilidade da coleta (Frente C1) — naming `dfe:*`
// existente, sem alterar nenhum canal atual.
const COLLECTION_HEALTH_CHANNEL = 'dfe:collectionHealth:list'
const QUARANTINE_CHANNEL = 'dfe:quarantine:list'

/** Resumo de erro para exibição: trunca textos longos vindos do log/SEFAZ. */
function summarizeLongText(value: string | null | undefined, max = 240): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
}

/**
 * Cauda do cursor NSU: `pendente` quando `ultNsu < maxNsu`.
 * NSUs são sequências zero-padded, mas a diferença é calculada via BigInt
 * (15 dígitos) para não depender de comparação lexicográfica.
 */
function nsuPending(ultNsu: string, maxNsu: string): { pendente: boolean; pendenteNsu: number } {
  try {
    const diff = BigInt(maxNsu) - BigInt(ultNsu)
    return diff > 0n
      ? { pendente: true, pendenteNsu: Number(diff) }
      : { pendente: false, pendenteNsu: 0 }
  } catch {
    return { pendente: ultNsu < maxNsu, pendenteNsu: 0 }
  }
}

function getRootPath(deps: DfeHandlerDeps): string {
  const settings = deps.getSettings()
  return settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
}

async function ensureDocumentXml(
  db: AppDatabase,
  rootPath: string,
  doc: docRepo.DfeDocument,
  vault?: unknown,
): Promise<string> {
  const existing = await readStoredXml(rootPath, doc.companyId, doc.chaveAcesso, doc.xmlPath)
  if (existing && isCompleteDfeXml(existing)) return existing

  // Se o documento está em RESUMO/AGUARDANDO_CIENCIA (ou o arquivo em disco é
  // apenas um <resNFe>), tenta buscar o XML completo imediatamente na SEFAZ
  // (Ciência 210210 + consulta por chave consChNFe) antes de servir o resumo!
  if (
    vault &&
    (doc.status === 'RESUMO' || doc.status === 'AGUARDANDO_CIENCIA' || !existing) &&
    (doc.modelo === '55' || doc.modelo === '65')
  ) {
    try {
      const transports = await resolveDfeTransportsAsync(db, vault, doc.companyId)
      if (transports.length > 0) {
        const poles = new Set(
          [doc.emitenteCnpj, doc.destinatarioCnpj, doc.tomadorCnpj]
            .map((v) => (v ?? '').replace(/\D/g, ''))
            .filter(Boolean),
        )
        const chosen =
          transports.find((t) => poles.has((t.cnpj ?? '').replace(/\D/g, ''))) ?? transports[0]!
        if (doc.status === 'RESUMO') {
          await processarCiencia(db, doc.companyId, chosen.cnpj, 'producao', chosen).catch(
            () => undefined,
          )
        }
        const { fetchCompleteXmlByChave } = await import('./dfe-sync')
        const saved = await fetchCompleteXmlByChave(
          db,
          doc.companyId,
          chosen.cnpj,
          doc.chaveAcesso,
          'producao',
          chosen.fetchImpl,
          rootPath,
        )
        if (saved) {
          const refreshed = docRepo.getById(db, doc.id)
          const completedXml = await readStoredXml(
            rootPath,
            doc.companyId,
            doc.chaveAcesso,
            refreshed?.xmlPath ?? doc.xmlPath,
          )
          if (completedXml) return completedXml
        }
      }
    } catch {
      // fallback gracioso para o XML já em disco ou resumo em memória
    }
  }

  // CT-e/MDF-e sem arquivo completo em disco: recupera pelo NSU gravado
  // (consNSU — único fallback oficial; consChCTe/consChMDFe não constam das NTs).
  const servicoDoc =
    doc.modelo === '58'
      ? 'mdfe'
      : doc.modelo === '57' || doc.modelo === '67' || doc.modelo === '64'
        ? 'cte'
        : null
  if (vault && servicoDoc && doc.nsu && !(existing && isCompleteDfeXml(existing))) {
    try {
      const transports = await resolveDfeTransportsAsync(db, vault, doc.companyId)
      if (transports.length > 0) {
        const poles = new Set(
          [
            doc.emitenteCnpj,
            doc.destinatarioCnpj,
            doc.tomadorCnpj,
            doc.remetenteCnpj,
            doc.expedidorCnpj,
            doc.recebedorCnpj,
            doc.consultaCnpj,
          ]
            .map((v) => (v ?? '').replace(/\D/g, ''))
            .filter(Boolean),
        )
        const chosen =
          transports.find((t) => poles.has((t.cnpj ?? '').replace(/\D/g, ''))) ?? transports[0]!
        const { fetchDocumentoServicoPorNsu } = await import('./dfe-sync-servico')
        const saved = await fetchDocumentoServicoPorNsu(
          db,
          doc.companyId,
          chosen.cnpj,
          servicoDoc,
          doc.nsu,
          doc.chaveAcesso,
          'producao',
          chosen.fetchImpl,
          rootPath,
        )
        if (saved) {
          const refreshed = docRepo.getById(db, doc.id)
          const completedXml = await readStoredXml(
            rootPath,
            doc.companyId,
            doc.chaveAcesso,
            refreshed?.xmlPath ?? doc.xmlPath,
          )
          if (completedXml) return completedXml
        }
      }
    } catch {
      // fallback gracioso abaixo
    }
  }

  if (existing) return existing

  // Nunca persistir XML sintético/reconstruído como se fosse o original da SEFAZ:
  // isso mascarava como 'completo' e bloqueava a substituição pelo XML real
  // (ver saveRawXml com overwriteIfComplete). Retorna apenas em memória para
  // visualização/PDF; o acervo real é gravado pelo sync/worker.
  return reconstructDfeXml(doc)
}

export function registerDfeHandlers(deps: DfeHandlerDeps): void {
  const { handle, db } = deps

  // Coalescência de eventos em massa: um sync de milhares de documentos não
  // pode emitir um `dfeChanged` por documento (o renderer invalidaria a lista
  // a cada nota). Agrupa por empresa e libera a cada ~1s, com flush explícito
  // ao fim dos handlers de sync. Progresso `saving` é limitado a ~4/s.
  const pendingChangedCompanies = new Set<string | null>()
  let changedTimer: ReturnType<typeof setTimeout> | null = null
  const flushChanged = (): void => {
    if (changedTimer) {
      clearTimeout(changedTimer)
      changedTimer = null
    }
    if (pendingChangedCompanies.size === 0) return
    const companies = [...pendingChangedCompanies]
    pendingChangedCompanies.clear()
    for (const companyId of companies) {
      deps.broadcast?.(IPC.events.dfeChanged, { companyId })
    }
  }
  const queueChanged = (companyId: string | null): void => {
    pendingChangedCompanies.add(companyId)
    if (!changedTimer) {
      changedTimer = setTimeout(() => {
        changedTimer = null
        flushChanged()
      }, 1000)
      changedTimer.unref?.()
    }
  }
  let lastProgressAt = 0
  const shouldEmitProgress = (): boolean => {
    const now = Date.now()
    if (now - lastProgressAt < 250) return false
    lastProgressAt = now
    return true
  }

  handle(
    IPC.dfe.documents.list,
    z
      .object({
        companyId: z.string().optional().nullable(),
        modelo: z.string().optional().nullable(),
        status: z.string().optional().nullable(),
        cfop: z.string().optional().nullable(),
        search: z.string().optional().nullable(),
        fromDate: z.string().optional().nullable(),
        toDate: z.string().optional().nullable(),
        direcao: z.enum(['ENTRADA', 'SAIDA', 'ALL']).optional().nullable(),
        somenteCompletos: z.boolean().optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      // Listagem inclui resumos recém-coletados (sinalizados na UI pelo
      // status) — escondê-los fazia notas de hoje sumirem da Central até a
      // completude. Somente quem chama pode pedir somenteCompletos explícito.
      return docRepo.listAllOrFiltered(db, { ...(input ?? {}) })
    },
  )

  const documentsPageSchema = z
    .object({
      companyId: z.string().optional().nullable(),
      modelo: z.string().optional().nullable(),
      status: z.string().optional().nullable(),
      cfop: z.string().optional().nullable(),
      search: z.string().optional().nullable(),
      fromDate: z.string().optional().nullable(),
      toDate: z.string().optional().nullable(),
      direcao: z.enum(['ENTRADA', 'SAIDA', 'ALL']).optional().nullable(),
      somenteCompletos: z.boolean().optional(),
      emitenteParty: z.string().optional().nullable(),
      destinatarioParty: z.string().optional().nullable(),
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(200).optional(),
    })
    .optional()

  handle(IPC.dfe.documents.listPage, documentsPageSchema, async (input) => {
    assertEnabled(deps)
    return docRepo.listPaged(db, { ...(input ?? {}) })
  })

  handle(IPC.dfe.documents.listIds, documentsPageSchema, async (input) => {
    assertEnabled(deps)
    return docRepo.listIdsFiltered(db, { ...(input ?? {}) })
  })

  handle(
    IPC.dfe.documents.partyOptions,
    z
      .object({
        pole: z.enum(['emitente', 'destinatario']),
        search: z.string().optional().nullable(),
        selectedId: z.string().optional().nullable(),
        limit: z.number().int().min(1).max(300).optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      return docRepo.listPartyOptions(db, {
        pole: input?.pole ?? 'emitente',
        search: input?.search ?? null,
        selectedId: input?.selectedId ?? null,
        limit: input?.limit ?? 50,
      })
    },
  )

  handle(
    IPC.dfe.documents.counts,
    z.object({ companyId: z.string().optional().nullable() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return docRepo.countByModelo(db, input?.companyId ?? null)
    },
  )

  handle(IPC.dfe.documents.get, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    return docRepo.getById(db, input.id)
  })

  handle(IPC.dfe.documents.xml, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const doc = docRepo.getById(db, input.id)
    if (!doc) throw new AppError('NOT_FOUND', 'Documento DF-e nao encontrado')
    const rootPath = getRootPath(deps)
    const xml = await ensureDocumentXml(db, rootPath, doc, deps.vault)
    const refreshed = docRepo.getById(db, input.id) ?? doc
    if (refreshed.status !== doc.status) {
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: doc.companyId, documentId: doc.id })
    }
    return {
      id: refreshed.id,
      chaveAcesso: refreshed.chaveAcesso,
      fileName: `${refreshed.chaveAcesso}.xml`,
      mime: 'application/xml',
      xml,
      bytesBase64: Buffer.from(xml, 'utf8').toString('base64'),
    }
  })

  handle(IPC.dfe.documents.pdf, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const doc = docRepo.getById(db, input.id)
    if (!doc) throw new AppError('NOT_FOUND', 'Documento DF-e nao encontrado')
    const rootPath = getRootPath(deps)
    const xml = await ensureDocumentXml(db, rootPath, doc, deps.vault)
    const refreshed = docRepo.getById(db, input.id) ?? doc
    if (refreshed.status !== doc.status) {
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: doc.companyId, documentId: doc.id })
    }
    const pdfBytes = await generateDfePdf(refreshed, xml)
    return {
      id: refreshed.id,
      chaveAcesso: refreshed.chaveAcesso,
      fileName: `DANFE-${refreshed.chaveAcesso}.pdf`,
      mime: 'application/pdf',
      bytesBase64: Buffer.from(pdfBytes).toString('base64'),
    }
  })

  // Linha do tempo de eventos da nota (cancelamento, CC-e, manifestações…):
  // só metadados de negócio; XML cru e caminhos de disco nunca cruzam o IPC.
  handle(IPC.dfe.documents.events, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const doc = docRepo.getById(db, input.id)
    if (!doc) throw new AppError('NOT_FOUND', 'Documento DF-e nao encontrado')
    return eventRepo.listByChave(db, doc.chaveAcesso).map((evento) => ({
      id: evento.id,
      tpEvento: evento.tpEvento,
      descricaoEvento: evento.descricaoEvento,
      nSeqEvento: evento.nSeqEvento,
      dataEvento: evento.dataEvento,
      status: evento.status,
      efeito: evento.efeito,
      nsu: evento.nsu,
      temXml: Boolean(evento.xmlPath),
      createdAt: evento.createdAt,
    }))
  })

  handle(
    IPC.dfe.manifestar,
    z.object({
      documentId: z.string().min(1),
      tipo: z.enum(['CIENCIA', 'CONFIRMACAO', 'DESCONHECIMENTO', 'OPERACAO_NAO_REALIZADA']),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const doc = docRepo.getById(db, input.documentId)
      if (!doc) throw new AppError('NOT_FOUND', 'Documento nao encontrado')
      // Manifestação do destinatário (210xxx) só existe para NF-e modelo 55.
      if (doc.modelo !== '55') {
        throw new AppError('FORBIDDEN', 'Manifestacao disponivel somente para NF-e (modelo 55)')
      }
      if (doc.status === 'CANCELADO')
        throw new AppError('FORBIDDEN', 'Documento cancelado nao pode ser manifestado')
      if (doc.status === 'MANIFESTADO') throw new AppError('CONFLICT', 'Documento ja manifestado')
      const tpMap: Record<string, string> = {
        CIENCIA: '210210',
        CONFIRMACAO: '210200',
        DESCONHECIMENTO: '210220',
        OPERACAO_NAO_REALIZADA: '210240',
      }
      const tpEvento = tpMap[input.tipo] ?? input.tipo
      const ambiente = (input as { ambiente?: 'producao' | 'homologacao' }).ambiente ?? 'producao'
      const url =
        ambiente === 'producao'
          ? 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx'
          : 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx'
      const { getClient } = await import('../db/repositories/clients')
      const client = getClient(db, doc.companyId)
      const clientCnpj = (client?.document ?? '').replace(/\D/g, '')
      // Manifestar com o certificado do CNPJ titular da empresa (não um filial aleatório).
      const allTransports = await resolveDfeTransportsAsync(db, deps.vault, doc.companyId)
      const transport = allTransports.find((t) => t.cnpj === clientCnpj) ?? allTransports[0]
      if (!transport) throw new AppError('UNAVAILABLE', 'Certificado A1 nao disponivel')
      const cnpj = transport.cnpj || clientCnpj
      const resp = await enviarManifestacao(
        url,
        {
          cnpj,
          chaveAcesso: doc.chaveAcesso,
          tpEvento,
          tpAmb: ambiente === 'producao' ? '1' : '2',
        },
        transport.fetchImpl,
        transport.pfx?.length && transport.passphrase
          ? { pfx: transport.pfx, passphrase: transport.passphrase }
          : undefined,
      )
      if (resp.cStat && !['135', '136', '128', '573', '650', '651', ''].includes(resp.cStat)) {
        throw new AppError('UNAVAILABLE', `Manifestacao rejeitada: ${resp.xMotivo || resp.cStat}`)
      }
      const { createIfAbsent } = await import('./repositories/dfe-events')
      createIfAbsent(db, {
        dfeDocumentId: doc.id,
        chaveAcesso: doc.chaveAcesso,
        tpEvento,
        descricaoEvento: input.tipo,
        nsu: null,
        xmlPath: null,
        dataEvento: new Date().toISOString(),
      })
      if (input.tipo === 'CIENCIA') {
        docRepo.updateStatus(db, doc.id, 'AGUARDANDO_CIENCIA')
      } else {
        docRepo.updateStatus(db, doc.id, 'MANIFESTADO')
      }
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: doc.companyId, documentId: doc.id })
      try {
        deps.audit?.('dfe.manifestation.registered', 'dfe_document', doc.id, {
          tipo_evento: tpEvento,
          chave_hash: createHash('sha256').update(doc.chaveAcesso).digest('hex'),
          timestamp: new Date().toISOString(),
        })
      } catch {
        // auditoria nao deve bloquear
      }
      return { ok: true }
    },
  )

  handle(
    IPC.dfe.sync,
    z.object({
      companyId: z.string().min(1),
      cnpj: z.string().min(1),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      servico: z.enum(['nfe', 'cte', 'mdfe']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const ambiente = input.ambiente ?? 'producao'
      const servico = input.servico ?? 'nfe'
      const settingsNow = deps.getSettings()
      if (servico === 'cte' && settingsNow.dfeCteEnabled !== true) {
        throw new AppError('UNAVAILABLE', 'Distribuicao de CT-e desativada nas configuracoes')
      }
      if (servico === 'mdfe' && settingsNow.dfeMdfeEnabled !== true) {
        throw new AppError('UNAVAILABLE', 'Distribuicao de MDF-e desativada nas configuracoes')
      }
      const transports = await resolveDfeTransportsAsync(db, deps.vault, input.companyId)
      if (transports.length === 0) {
        throw new AppError('UNAVAILABLE', 'Certificado A1 nao disponivel para a empresa')
      }
      // Primeira consulta desta empresa (nenhum documento no sistema):
      // volta o NSU a zero para baixar os últimos documentos disponíveis
      // (janela de ~3 meses do Ambiente Nacional). Com documentos existentes,
      // o sync segue incremental a partir do último NSU salvo, sem reprocessar.
      const existingDocs = docRepo.listAllOrFiltered(db, { companyId: input.companyId })

      /**
       * Preflight anti-656: o botão manual consulta a MESMA SEFAZ que o Worker.
       * Sem esta trava, um clique após um 656 (que não salvou documento) zerava
       * o NSU e disparava nova consulta dentro da janela de 1h — renovando o
       * bloqueio da Receita para a empresa. Pulo local NÃO é cStat 656.
       */
      const nowMs = Date.now()
      const checkJanela = (cnpjConsultado: string, svc: 'nfe' | 'cte' | 'mdfe'): void => {
        const ctrl =
          svc === 'nfe'
            ? nsuRepo.get(db, input.companyId, cnpjConsultado, ambiente)
            : serviceNsuRepo.get(db, input.companyId, cnpjConsultado, svc, ambiente)
        if (!ctrl) return
        const backoffMs = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
        if (Number.isFinite(backoffMs) && backoffMs > nowMs) {
          throw new AppError(
            'UNAVAILABLE',
            `[backoff-local] CNPJ em backoff até ${new Date(backoffMs).toLocaleString('pt-BR')}. ` +
              'Não reenvie a consulta: aguarde a janela ou use o status do Worker.',
          )
        }
        const hasPendingBatches =
          Boolean(ctrl.maxNsu) && ctrl.maxNsu !== '000000000000000' && ctrl.ultNsu < ctrl.maxNsu
        if (hasPendingBatches) return
        const lastSyncMs = ctrl.lastSyncAt ? Date.parse(ctrl.lastSyncAt) : 0
        if (Number.isFinite(lastSyncMs) && nowMs - lastSyncMs < 60 * 60_000) {
          throw new AppError(
            'UNAVAILABLE',
            `[cooldown-local] CNPJ consultado há menos de 1 hora. ` +
              `Próxima consulta permitida após ${new Date(lastSyncMs + 60 * 60_000).toLocaleString('pt-BR')}.`,
          )
        }
        const erroMs = ctrl.lastError?.includes('656') ? Date.parse(ctrl.updatedAt) : 0
        if (Number.isFinite(erroMs) && erroMs > 0 && nowMs - erroMs < 60 * 60_000) {
          throw new AppError(
            'UNAVAILABLE',
            `[recuo-apos-656] A SEFAZ rejeitou a última consulta deste CNPJ. ` +
              `Aguardar até ${new Date(erroMs + 60 * 60_000).toLocaleString('pt-BR')} antes de tentar novamente.`,
          )
        }
      }
      for (const t of transports) checkJanela(t.cnpj, servico)

      // Reset de primeira consulta vale SOMENTE para a NF-e (serviço default):
      // um sync de CT-e/MDF-e jamais pode zerar o cursor de outro serviço.
      if (servico === 'nfe' && existingDocs.length === 0) {
        // Decisão (reset pré-sync genérico de primeira consulta): zera os
        // cursores dos DOIS ambientes explicitamente, e não só o `ambiente`
        // desta invocação. Motivo: nenhum documento existe ainda (logo,
        // zerar nenhum dos ambientes perde coleta) e, após a coleta em um
        // ambiente popular os documentos — a condição de reset não volta a
        // ocorrer para o outro ambiente, que ficaria com cursor órfão.
        for (const t of transports) {
          for (const ambienteReset of ['producao', 'homologacao'] as const) {
            nsuRepo.upsert(
              db,
              input.companyId,
              t.cnpj,
              { ultNsu: '000000000000000' },
              ambienteReset,
            )
          }
        }
      }
      const rootPath = getRootPath(deps)
      let located = 0
      let saved = 0
      let aggregatedDocs = 0
      let aggregatedEvents = 0
      let aggregatedCStat = ''
      let aggregatedErro: string | undefined
      // Um sync por CNPJ de certificado (matriz/filial) — nunca só o primeiro.
      for (const transport of transports) {
        const fetchImpl = transport.fetchImpl
        const transportCnpj = transport.cnpj || input.cnpj
        // CT-e/MDF-e: caminho próprio, sem ciência/completude da NF-e.
        if (servico !== 'nfe') {
          const { getClient } = await import('../db/repositories/clients')
          const clientRow = getClient(db, input.companyId)
          const resultSvc = await syncServiceCompany(
            db,
            input.companyId,
            transportCnpj,
            servico,
            ambiente,
            fetchImpl,
            rootPath,
            {
              cUF: ufCodigoIbge((clientRow as { uf?: string } | null)?.uf),
              onBatchLocated: (count, cStat) => {
                located += count
                deps.broadcast?.(IPC.events.dfeProgress, {
                  phase: 'locating',
                  locatedCount: located,
                  savedCount: saved,
                  currentCompanyId: input.companyId,
                  currentCompanyName: '',
                  currentCnpj: transportCnpj,
                  processedCompanies: 0,
                  totalCompanies: 1,
                  cStat,
                  message: `Localizando notas: ${located} localizada(s)...`,
                })
              },
              onDocumentSaved: () => {
                saved++
                if (shouldEmitProgress()) {
                  deps.broadcast?.(IPC.events.dfeProgress, {
                    phase: 'saving',
                    locatedCount: Math.max(located, saved),
                    savedCount: saved,
                    currentCompanyId: input.companyId,
                    currentCompanyName: '',
                    currentCnpj: transportCnpj,
                    processedCompanies: 0,
                    totalCompanies: 1,
                    message: `Localizando notas: ${Math.max(located, saved)} | Salvando: ${saved} nota(s)...`,
                  })
                }
                queueChanged(input.companyId)
              },
            },
          )
          aggregatedDocs += resultSvc.qtdDocumentos
          aggregatedEvents += resultSvc.qtdEventos
          aggregatedCStat = resultSvc.cStat || aggregatedCStat
          if (resultSvc.erro && !aggregatedErro) aggregatedErro = resultSvc.erro
          continue
        }
        const result = await syncCompany(
          db,
          input.companyId,
          transportCnpj,
          ambiente,
          fetchImpl,
          rootPath,
          {
            origem: 'manual',
            onBatchLocated: (count, cStat) => {
              located += count
              deps.broadcast?.(IPC.events.dfeProgress, {
                phase: 'locating',
                locatedCount: located,
                savedCount: saved,
                currentCompanyId: input.companyId,
                currentCompanyName: '',
                currentCnpj: transportCnpj,
                processedCompanies: 0,
                totalCompanies: 1,
                cStat,
                message: `Localizando notas: ${located} localizada(s)...`,
              })
            },
            onDocumentSaved: () => {
              saved++
              if (shouldEmitProgress()) {
                deps.broadcast?.(IPC.events.dfeProgress, {
                  phase: 'saving',
                  locatedCount: Math.max(located, saved),
                  savedCount: saved,
                  currentCompanyId: input.companyId,
                  currentCompanyName: '',
                  currentCnpj: transportCnpj,
                  processedCompanies: 0,
                  totalCompanies: 1,
                  message: `Localizando notas: ${Math.max(located, saved)} | Salvando: ${saved} nota(s)...`,
                })
              }
              queueChanged(input.companyId)
            },
          },
        )
        aggregatedDocs += result.qtdDocumentos
        aggregatedEvents += result.qtdEventos
        aggregatedCStat = result.cStat || aggregatedCStat
        if (result.erro && !aggregatedErro) aggregatedErro = result.erro
        // processar ciência automática para novos resumos deste CNPJ
        let cienciaCount = 0
        try {
          cienciaCount = await processarCiencia(
            db,
            input.companyId,
            transportCnpj,
            ambiente,
            transport,
          )
        } catch {
          // não travar
        }
        if (cienciaCount > 0) {
          // Completude: se ainda há lotes pendentes (ultNsu < maxNsu), recoleta imediata
          // via DistDFe; caso contrário, o fallback consChNFe logo abaixo faz a tentativa.
          const ctrlNow = nsuRepo.get(db, input.companyId, transportCnpj, ambiente)
          const hasPendingBatches =
            Boolean(ctrlNow?.maxNsu) &&
            ctrlNow!.maxNsu !== '000000000000000' &&
            ctrlNow!.ultNsu < ctrlNow!.maxNsu
          if (hasPendingBatches) {
            try {
              const again = await syncCompany(
                db,
                input.companyId,
                transportCnpj,
                ambiente,
                transport.fetchImpl,
                rootPath,
                { maxBatches: 40, origem: 'manual' },
              )
              aggregatedDocs += again.qtdDocumentos
              aggregatedEvents += again.qtdEventos
              await processarCiencia(db, input.companyId, transportCnpj, ambiente, transport)
            } catch {
              // não travar
            }
          }
        }
        // Completude (fallback por chave): NF-e/NFC-e ainda em resumo após
        // ciência+recoleta (ex.: fora do prazo de 10 dias) — baixa o XML
        // completo pela chave. Limitado e espaçado (anti-656); o worker
        // continua drenando o restante nas rondas seguintes.
        try {
          const { fetchCompleteXmlByChave } = await import('./dfe-sync')
          const remaining = docRepo
            .listAllOrFiltered(db, { companyId: input.companyId })
            .filter(
              (d) =>
                (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') &&
                (d.modelo === '55' || d.modelo === '65'),
            )
            .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
            .slice(0, 20)
          for (const doc of remaining) {
            const ctrlNow = nsuRepo.get(db, input.companyId, transportCnpj, ambiente)
            if (ctrlNow?.status === 'backoff' && ctrlNow.backoffUntil) {
              const untilMs = Date.parse(ctrlNow.backoffUntil)
              if (Number.isFinite(untilMs) && untilMs > Date.now()) break
            }
            await new Promise((resolve) => setTimeout(resolve, 1000))
            const saved = await fetchCompleteXmlByChave(
              db,
              input.companyId,
              transportCnpj,
              doc.chaveAcesso,
              ambiente,
              transport.fetchImpl,
              rootPath,
            )
            if (saved) {
              aggregatedDocs += 1
              queueChanged(input.companyId)
            }
          }
        } catch {
          // não travar: worker retenta a completude nas próximas rondas
        }
      } // fim for transports
      const result = {
        cStat: aggregatedCStat || '137',
        qtdDocumentos: aggregatedDocs,
        qtdEventos: aggregatedEvents,
        erro: aggregatedErro,
      }
      flushChanged()
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: input.companyId })
      try {
        deps.audit?.('dfe.sync.completed', 'dfe', input.companyId, {
          cStat: result.cStat,
          qtdDocumentos: result.qtdDocumentos,
          qtdEventos: result.qtdEventos,
          erro: result.erro ?? null,
        })
      } catch {
        // auditoria nao deve bloquear
      }
      return result
    },
  )

  handle(
    IPC.dfe.syncAll,
    z
      .object({
        companyId: z.string().optional(),
        ambiente: z.enum(['producao', 'homologacao']).optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      const rootPath = getRootPath(deps)
      const ambiente = input?.ambiente ?? 'producao'
      const result = await syncAllCompanies(db, deps.vault, {
        companyId: input?.companyId,
        ambiente,
        origem: 'manual-all',
        rootPath,
        maxBatchesPerCompany: 40,
        onProgress: (ev) => {
          if (ev.phase === 'saving' && !shouldEmitProgress()) return
          deps.broadcast?.(IPC.events.dfeProgress, ev)
        },
        onCompanyChanged: (cid) => {
          queueChanged(cid)
        },
      })
      flushChanged()
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: input?.companyId ?? null })
      try {
        deps.audit?.('dfe.sync_all.completed', 'dfe', input?.companyId ?? null, {
          totalCompanies: result.totalCompanies,
          processedCompanies: result.processedCompanies,
          locatedCount: result.locatedCount,
          savedCount: result.savedCount,
          throttledCount: result.throttledCount,
        })
      } catch {
        // auditoria nao deve bloquear
      }
      return result
    },
  )

  handle(
    IPC.dfe.nsu,
    z.object({ companyId: z.string().min(1), cnpj: z.string().min(1) }),
    async (input) => {
      assertEnabled(deps)
      return nsuRepo.get(db, input.companyId, input.cnpj)
    },
  )

  // Saúde da coleta (NF-e): um item por empresa × CNPJ × ambiente a partir de
  // `dfe_nsu_control`, com o último registro de `dfe_sync_logs` da mesma
  // empresa/CNPJ/ambiente (origem, cStat, entradas/saídas, quarentena, erro).
  handle(
    COLLECTION_HEALTH_CHANNEL,
    z.object({ companyId: z.string().optional().nullable() }).optional(),
    async (input) => {
      assertEnabled(deps)
      const companyId = input?.companyId ?? null
      const controls = nsuRepo.listAll(db, companyId)
      const { getClient } = await import('../db/repositories/clients')
      const companyNames = new Map<string, string | null>()
      const resolveCompanyName = (id: string): string | null => {
        if (!companyNames.has(id)) {
          let name: string | null = null
          try {
            name = getClient(db, id)?.name ?? null
          } catch {
            name = null
          }
          companyNames.set(id, name)
        }
        return companyNames.get(id) ?? null
      }
      let pendenteCount = 0
      const items = controls.map((ctrl) => {
        const { pendente, pendenteNsu } = nsuPending(ctrl.ultNsu, ctrl.maxNsu)
        if (pendente) pendenteCount += 1
        const ambiente = ctrl.ambiente === 'homologacao' ? 'homologacao' : 'producao'
        const log = syncLogRepo.getLatestByCompanyCnpjAmbiente(
          db,
          ctrl.companyId,
          ctrl.cnpj,
          ambiente,
        )
        return {
          companyId: ctrl.companyId,
          companyName: resolveCompanyName(ctrl.companyId),
          cnpj: ctrl.cnpj,
          ambiente: ctrl.ambiente,
          ultNsu: ctrl.ultNsu,
          maxNsu: ctrl.maxNsu,
          pendente,
          pendenteNsu,
          lastSyncAt: ctrl.lastSyncAt,
          status: ctrl.status,
          lastError: summarizeLongText(ctrl.lastError),
          lastSyncLog: log
            ? {
                id: log.id,
                createdAt: log.createdAt,
                origem: log.origem,
                cStat: log.cstat,
                ambiente: log.ambiente,
                cnpjConsulta: log.cnpjConsulta,
                service: log.service,
                qtdEntradas: log.qtdEntradas,
                qtdSaidas: log.qtdSaidas,
                qtdQuarentena: log.quarentena,
                erro: summarizeLongText(log.erro),
              }
            : null,
        }
      })
      return {
        generatedAt: new Date().toISOString(),
        total: items.length,
        pendenteCount,
        items,
      }
    },
  )

  // Quarentena aberta: totais agrupados por reasonCode (geral e por empresa,
  // GROUP BY no banco) + lista recente paginada por limit/offset.
  handle(
    QUARANTINE_CHANNEL,
    z
      .object({
        companyId: z.string().optional().nullable(),
        limit: z.number().int().min(1).max(200).optional(),
        offset: z.number().int().min(0).optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      const companyId = input?.companyId ?? null
      const limit = Math.min(Math.max(Math.round(input?.limit ?? 50) || 50, 1), 200)
      const offset = Math.max(Math.round(input?.offset ?? 0) || 0, 0)
      const { getClient } = await import('../db/repositories/clients')
      const companyNames = new Map<string, string | null>()
      const resolveCompanyName = (id: string): string | null => {
        if (!companyNames.has(id)) {
          let name: string | null = null
          try {
            name = getClient(db, id)?.name ?? null
          } catch {
            name = null
          }
          companyNames.set(id, name)
        }
        return companyNames.get(id) ?? null
      }

      const groups = inboxRepo.countQuarantineByReasonCode(db, companyId)
      const byReasonMap = new Map<string, number>()
      const byCompanyMap = new Map<
        string,
        { companyId: string; total: number; byReason: Map<string, number> }
      >()
      let total = 0
      for (const g of groups) {
        total += g.total
        byReasonMap.set(g.reasonCode, (byReasonMap.get(g.reasonCode) ?? 0) + g.total)
        const entry = byCompanyMap.get(g.companyId) ?? {
          companyId: g.companyId,
          total: 0,
          byReason: new Map<string, number>(),
        }
        entry.total += g.total
        entry.byReason.set(g.reasonCode, (entry.byReason.get(g.reasonCode) ?? 0) + g.total)
        byCompanyMap.set(g.companyId, entry)
      }

      const rawItems = inboxRepo.listQuarantineRecent(db, { companyId, limit, offset })
      const items = rawItems.map((item) => ({
        id: item.id,
        companyId: item.companyId,
        companyName: resolveCompanyName(item.companyId),
        cnpjConsulta: item.cnpjConsulta,
        service: item.service,
        ambiente: item.ambiente,
        nsu: item.nsu,
        chaveAcesso: item.chaveAcesso,
        reasonCode: item.reasonCode,
        reasonMessage: summarizeLongText(item.reasonMessage),
        status: item.status,
        attemptCount: item.attemptCount,
        createdAt: item.createdAt,
      }))

      return {
        generatedAt: new Date().toISOString(),
        total,
        limit,
        offset,
        hasMore: offset + items.length < total,
        byReasonCode: [...byReasonMap.entries()]
          .map(([reasonCode, reasonTotal]) => ({ reasonCode, total: reasonTotal }))
          .sort((a, b) => b.total - a.total || a.reasonCode.localeCompare(b.reasonCode)),
        byCompany: [...byCompanyMap.values()]
          .map((entry) => ({
            companyId: entry.companyId,
            companyName: resolveCompanyName(entry.companyId),
            total: entry.total,
            byReasonCode: [...entry.byReason.entries()]
              .map(([reasonCode, reasonTotal]) => ({ reasonCode, total: reasonTotal }))
              .sort((a, b) => b.total - a.total || a.reasonCode.localeCompare(b.reasonCode)),
          }))
          .sort((a, b) => b.total - a.total),
        items,
      }
    },
  )

  // ---------------------------------------------------------------------------
  // Notas EMITIDAS (SAÍDA) — portal SEFAZ/DT-e + importação de XML/ZIP.
  // A distribuição nacional não entrega a NF-e ao emitente (NT 2014.002).
  // ---------------------------------------------------------------------------
  const competenciaCorrente = (): string => {
    try {
      const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())
      if (/^\d{4}-\d{2}-\d{2}$/.test(fmt)) return fmt.slice(0, 7)
    } catch {
      /* cai no fallback abaixo */
    }
    return new Date().toISOString().slice(0, 7)
  }

  const runSaidaPortalStep = async (args: {
    companyId: string
    competencia: string
    etapa: DfeSaidaPortalStage
  }) => {
    assertEnabled(deps)
    if (!deps.sessions) {
      throw new AppError(
        'UNAVAILABLE',
        'Sessoes de portal indisponiveis neste momento. Use "Importar notas emitidas" com os XMLs/ZIP baixados do portal.',
      )
    }
    if (getPendingSaidaCollection()) {
      throw new AppError(
        'CONFLICT',
        'Ja existe uma coleta de notas emitidas pendente. Baixe os XMLs solicitados antes de iniciar outra.',
      )
    }
    const client = getClient(db, args.companyId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    if (client.status === 'archived') {
      throw new AppError('FORBIDDEN', 'Cliente arquivado nao pode abrir sessoes')
    }
    const candidates = listDfeLinkedCertificateCandidates(db, args.companyId)
    if (candidates.length === 0) {
      throw new AppError(
        'CERTIFICATE_MISSING',
        'Nenhum e-CNPJ valido vinculado a esta empresa. Vincule o certificado digital no cofre antes de coletar as notas emitidas.',
      )
    }
    const anchor = resolveDfeAnchorCnpj(db, args.companyId, client.document) || null

    // Gate de idempotencia/rastreabilidade: evita re-solicitar sem necessidade.
    if (anchor) {
      const cov = coverageRepo.get(db, args.companyId, anchor, args.competencia)
      const nowMs = Date.now()
      const requestedAtMs = cov?.requestedAt ? Date.parse(cov.requestedAt) : 0
      const dentroJanela48h = requestedAtMs > 0 && nowMs - requestedAtMs < 48 * 60 * 60 * 1000
      if (cov?.status === 'baixado' && (cov.docsCount ?? 0) > 0) {
        try {
          saidaRunsRepo.recordDfeSaidaRun(db, {
            companyId: args.companyId,
            cnpj: anchor,
            competencia: args.competencia,
            action: args.etapa,
            origin: 'manual',
            status: 'skipped',
            reasonCode: 'ja_baixado',
            detail: 'Competencia ja baixada com documentos armazenados.',
          })
        } catch {
          /* ignore */
        }
        return {
          ok: true,
          stage: args.etapa === 'solicitar' ? 'solicitado' : 'baixando',
          detail: 'ja_baixado',
          message:
            'Esta competencia ja possui notas de saida baixadas/armazenadas. Nenhuma nova solicitacao foi feita.',
          sessionId: '',
          competencia: args.competencia,
          etapa: args.etapa,
        }
      }
      if (args.etapa === 'solicitar' && cov?.status === 'solicitado' && dentroJanela48h) {
        try {
          saidaRunsRepo.recordDfeSaidaRun(db, {
            companyId: args.companyId,
            cnpj: anchor,
            competencia: args.competencia,
            action: 'solicitar',
            origin: 'manual',
            status: 'skipped',
            reasonCode: 'aguardando_processamento',
            detail: 'Solicitacao ja enviada; aguardando processamento SEFAZ (janela 48h).',
          })
        } catch {
          /* ignore */
        }
        return {
          ok: true,
          stage: 'solicitado',
          detail: 'aguardando_processamento',
          message:
            'Ja existe solicitacao recente para esta competencia (aguardando processamento da SEFAZ). Use "Baixar" apos o processamento.',
          sessionId: '',
          competencia: args.competencia,
          etapa: args.etapa,
        }
      }
    }

    const result = await executeSaidaPortalStep({
      sessions: deps.sessions,
      companyId: args.companyId,
      certificateId: candidates[0]!.id,
      competencia: args.competencia,
      etapa: args.etapa,
      // Totalmente autonomo: sem janela, sem intervencao humana.
      background: true,
      reveal: false,
      autonomous: true,
      onOpened: (sessionId) =>
        beginSaidaPortalCollection({
          companyId: args.companyId,
          cnpj: anchor ?? '',
          competencia: args.competencia,
          sessionId,
          etapa: args.etapa,
        }),
    })
    deps.audit?.(`dfe.saidas_portal_${args.etapa}`, 'client', args.companyId, {
      competencia: args.competencia,
      outcome: result.ok ? 'ok' : result.stage,
      detail: sanitizeDfePortalError(result.detail),
    })
    try {
      saidaRunsRepo.recordDfeSaidaRun(db, {
        companyId: args.companyId,
        cnpj: anchor,
        competencia: args.competencia,
        action: args.etapa,
        origin: 'manual',
        status: result.ok
          ? 'ok'
          : result.stage === 'manual'
            ? 'manual'
            : result.stage === 'ocupado'
              ? 'ocupado'
              : 'erro',
        reasonCode: result.ok
          ? args.etapa === 'solicitar'
            ? 'solicitado'
            : 'download_iniciado'
          : sanitizeDfePortalError(result.detail),
        detail: result.message,
        sessionId: result.sessionId || null,
      })
    } catch {
      /* rastreabilidade nunca bloqueia o fluxo */
    }
    // Solicitar nao produz download imediato: captura armada so consumiria arquivo alheio.
    // Baixar ok: manter captura armada para o download concluir.
    // Erro/timeout: liberar captura (autonomo, sem operador).
    if (args.etapa === 'solicitar' || !result.ok) {
      clearSaidaPortalCollectionFor(result.sessionId)
    }
    if (result.sessionId) {
      const keepOpenForDownload = args.etapa === 'baixar' && result.ok
      if (keepOpenForDownload) {
        // baixar ok: aguarda a captura do download e fecha depois.
        setTimeout(() => {
          try {
            clearSaidaPortalCollectionFor(result.sessionId)
            deps.sessions?.close?.(result.sessionId)
          } catch {
            /* ignore */
          }
        }, 90_000)
      } else {
        try {
          deps.sessions?.close?.(result.sessionId)
        } catch {
          /* sessao ja encerrada */
        }
      }
    }
    // O handler manual tambem alimenta a cobertura fiscal (autocorrecao):
    // solicitar marca o mes; baixar deixa o watcher reconciliar pelos docs.
    try {
      if (anchor && result.ok && args.etapa === 'solicitar') {
        coverageRepo.upsert(db, args.companyId, anchor, args.competencia, {
          status: 'solicitado',
          requestedAt: new Date().toISOString(),
          attempts:
            (coverageRepo.get(db, args.companyId, anchor, args.competencia)?.attempts ?? 0) + 1,
          lastStep: 'solicitar',
          lastOutcome: 'ok',
          nextRetryAt: null,
          lastError: null,
        })
      }
    } catch {
      /* cobertura nunca bloqueia o fluxo manual */
    }
    return {
      ok: result.ok,
      stage: result.stage,
      detail: result.detail,
      message: result.message,
      sessionId: result.sessionId,
      competencia: args.competencia,
      etapa: args.etapa,
    }
  }

  handle(IPC.dfe.workerStatus, null, async () => {
    assertEnabled(deps)
    return getDfeWorkerStatus(db)
  })

  handle(IPC.dfe.workerRunSweep, null, async () => {
    assertEnabled(deps)
    return runDfeIntegritySweepNow({
      db,
      getSettings: deps.getSettings,
      isVaultUnlocked: deps.isVaultUnlocked,
      broadcast: deps.broadcast,
      vault: deps.vault,
    })
  })

  handle(
    IPC.dfe.saidas.importar,
    z.object({ companyId: z.string().min(1) }),
    async (input, event) => {
      assertEnabled(deps)
      const client = getClient(db, input.companyId)
      if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
      if (!deps.showOpenDialog) {
        throw new AppError(
          'UNAVAILABLE',
          'Seletor de arquivos indisponivel. Baixe os XMLs no portal e use a coleta pelo portal.',
        )
      }
      const picked = await deps.showOpenDialog(event, {
        title: 'Notas emitidas (XML ou ZIP do portal SEFAZ/DT-e)',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'XML/ZIP de NF-e', extensions: ['xml', 'zip'] }],
      })
      const cancelled = {
        cancelado: true,
        companyId: input.companyId,
        arquivos: 0,
        xmls: 0,
        importados: 0,
        atualizados: 0,
        duplicados: 0,
        eventos: 0,
        cancelamentos: 0,
        rejeitados: [] as never[],
        ignorados: 0,
        saidas: 0,
      }
      if (picked.canceled || picked.filePaths.length === 0) return cancelled
      const files = []
      for (const filePath of picked.filePaths) {
        files.push({ name: path.basename(filePath), data: await readFile(filePath) })
      }
      const anchor = resolveDfeAnchorCnpj(db, input.companyId, client.document) || null
      const result = await ingestEmittedBatch(db, getRootPath(deps), input.companyId, files, {
        consultaCnpj: anchor,
      })
      deps.audit?.('dfe.saidas_importadas', 'client', input.companyId, {
        importados: result.importados,
        atualizados: result.atualizados,
        rejeitados: result.rejeitados.length,
        eventos: result.eventos,
      })
      try {
        saidaRunsRepo.recordDfeSaidaRun(db, {
          companyId: input.companyId,
          cnpj: anchor,
          competencia: null,
          action: 'importar',
          origin: 'import',
          status:
            result.importados > 0 || result.atualizados > 0 || result.rejeitados.length === 0
              ? 'ok'
              : 'erro',
          reasonCode: 'importacao_manual',
          detail: `xmls=${result.xmls} importados=${result.importados} atualizados=${result.atualizados} rejeitados=${result.rejeitados.length}`,
          docsImported: result.importados,
          docsUpdated: result.atualizados,
          docsRejected: result.rejeitados.length,
        })
      } catch {
        /* ignore */
      }
      if (result.importados > 0 || result.atualizados > 0) {
        queueChanged(input.companyId)
        flushChanged()
      }
      return { cancelado: false, ...result }
    },
  )

  handle(
    IPC.dfe.saidas.solicitarPortal,
    z.object({
      companyId: z.string().min(1),
      competencia: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'competencia invalida (AAAA-MM)')
        .optional(),
    }),
    async (input) =>
      runSaidaPortalStep({
        companyId: input.companyId,
        competencia: input.competencia ?? competenciaCorrente(),
        etapa: 'solicitar',
      }),
  )

  handle(
    IPC.dfe.saidas.baixarPortal,
    z.object({
      companyId: z.string().min(1),
      competencia: z
        .string()
        .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'competencia invalida (AAAA-MM)')
        .optional(),
    }),
    async (input) =>
      runSaidaPortalStep({
        companyId: input.companyId,
        competencia: input.competencia ?? competenciaCorrente(),
        etapa: 'baixar',
      }),
  )

  // ---------------------------------------------------------------------------
  // Worker de emitidas SOB DEMANDA + recuperação histórica por período
  // ---------------------------------------------------------------------------
  const competenciaSchema = z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'competencia invalida (AAAA-MM)')

  handle(
    IPC.dfe.saidas.runNow,
    z
      .object({
        maxPortalPerTick: z.number().int().min(1).max(10).optional(),
        maxChaves: z.number().int().min(1).max(50).optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      const out = await runDfeSaidaTickNow(input ?? undefined)
      if (!out) {
        return {
          ok: false,
          skipped: 'worker-inativo',
          message: 'Worker de emitidas não está ativo (módulo DF-e desligado).',
        }
      }
      return { ok: true, ...out }
    },
  )

  handle(
    IPC.dfe.saidas.recuperarPeriodo,
    z.object({ companyId: z.string().min(1), from: competenciaSchema, to: competenciaSchema }),
    async (input) => {
      assertEnabled(deps)
      const client = getClient(db, input.companyId)
      if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
      if (input.from > input.to) {
        throw new AppError('VALIDATION', 'Período inválido: competência inicial após a final')
      }
      const meses: string[] = []
      let cursor = input.from
      for (let i = 0; i < 240 && cursor <= input.to; i++) {
        meses.push(cursor)
        cursor = addMonths(cursor, 1)
      }
      if (cursor <= input.to) {
        throw new AppError('VALIDATION', 'Período máximo: 240 competências (20 anos)')
      }
      const anchor = resolveDfeAnchorCnpj(db, input.companyId, client.document)
      if (!anchor) {
        throw new AppError(
          'CERTIFICATE_MISSING',
          'Empresa sem CNPJ-âncora: vincule um certificado e-CNPJ ou cadastre o CNPJ.',
        )
      }
      const antes = coverageRepo.listByCompany(db, input.companyId).length
      coverageRepo.ensureCompetencias(db, input.companyId, anchor, meses)
      const total = coverageRepo.listByCompany(db, input.companyId).length
      deps.audit?.('dfe.saidas_recuperar_periodo', 'client', input.companyId, {
        from: input.from,
        to: input.to,
        meses: meses.length,
      })
      return { ok: true, meses: meses.length, anchor, total, criados: total - antes }
    },
  )

  handle(
    IPC.dfe.saidas.coverage,
    z.object({ companyId: z.string().optional().nullable() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return input?.companyId && input.companyId !== 'all'
        ? coverageRepo.listByCompany(db, input.companyId)
        : coverageRepo.listAll(db)
    },
  )

  handle(
    IPC.dfe.saidas.runs,
    z.object({
      companyId: z.string().min(1),
      competencia: z.string().optional().nullable(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      return saidaRunsRepo.listDfeSaidaRuns(db, {
        companyId: input.companyId,
        competencia: input.competencia ?? undefined,
        limit: input.limit,
      })
    },
  )

  // Reabre competências travadas: erro esgotado (nextRetryAt nulo) ou
  // intervenção manual não têm como sair sozinhas sem este canal.
  handle(
    IPC.dfe.saidas.retry,
    z.object({ companyId: z.string().min(1), competencia: competenciaSchema.optional() }),
    async (input) => {
      assertEnabled(deps)
      const client = getClient(db, input.companyId)
      if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
      const rows = coverageRepo
        .listByCompany(db, input.companyId)
        .filter((row) => !input.competencia || row.competencia === input.competencia)
      let reabertas = 0
      for (const row of rows) {
        if (row.status === 'baixado') continue
        // Só reabre o que está travado/degradado: uma linha já na fila não é
        // "reaberta" de novo a cada clique.
        const precisaReabrir =
          row.status === 'erro' ||
          row.status === 'sem-movimento' ||
          row.attempts > 0 ||
          row.nextRetryAt !== null
        if (!precisaReabrir) continue
        coverageRepo.upsert(db, row.companyId, row.cnpj, row.competencia, {
          status: row.docsCount > 0 ? 'baixado' : 'pendente',
          attempts: 0,
          nextRetryAt: null,
          lastError: null,
          lastOutcome: 'manual-retry',
        })
        reabertas++
      }
      deps.audit?.('dfe.saidas_coverage_retry', 'client', input.companyId, {
        competencia: input.competencia ?? 'all',
        reabertas,
      })
      return { ok: true, reabertas }
    },
  )

  // ---------------------------------------------------------------------------
  // Recuperação por CHAVE DE ACESSO (fila durável)
  // ---------------------------------------------------------------------------
  const anchorForCompany = (companyId: string): string => {
    const client = getClient(db, companyId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    const anchor = resolveDfeAnchorCnpj(db, companyId, client.document)
    if (!anchor) {
      throw new AppError(
        'CERTIFICATE_MISSING',
        'Empresa sem CNPJ-âncora: vincule um certificado e-CNPJ ou cadastre o CNPJ.',
      )
    }
    return anchor
  }

  handle(
    IPC.dfe.chaves.enqueue,
    z.object({
      companyId: z.string().min(1),
      text: z.string().min(1).max(2_000_000),
      origem: z.string().max(40).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const cnpj = anchorForCompany(input.companyId)
      const res = enqueueChavesText(db, {
        companyId: input.companyId,
        cnpj,
        text: input.text,
        origem: input.origem,
      })
      deps.audit?.('dfe.chaves_enqueued', 'client', input.companyId, {
        enfileiradas: res.enfileiradas,
        reabertas: res.reabertas,
        duplicadas: res.duplicadas,
        invalidas: res.invalidas.length,
      })
      return res
    },
  )

  handle(
    IPC.dfe.chaves.list,
    z
      .object({
        companyId: z.string().optional().nullable(),
        status: z
          .enum([
            'all',
            'pendente',
            'consultando',
            'baixado',
            'portal',
            'nao_encontrado',
            'erro',
            'cancelado',
          ])
          .optional(),
        limit: z.number().int().min(1).max(1000).optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      const jobs = chaveJobsRepo.list(db, {
        companyId: input?.companyId ?? null,
        status: input?.status ?? 'all',
        limit: input?.limit,
      })
      // Enriquecimento só de leitura para a UI agrupar por competência/direção
      // e mostrar o arquivo de cada chave baixada.
      const docs = docRepo.listByIdsEnriched(
        db,
        jobs.map((job) => job.documentId).filter((id): id is string => Boolean(id)),
      )
      const byId = new Map(docs.map((doc) => [doc.id, doc]))
      return jobs.map((job) => {
        const doc = job.documentId ? byId.get(job.documentId) : null
        return {
          ...job,
          documento: doc
            ? {
                id: doc.id,
                modelo: doc.modelo,
                direcao: doc.direcao ?? 'INDETERMINADA',
                competencia: (doc.emissionYmd ?? doc.dataEmissao ?? '').slice(0, 7) || null,
                numero: doc.numero,
                xmlPath: doc.xmlPath,
              }
            : null,
        }
      })
    },
  )

  handle(
    IPC.dfe.chaves.counts,
    z.object({ companyId: z.string().optional().nullable() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return chaveJobsRepo.counts(db, input?.companyId ?? null)
    },
  )

  handle(
    IPC.dfe.chaves.runNow,
    z.object({ maxPerRun: z.number().int().min(1).max(50).optional() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return runChaveRecoveryTick({
        db,
        getSettings: deps.getSettings,
        isVaultUnlocked: deps.isVaultUnlocked,
        vault: deps.vault,
        broadcast: deps.broadcast,
        audit: deps.audit,
        maxPerRun: input?.maxPerRun,
      })
    },
  )

  handle(IPC.dfe.chaves.retry, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const antes = chaveJobsRepo.get(db, input.id)
    const depois = chaveJobsRepo.retry(db, input.id)
    deps.audit?.('dfe.chave_retry', 'dfe_chave_jobs', input.id, {
      companyId: antes?.companyId ?? null,
      statusAnterior: antes?.status ?? null,
      statusNovo: depois?.status ?? null,
    })
    return depois
  })

  handle(IPC.dfe.chaves.cancel, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const antes = chaveJobsRepo.get(db, input.id)
    const depois = chaveJobsRepo.cancel(db, input.id)
    deps.audit?.('dfe.chave_cancel', 'dfe_chave_jobs', input.id, {
      companyId: antes?.companyId ?? null,
      statusAnterior: antes?.status ?? null,
      statusNovo: depois?.status ?? null,
    })
    return depois
  })

  // ---------------------------------------------------------------------------
  // Fila dedicada do portal (SIGA / 641): download por chave com o A1.
  // ---------------------------------------------------------------------------
  handle(IPC.dfe.portal.counts, null, async () => {
    assertEnabled(deps)
    return portalJobsRepo.counts(db)
  })

  handle(
    IPC.dfe.portal.enqueue,
    z.object({
      companyId: z.string().min(1),
      chaveAcesso: z.string().regex(/^\d{44}$/, 'chave invalida'),
    }),
    async (input) => {
      assertEnabled(deps)
      const client = getClient(db, input.companyId)
      if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
      const cnpj = resolveDfeAnchorCnpj(db, input.companyId, client.document)
      if (!cnpj) throw new AppError('VALIDATION', 'Empresa sem CNPJ para consulta no portal')
      const out = portalJobsRepo.enqueue(db, {
        companyId: input.companyId,
        cnpj,
        chaveAcesso: input.chaveAcesso,
        origem: 'manual',
      })
      deps.audit?.('dfe.portal_enqueue', 'dfe_portal_jobs', out.id, {
        companyId: input.companyId,
        inserted: out.inserted,
      })
      return out
    },
  )

  handle(IPC.dfe.portal.cancel, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const canceled = portalJobsRepo.cancel(db, input.id)
    deps.audit?.('dfe.portal_cancel', 'dfe_portal_jobs', input.id, { canceled })
    return canceled
  })

  handle(
    IPC.dfe.portal.runNow,
    z.object({ maxPerTick: z.number().int().min(1).max(50).optional() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return runDfePortalTick({
        db,
        getSettings: deps.getSettings,
        isVaultUnlocked: deps.isVaultUnlocked,
        vault: deps.vault,
        broadcast: deps.broadcast,
        audit: deps.audit,
        maxPerTick: input?.maxPerTick,
      })
    },
  )
}
