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
import { enviarManifestacao } from './dfe-manifestacao-client'
import { processarCiencia } from './dfe-manifestacao-job'
import { resolveDfeTransport } from './dfe-transport'
import { readStoredXml, saveRawXml } from './dfe-storage'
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
): Promise<string> {
  const existing = await readStoredXml(rootPath, doc.companyId, doc.chaveAcesso, doc.xmlPath)
  if (existing) return existing

  const reconstructed = reconstructDfeXml(doc)
  try {
    const stored = await saveRawXml(rootPath, doc.companyId, doc.chaveAcesso, reconstructed)
    docRepo.updateStatus(db, doc.id, doc.status, stored.relativePath, stored.hash)
  } catch {
    // Auto-reparo em disco é best-effort; retorna XML reconstruído mesmo se pasta falhar
  }
  return reconstructed
}

export function registerDfeHandlers(deps: DfeHandlerDeps): void {
  const { handle, db } = deps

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
      })
      .optional(),
    async (input) => {
      assertEnabled(deps)
      return docRepo.listAllOrFiltered(db, input ?? {})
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
    const xml = await ensureDocumentXml(db, rootPath, doc)
    return {
      id: doc.id,
      chaveAcesso: doc.chaveAcesso,
      fileName: `${doc.chaveAcesso}.xml`,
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
    const xml = await ensureDocumentXml(db, rootPath, doc)
    const pdfBytes = await generateDfePdf(doc, xml)
    return {
      id: doc.id,
      chaveAcesso: doc.chaveAcesso,
      fileName: `DANFE-${doc.chaveAcesso}.pdf`,
      mime: 'application/pdf',
      bytesBase64: Buffer.from(pdfBytes).toString('base64'),
    }
  })

  handle(
    IPC.dfe.manifestar,
    z.object({
      documentId: z.string().min(1),
      tipo: z.enum(['CIENCIA', 'CONFIRMACAO', 'DESCONHECIMENTO', 'OPERACAO_NAO_REALIZADA']),
    }),
    async (input) => {
      assertEnabled(deps)
      const doc = docRepo.getById(db, input.documentId)
      if (!doc) throw new AppError('NOT_FOUND', 'Documento nao encontrado')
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
      const transport = resolveDfeTransport(db, deps.vault, doc.companyId)
      if (!transport) throw new AppError('UNAVAILABLE', 'Certificado A1 nao disponivel')
      const ambiente =
        (input as { ambiente?: 'producao' | 'homologacao' }).ambiente ?? 'homologacao'
      const url =
        ambiente === 'producao'
          ? 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx'
          : 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx'
      const { getClient } = await import('../db/repositories/clients')
      const client = getClient(db, doc.companyId)
      const cnpj = (client?.document ?? '').replace(/\D/g, '')
      const resp = await enviarManifestacao(
        url,
        { cnpj, chaveAcesso: doc.chaveAcesso, tpEvento },
        transport.fetchImpl,
      )
      if (resp.cStat && !['135', '136', ''].includes(resp.cStat)) {
        throw new AppError('UNAVAILABLE', `Manifestacao rejeitada: ${resp.xMotivo || resp.cStat}`)
      }
      const { create } = await import('./repositories/dfe-events')
      create(db, {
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
    }),
    async (input) => {
      assertEnabled(deps)
      const ambiente = input.ambiente ?? 'producao'
      const transport = resolveDfeTransport(db, deps.vault, input.companyId)
      if (!transport) {
        throw new AppError('UNAVAILABLE', 'Certificado A1 nao disponivel para a empresa')
      }
      const fetchImpl = transport.fetchImpl
      const rootPath = getRootPath(deps)
      let located = 0
      let saved = 0
      const result = await syncCompany(
        db,
        input.companyId,
        input.cnpj,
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
              currentCnpj: input.cnpj,
              processedCompanies: 0,
              totalCompanies: 1,
              cStat,
              message: `Localizando notas: ${located} localizada(s)...`,
            })
          },
          onDocumentSaved: () => {
            saved++
            deps.broadcast?.(IPC.events.dfeProgress, {
              phase: 'saving',
              locatedCount: Math.max(located, saved),
              savedCount: saved,
              currentCompanyId: input.companyId,
              currentCompanyName: '',
              currentCnpj: input.cnpj,
              processedCompanies: 0,
              totalCompanies: 1,
              message: `Localizando notas: ${Math.max(located, saved)} | Salvando: ${saved} nota(s)...`,
            })
            deps.broadcast?.(IPC.events.dfeChanged, { companyId: input.companyId })
          },
        },
      )
      // processar ciência automática para novos resumos
      try {
        await processarCiencia(db, input.companyId, input.cnpj, ambiente, fetchImpl)
      } catch {
        // não travar
      }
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
        onProgress: (ev) => {
          deps.broadcast?.(IPC.events.dfeProgress, ev)
        },
        onCompanyChanged: (cid) => {
          deps.broadcast?.(IPC.events.dfeChanged, { companyId: cid })
        },
      })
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
