import type { ZodType } from 'zod'
import { z } from 'zod'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import type { IpcMainInvokeEvent } from 'electron'
import {
  IPC,
  dfeAutonomiaSnapshotSchema,
  dfeOrquestradorControlesViewSchema,
  dfeOrquestradorModoEmpresaInputSchema,
  dfeOrquestradorPausaInputSchema,
  dfeOrquestradorRetomadaInputSchema,
  dfeQuarantineRetomarInputSchema,
  dfeQuarantineRetomarResultSchema,
  dfeRequerHumanoRetomarInputSchema,
  dfeRequerHumanoRetomarResultSchema,
  dfeRequerHumanoSnapshotSchema,
  dfeabrirPortalCaptchaSvrsInputSchema,
  dfeabrirPortalCaptchaSvrsResultSchema,
} from '../../../shared/contracts'
import { BUILTIN_SERVICE_IDS } from '../../../shared/constants'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { AppError } from '../errors'
import * as docRepo from './repositories/dfe-documents'
import * as progressoRepo from './repositories/dfe-coleta-progresso'
import { extrairImpostos } from './dfe-impostos'
import * as eventRepo from './repositories/dfe-events'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as serviceNsuRepo from './repositories/dfe-service-nsu-control'
import * as syncLogRepo from './repositories/dfe-sync-logs'
import * as inboxRepo from './repositories/dfe-inbox'
import { retomarQuarentenaDfe, syncAllCompanies, syncCompany } from './dfe-sync'
import { syncServiceCompany } from './dfe-sync-servico'
import { enviarManifestacao } from './dfe-manifestacao-client'
import { processarCiencia } from './dfe-manifestacao-job'
import { readFile } from 'node:fs/promises'
import { getClient } from '../db/repositories/clients'
import type { SessionOpenRequest, SessionOpenResult } from '../../../shared/types'
import {
  escolherCertificadoSiga,
  resolveDfeAnchorCnpj,
  resolveDfeTransportsAsync,
} from './dfe-transport'
import { ingestEmittedBatch } from './dfe-saida-ingest'
import * as saidaRunsRepo from './repositories/dfe-saida-runs'
import * as chaveJobsRepo from './repositories/dfe-chave-jobs'
import * as portalJobsRepo from './repositories/dfe-portal-jobs'
import { runDfePortalTick } from './dfe-portal-worker'
import { enqueueChavesText, runChaveRecoveryTick } from './dfe-chave-recovery'
import { criarResolucaoCaptchaSvrs } from './dfe-svrs-resolucao-captcha'
import { runSigaAutomaticoTick } from './dfe-siga-automatica'
import {
  criarMandatoRuntime,
  definirModoOrquestradorEmpresa,
  montarControlesView,
  montarStatusSaida,
  modoOrquestradorDoAmbiente,
  modoOrquestradorEfetivo,
  pausarOrquestrador,
  retomarOrquestrador,
} from './dfe-saida-status'
import { montarAutonomia } from './repositories/dfe-autonomia'
import * as competenciasRepo from './repositories/dfe-siga-competencias'
import { createSigaSessaoFonte } from './dfe-siga-sessao-fonte'
import { isCompleteDfeXml, readStoredXml } from './dfe-storage'
import { generateDfePdf, reconstructDfeXml } from './dfe-pdf'
import { getDfeWorkerStatus, runDfeIntegritySweepNow } from './dfe-integrity-worker'
import { gerarRelatorioFiscal, opcoesRelatorio } from './dfe-relatorios'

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
        const { getClient } = await import('../db/repositories/clients')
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
          // cUF do serviço estadual segue o estado do cliente dono da nota.
          { cUF: getClient(db, doc.companyId)?.uf ?? undefined },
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
  // Mandato em runtime compartilhado pelos disparos manuais: pausa e modo são
  // kill switch, não podem ser contornados por um botão "rodar agora".
  const mandato = criarMandatoRuntime({ db, modoAmbiente: modoOrquestradorDoAmbiente() })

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

  // Progresso real por chave (fila DF-e/SVRS, portal e status) para a
  // animação da listagem ser reativa de fato, não um spinner decorativo.
  handle(
    IPC.dfe.documents.coletaProgresso,
    z.object({
      companyId: z.string().optional().nullable(),
      chaves: z.array(z.string()).max(500),
    }),
    async (input) => {
      assertEnabled(deps)
      return progressoRepo.progressoPorChaves(db, input.companyId, input.chaves)
    },
  )

  // Nota candidata do momento (job em execução ou próximo da fila de chaves):
  // a legenda do progresso na UI sai daqui, não de um espelho em memória.
  handle(
    IPC.dfe.documents.coletaCandidato,
    z.object({ companyId: z.string().optional().nullable() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return progressoRepo.candidatoDaFila(db, input?.companyId, new Date().toISOString())
    },
  )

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

  handle(IPC.dfe.documents.impostos, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const doc = docRepo.getById(db, input.id)
    if (!doc) throw new AppError('NOT_FOUND', 'Documento DF-e nao encontrado')
    const rootPath = getRootPath(deps)
    const xml = await ensureDocumentXml(db, rootPath, doc, deps.vault)
    return extrairImpostos(doc, xml)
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
              // Sigla (o sync converte para o código IBGE): passar o código
              // pronto aqui faria a conversão acontecer duas vezes e cair no
              // fallback SP, consultando o estado errado.
              cUF: clientRow?.uf ?? undefined,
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

  // Retomada EXPLÍCITA de UM item em quarentena: relê o XML cru preservado,
  // revalida pelo ponto único e, se passar, aplica e resolve. Em nova falha a
  // quarentena continua aberta com a tentativa registrada (nada é apagado).
  handle(IPC.dfe.quarantine.retomar, dfeQuarantineRetomarInputSchema, async (input) => {
    assertEnabled(deps)
    const item = inboxRepo.getQuarantineById(db, input.id)
    if (!item) throw new AppError('NOT_FOUND', 'Item de quarentena nao encontrado')
    if (item.status !== 'open') {
      throw new AppError('VALIDATION', 'Item de quarentena ja resolvido')
    }
    const resultado = await retomarQuarentenaDfe(db, getRootPath(deps), input.id)
    const depois = inboxRepo.getQuarantineById(db, input.id)
    const view = dfeQuarantineRetomarResultSchema.parse({
      ok: resultado.ok,
      motivo: resultado.motivo ?? null,
      documentId: resultado.documentId ?? null,
      evento: resultado.evento ?? false,
      quarentenaResolvida: resultado.quarentenaResolvida ?? false,
      status: depois ? (depois.status === 'resolved' ? 'resolved' : 'open') : null,
    })
    deps.audit?.('dfe.quarantine_retomada', 'dfe_quarantine', input.id, {
      ator: input.ator,
      motivo: input.motivo,
      ok: view.ok,
      resultado: view.motivo,
      companyId: item.companyId,
      reasonCode: item.reasonCode,
      quarentenaResolvida: view.quarentenaResolvida,
      status: view.status,
    })
    if (view.ok) deps.broadcast?.(IPC.events.dfeChanged, { companyId: item.companyId })
    return view
  })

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
        mandato,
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

  // Coleta de chaves de saída no SIGA sob demanda (modal "Buscar novas notas"):
  // abre a sessão invisível do contribuinte e exporta o detalhamento XLSX.
  handle(
    IPC.dfe.saidas.sigaRunNow,
    z
      .object({
        companyId: z.string().min(1).optional(),
        modelos: z
          .array(z.enum(['55', '65']))
          .min(1)
          .max(2)
          .optional(),
        periodoIni: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodoIni invalido (AAAA-MM)')
          .optional(),
        periodoFim: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodoFim invalido (AAAA-MM)')
          .optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      if (!deps.sessions) {
        throw new AppError(
          'UNAVAILABLE',
          'Sessão do SIGA indisponível neste momento. Tente novamente em instantes.',
        )
      }
      const sessions = deps.sessions
      const fonte = createSigaSessaoFonte({
        sessions: {
          open: (req) => sessions.open(req),
          executeInSession: (id, script, timeoutMs) =>
            sessions.executeInSession(id, script, timeoutMs),
          close: (id) => sessions.close?.(id),
          list: () => sessions.list(),
        },
        // Mesmo CNPJ na sessão e na rota: certificado de outro
        // estabelecimento nunca autentica a coleta desta empresa.
        resolveCertificateId: (companyId) => {
          const cliente = getClient(db, companyId)
          const alvo = cliente ? resolveDfeAnchorCnpj(db, companyId, cliente.document) : null
          return escolherCertificadoSiga(db, companyId, alvo)?.id ?? null
        },
      })
      const resultado = await runSigaAutomaticoTick({
        db,
        fonte,
        companyIds: input?.companyId ? [input.companyId] : undefined,
        modelos: input?.modelos,
        periodoIni: input?.periodoIni,
        periodoFim: input?.periodoFim,
        mandato,
      })
      deps.audit?.('dfe.siga_coleta_manual', 'client', input?.companyId ?? null, {
        empresas: resultado.empresas,
        bloqueadas: resultado.bloqueadas ?? 0,
        enfileiradas: resultado.enfileiradas,
        coletando: resultado.coletando,
        denegados: resultado.denegados,
        erros: resultado.erros,
        status: resultado.status,
        modelos: input?.modelos?.join(',') ?? '55,65',
        periodoIni: input?.periodoIni ?? null,
        periodoFim: input?.periodoFim ?? null,
        porEmpresa: resultado.porEmpresa.map((empresa) => ({
          companyId: empresa.companyId,
          enfileiradas: empresa.enfileiradas,
          coletando: empresa.coletando,
          denegados: empresa.denegados,
          erro: empresa.erro,
          modelos: empresa.modelos.map((modelo) => ({
            modelo: modelo.modelo,
            layout: modelo.layout,
            chavesUnicas: modelo.chavesUnicas,
            enfileiradas: modelo.enfileiradas,
            rejeitadas: modelo.rejeitadas,
            diagnosticos: modelo.diagnosticos,
          })),
        })),
      })
      return { ok: true, ...resultado }
    },
  )

  // Fotografia da coleta de saída (SIGA → fila por chave → SVRS). Somente
  // leitura: é o que o operador abre para provar que a fila anda (ou por quê
  // não anda), sem precisar de log.
  handle(IPC.dfe.saidas.status, null, async () => {
    assertEnabled(deps)
    return montarStatusSaida(db, { modoAmbiente: modoOrquestradorDoAmbiente() })
  })

  // Reabre meses encerrados como `sem-dados`. Ação EXPLÍCITA do operador: o
  // veredito de não-contribuinte pode ter sido falso (sessão não autenticada,
  // página vazia por atraso), e sem isto o mês ficava perdido para sempre.
  handle(
    IPC.dfe.saidas.reabrir,
    z
      .object({
        companyId: z.string().min(1).optional(),
        periodoIni: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodoIni invalido (AAAA-MM)')
          .optional(),
        periodoFim: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'periodoFim invalido (AAAA-MM)')
          .optional(),
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      const reabertas = competenciasRepo.reabrirSemDados(db, input ?? {})
      deps.audit?.('dfe.siga_reabrir_sem_dados', 'app', input?.companyId ?? null, {
        reabertas,
        periodoIni: input?.periodoIni ?? null,
        periodoFim: input?.periodoFim ?? null,
      })
      return { reabertas }
    },
  )
  // ---------------------------------------------------------------------------
  // Painel de autonomia do orquestrador: snapshot AGREGADO e somente leitura
  // (K1–K10, censo, estacionamento, fila e janela). Nunca progresso por job:
  // um evento por caso no IPC seria um barramento disfarçado de painel.
  // ---------------------------------------------------------------------------
  handle(IPC.dfe.orquestrador.autonomia, null, async () => {
    assertEnabled(deps)
    // Modo EFETIVO (override por empresa e pausa), não só a variável do boot.
    const snapshot = montarAutonomia(db, { modo: modoOrquestradorEfetivo(db) })
    // Contrato estrito na fronteira: o renderer nunca recebe um zero sem
    // evidência nem um KPI "medido" sem valor.
    return dfeAutonomiaSnapshotSchema.parse(snapshot)
  })

  // ---------------------------------------------------------------------------
  // Mandato e kill switch do orquestrador: leitura do estado + escrita SEMPRE
  // auditada (ator, motivo, instante) e persistida. Pausa responde no próximo
  // tick do worker; nada aqui dispara coleta.
  // ---------------------------------------------------------------------------
  const controlesView = () =>
    dfeOrquestradorControlesViewSchema.parse(
      montarControlesView(db, { modoAmbiente: modoOrquestradorDoAmbiente() }),
    )

  handle(IPC.dfe.orquestrador.controles, null, async () => {
    assertEnabled(deps)
    return controlesView()
  })

  handle(IPC.dfe.orquestrador.pausar, dfeOrquestradorPausaInputSchema, async (input) => {
    assertEnabled(deps)
    if (input.escopo === 'empresa' && input.companyId && !getClient(db, input.companyId)) {
      throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    }
    const { antes, depois, mudou } = pausarOrquestrador(db, input)
    deps.audit?.(
      'dfe.orquestrador.pausa',
      input.escopo === 'global' ? 'app' : 'client',
      input.companyId ?? null,
      {
        ator: input.ator,
        motivo: input.motivo,
        escopo: input.escopo,
        mudou,
        pausaGlobalAntes: antes.pausaGlobal,
        pausaGlobalDepois: depois.pausaGlobal,
        pausaEmpresaAntes: input.companyId
          ? (antes.empresas[input.companyId]?.pausa ?? null)
          : null,
        pausaEmpresaDepois: input.companyId
          ? (depois.empresas[input.companyId]?.pausa ?? null)
          : null,
      },
    )
    deps.broadcast?.(IPC.events.dfeChanged, { companyId: input.companyId ?? null })
    return controlesView()
  })

  handle(IPC.dfe.orquestrador.retomar, dfeOrquestradorRetomadaInputSchema, async (input) => {
    assertEnabled(deps)
    if (input.escopo === 'empresa' && input.companyId && !getClient(db, input.companyId)) {
      throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    }
    const { antes, depois, mudou } = retomarOrquestrador(db, input)
    deps.audit?.(
      'dfe.orquestrador.retomada',
      input.escopo === 'global' ? 'app' : 'client',
      input.companyId ?? null,
      {
        ator: input.ator,
        escopo: input.escopo,
        mudou,
        pausaGlobalAntes: antes.pausaGlobal,
        pausaGlobalDepois: depois.pausaGlobal,
        pausaEmpresaAntes: input.companyId
          ? (antes.empresas[input.companyId]?.pausa ?? null)
          : null,
        pausaEmpresaDepois: input.companyId
          ? (depois.empresas[input.companyId]?.pausa ?? null)
          : null,
      },
    )
    deps.broadcast?.(IPC.events.dfeChanged, { companyId: input.companyId ?? null })
    return controlesView()
  })

  handle(
    IPC.dfe.orquestrador.definirModoEmpresa,
    dfeOrquestradorModoEmpresaInputSchema,
    async (input) => {
      assertEnabled(deps)
      if (!getClient(db, input.companyId)) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
      const { depois, modoAnterior } = definirModoOrquestradorEmpresa(db, input)
      deps.audit?.('dfe.orquestrador.modo_empresa', 'client', input.companyId, {
        ator: input.ator,
        motivo: input.motivo,
        modoAnterior,
        modoNovo: depois.empresas[input.companyId]?.modo ?? null,
        modoAmbiente: modoOrquestradorDoAmbiente(),
        modoDespacho: modoOrquestradorEfetivo(db),
      })
      deps.broadcast?.(IPC.events.dfeChanged, { companyId: input.companyId })
      return controlesView()
    },
  )

  // ---------------------------------------------------------------------------
  // Captcha / requer-humano: UMA linha por empresa por FONTE (portal SEFAZ-CE
  // e fila de chaves estacionada pelo captcha do SVRS) e retomada explícita.
  // O captcha nunca é resolvido pelo app: retomar apenas reenfileira os jobs;
  // nova exigência do portal volta a estacionar.
  // ---------------------------------------------------------------------------
  handle(IPC.dfe.portal.requerHumano, null, async () => {
    assertEnabled(deps)
    const grupos = [
      ...portalJobsRepo.agruparRequerHumano(db).map((grupo) => ({ ...grupo, portal: 'SEFAZ-CE' })),
      ...chaveJobsRepo.agruparRequerHumano(db).map((grupo) => ({ ...grupo, portal: 'SVRS' })),
    ].sort(
      (a, b) =>
        b.total - a.total ||
        a.companyId.localeCompare(b.companyId) ||
        a.portal.localeCompare(b.portal),
    )
    const snapshot = {
      geradoEm: new Date().toISOString(),
      total: grupos.reduce((acc, grupo) => acc + grupo.total, 0),
      grupos: grupos.slice(0, 5000).map((grupo) => ({
        companyId: grupo.companyId,
        companyName: getClient(db, grupo.companyId)?.name ?? null,
        portal: grupo.portal,
        motivos: grupo.motivos,
        total: grupo.total,
        proximaVerificacao: grupo.proximaVerificacao,
      })),
    }
    return dfeRequerHumanoSnapshotSchema.parse(snapshot)
  })

  handle(IPC.dfe.portal.retomarRequerHumano, dfeRequerHumanoRetomarInputSchema, async (input) => {
    assertEnabled(deps)
    if (input.companyId && !getClient(db, input.companyId)) {
      throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    }
    // Sem companyId, o botão global recoloca na fila os jobs de todas as
    // empresas que tenham algo parado em requer-humano. O filtro por portal
    // escolhe a fila (SEFAZ-CE = portal; SVRS = chaves); ausente = ambas.
    const querPortal = !input.portal || input.portal === 'SEFAZ-CE'
    const querChaves = !input.portal || input.portal === 'SVRS'
    const alvos = input.companyId
      ? [input.companyId]
      : [
          ...new Set([
            ...(querPortal ? portalJobsRepo.empresasComRequerHumano(db) : []),
            ...(querChaves ? chaveJobsRepo.empresasComRequerHumano(db) : []),
          ]),
        ]
    const agoraIso = new Date().toISOString()
    let retomados = 0
    let ignorados = 0
    let retomadosPortal = 0
    let retomadosChave = 0
    // Lotes sucessivos por empresa e por fila: retomar tira o job do estado
    // estacionado, então o próximo lote traz os seguintes. Para quando não
    // houver progresso (jobs travados ocupariam a janela para sempre).
    const retomarLotes = (
      listar: (companyId: string) => Array<{ id: string }>,
      retomarUm: (id: string) => boolean,
      somarDaFila: (n: number) => void,
    ): void => {
      for (const companyId of alvos) {
        for (let rodada = 0; rodada < 20; rodada++) {
          const jobs = listar(companyId)
          if (jobs.length === 0) break
          let nestaRodada = 0
          for (const job of jobs) {
            if (retomarUm(job.id)) nestaRodada += 1
          }
          somarDaFila(nestaRodada)
          retomados += nestaRodada
          ignorados += jobs.length - nestaRodada
          if (nestaRodada === 0) break
        }
      }
    }
    if (querPortal) {
      retomarLotes(
        (companyId) => portalJobsRepo.listarRequerHumano(db, { companyId, limite: 5000 }),
        (id) => portalJobsRepo.retomarRequerHumano(db, id, agoraIso),
        (n) => {
          retomadosPortal += n
        },
      )
    }
    if (querChaves) {
      retomarLotes(
        (companyId) => chaveJobsRepo.listarRequerHumano(db, { companyId, limite: 5000 }),
        (id) => chaveJobsRepo.retomarRequerHumano(db, id, agoraIso),
        (n) => {
          retomadosChave += n
        },
      )
    }
    const resultado = dfeRequerHumanoRetomarResultSchema.parse({ retomados, ignorados })
    deps.audit?.(
      'dfe.portal_retomar_requer_humano',
      input.companyId ? 'client' : 'dfe_portal_jobs',
      input.companyId ?? 'todas',
      {
        ator: os.userInfo().username,
        empresas: alvos.length,
        portal: input.portal ?? 'ambas',
        retomados: resultado.retomados,
        retomadosPortal,
        retomadosChave,
        ignorados: resultado.ignorados,
      },
    )
    if (resultado.retomados > 0) {
      for (const companyId of alvos) deps.broadcast?.(IPC.events.dfeChanged, { companyId })
    }
    return resultado
  })

  // Resolução MANUAL do captcha do Portal SVRS (sessão visível no app): o
  // operador resolve o captcha na janela do portal e o main captura a
  // resposta. Instância única: uma sessão manual por vez no processo.
  const resolucaoCaptchaSvrs = deps.sessions
    ? criarResolucaoCaptchaSvrs({
        db,
        sessions: deps.sessions,
        serviceId: BUILTIN_SERVICE_IDS.svrsPortalDfe,
        resolveCertificate: (companyId, chaveAcesso) => {
          // O portal atende o EMITENTE: o certificado precisa ser exatamente
          // o do emitente embutido na chave (fail-closed, como no SIGA).
          const cert = escolherCertificadoSiga(db, companyId, chaveAcesso.slice(6, 20))
          if (!cert) return null
          return {
            certificateId: cert.id,
            cnpj: (cert.document ?? '').replace(/\D/g, ''),
          }
        },
        getRootPath: () => getRootPath(deps),
        audit: deps.audit,
        broadcast: deps.broadcast,
      })
    : null

  handle(IPC.dfe.chaves.abrirPortalCaptcha, dfeabrirPortalCaptchaSvrsInputSchema, async (input) => {
    assertEnabled(deps)
    if (!resolucaoCaptchaSvrs) {
      throw new AppError(
        'UNAVAILABLE',
        'Sessões de portal indisponíveis nesta sessão',
        'Reinicie o aplicativo para resolver o captcha pelo portal do aplicativo.',
      )
    }
    if (!getClient(db, input.companyId)) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    const resultado = await resolucaoCaptchaSvrs.resolver({
      companyId: input.companyId,
      jobId: input.jobId,
      ator: os.userInfo().username,
    })
    return dfeabrirPortalCaptchaSvrsResultSchema.parse(resultado)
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
        mandato,
      })
    },
  )

  // Relatórios customizados do acervo: as opções alimentam o modal (contagens
  // por modelo/direção no período) e a geração devolve o PDF composto em
  // base64. Somente leitura: nada é coletado, movido ou gravado.
  const relatorioFiltroSchema = z.object({
    companyId: z.string().min(1),
    fromDate: z.string().max(10).optional().nullable(),
    toDate: z.string().max(10).optional().nullable(),
    dates: z.array(z.string().max(10)).max(366).optional().nullable(),
    modelos: z.array(z.string().max(8)).max(10).optional().nullable(),
    direcao: z.enum(['ENTRADA', 'SAIDA', 'ALL']).optional().nullable(),
    incluirCanceladas: z.boolean().optional(),
    incluirSemXml: z.boolean().optional(),
    ordem: z.enum(['asc', 'desc']).optional(),
    detalharOperacoes: z.boolean().optional(),
    incluirGraficos: z.boolean().optional(),
  })

  handle(IPC.dfe.relatorios.options, relatorioFiltroSchema.optional(), async (input) => {
    assertEnabled(deps)
    if (!input?.companyId) throw new AppError('VALIDATION', 'Selecione a empresa do relatório')
    return opcoesRelatorio({
      db,
      settings: deps.getSettings(),
      filtro: input,
    })
  })

  handle(IPC.dfe.relatorios.generate, relatorioFiltroSchema, async (input) => {
    assertEnabled(deps)
    return gerarRelatorioFiscal({
      db,
      settings: deps.getSettings(),
      filtro: input,
    })
  })
}
