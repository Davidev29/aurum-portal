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
import * as nsuRepo from './repositories/dfe-nsu-control'
import { syncCompany, syncAllCompanies } from './dfe-sync'
import { syncServiceCompany } from './dfe-sync-servico'
import { ufCodigoIbge } from './dfe-servico-distribuicao'
import { enviarManifestacao } from './dfe-manifestacao-client'
import { processarCiencia } from './dfe-manifestacao-job'
import { resolveDfeTransportsAsync } from './dfe-transport'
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
      // Reset de primeira consulta vale SOMENTE para a NF-e (serviço default):
      // um sync de CT-e/MDF-e jamais pode zerar o cursor de outro serviço.
      if (servico === 'nfe' && existingDocs.length === 0) {
        for (const t of transports) {
          nsuRepo.upsert(db, input.companyId, t.cnpj, { ultNsu: '000000000000000' })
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
          const ctrlNow = nsuRepo.get(db, input.companyId, transportCnpj)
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
                { maxBatches: 40 },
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
            const ctrlNow = nsuRepo.get(db, input.companyId, transportCnpj)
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
}
