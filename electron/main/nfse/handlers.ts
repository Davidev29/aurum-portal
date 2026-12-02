import type { ZodType } from 'zod'
import { z } from 'zod'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { AppError } from '../errors'
import * as tomadorService from './application/tomador-service'
import * as profileService from './application/profile-service'
import * as emissionService from './application/emission-service'
import * as exportService from './application/export-service'
import * as queueRunner from './application/queue-runner'
import * as notesRepo from '../db/repositories/nfse-notes'
import * as coletasRepo from '../db/repositories/nfse-collected-notes'
import * as taxSettingsRepo from '../db/repositories/nfse-tax-settings'
import { getClient } from '../db/repositories/clients'
import { buildNfseRelativePath, storeCanonicalFile } from './infrastructure/canonical-file-store'
import { sha256Hex } from '../files/storage'
import { dialog } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'

export interface NfseHandle {
  <TInput, TResult>(
    channel: string,
    schema: ZodType<TInput> | null,
    fn: (input: TInput, event: IpcMainInvokeEvent) => TResult | Promise<TResult>,
  ): void
}

export interface NfseHandlerDeps {
  handle: NfseHandle
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  vault?: any
  /** Abre o painel/emissão da empresa em uma BrowserWindow filha com o mesmo preload. */
  openNfseWindow?: (clientId: string, view?: 'painel' | 'emitir') => void
}

function assertEnabled(deps: NfseHandlerDeps): void {
  const settings = deps.getSettings()
  if (settings.nfseModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  }
  if (!deps.isVaultUnlocked()) {
    throw new AppError('FORBIDDEN', 'Cofre bloqueado')
  }
}

function audit(
  deps: NfseHandlerDeps,
  type: string,
  entity: string,
  entityId: string | null,
  metadata?: Record<string, unknown>,
): void {
  try {
    deps.audit?.(type, entity, entityId, metadata)
  } catch {
    // best effort
  }
}

function serviceDeps(deps: NfseHandlerDeps) {
  return {
    getSettings: deps.getSettings,
    isVaultUnlocked: deps.isVaultUnlocked,
    audit: (
      type: string,
      entity: string,
      entityId: string | null,
      metadata?: Record<string, unknown>,
    ) => audit(deps, type, entity, entityId, metadata),
    vault: deps.vault ?? null,
  }
}

export function registerNfseHandlers(deps: NfseHandlerDeps): void {
  const { handle, db } = deps
  const anySchema = z.any()

  // clientsEnabled
  handle(
    IPC.nfse.clientsEnabled,
    z.object({ clientId: z.string(), enabled: z.boolean(), reason: z.string().optional() }),
    async (input: any) => {
      assertEnabled(deps)
      const { setNfseEmissionEnabled } = await import('../db/repositories/clients')
      const result = setNfseEmissionEnabled(
        db,
        input.clientId,
        input.enabled,
        input.reason ?? null,
        null,
      )
      audit(
        deps,
        input.enabled ? 'nfse.client_enabled' : 'nfse.client_disabled',
        'client',
        input.clientId,
        { reason: input.reason ?? null },
      )
      return result
    },
  )

  // tomadores
  handle(IPC.nfse.tomadores.list, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return tomadorService.listTomadores(db, input.clientId)
  })
  handle(IPC.nfse.tomadores.create, anySchema, async (input: any) => {
    assertEnabled(deps)
    const created = tomadorService.createTomador(db, input)
    audit(deps, 'nfse.tomador_created', 'nfse_tomador', created.id, { clientId: created.clientId })
    return created
  })
  handle(IPC.nfse.tomadores.update, anySchema, async (input: any) => {
    assertEnabled(deps)
    const { id, ...rest } = input ?? {}
    const updated = tomadorService.updateTomador(db, id, rest)
    audit(deps, 'nfse.tomador_updated', 'nfse_tomador', updated.id, {})
    return updated
  })
  handle(IPC.nfse.tomadores.delete, z.object({ id: z.string() }), async (input: any) => {
    assertEnabled(deps)
    const result = tomadorService.deleteTomador(db, input.id)
    audit(deps, 'nfse.tomador_deleted', 'nfse_tomador', input.id, {})
    return result
  })

  // profiles
  handle(IPC.nfse.profiles.list, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return profileService.listProfiles(db, input.clientId)
  })
  handle(IPC.nfse.profiles.create, anySchema, async (input: any) => {
    assertEnabled(deps)
    const created = profileService.createProfile(db, input)
    audit(deps, 'nfse.profile_created', 'nfse_service_profile', created.id, {
      clientId: created.clientId,
    })
    return created
  })
  handle(IPC.nfse.profiles.update, anySchema, async (input: any) => {
    assertEnabled(deps)
    const { id, ...rest } = input ?? {}
    const updated = profileService.updateProfile(db, id, rest)
    audit(deps, 'nfse.profile_updated', 'nfse_service_profile', updated.id, {})
    return updated
  })
  handle(IPC.nfse.profiles.delete, z.object({ id: z.string() }), async (input: any) => {
    assertEnabled(deps)
    const result = profileService.deleteProfile(db, input.id)
    audit(deps, 'nfse.profile_deleted', 'nfse_service_profile', input.id, {})
    return result
  })
  handle(IPC.nfse.profiles.versions, z.object({ profileId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return profileService.listVersions(db, input.profileId)
  })
  handle(IPC.nfse.profiles.createVersion, anySchema, async (input: any) => {
    assertEnabled(deps)
    const created = profileService.createVersion(db, input)
    audit(deps, 'nfse.profile_version_created', 'nfse_service_profile_version', created.id, {
      profileId: created.profileId,
      version: created.version,
    })
    return created
  })

  // profile version creation via profiles.create? expose extra channel? not in IPC. Could handle through update? skip.

  // emitir/preview/reemitir/exportar
  handle(IPC.nfse.emitir, anySchema, async (input: any) => {
    assertEnabled(deps)
    return emissionService.emitir(db, serviceDeps(deps), input)
  })
  handle(IPC.nfse.preview, anySchema, async (input: any) => {
    assertEnabled(deps)
    return emissionService.preview(db, serviceDeps(deps), input)
  })
  handle(IPC.nfse.reemitir, anySchema, async (input: any) => {
    assertEnabled(deps)
    return emissionService.reemitir(db, serviceDeps(deps), input)
  })
  handle(IPC.nfse.exportarLote, anySchema, async (input: any) => {
    assertEnabled(deps)
    return exportService.exportarLote(
      db,
      { getSettings: deps.getSettings, audit: (t, e, id, m) => audit(deps, t, e, id, m) },
      input,
    )
  })

  // fila
  handle(IPC.nfse.fila.list, null, async () => {
    assertEnabled(deps)
    return queueRunner.listFila(db)
  })
  handle(IPC.nfse.fila.retry, z.object({ id: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return queueRunner.retryFila(db, input.id)
  })
  handle(IPC.nfse.fila.cancel, z.object({ id: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return queueRunner.cancelFila(db, input.id)
  })
  handle(IPC.nfse.fila.status, z.object({ id: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return queueRunner.statusFila(db, input.id)
  })

  // notas por cliente (dashboard)
  handle(IPC.nfse.notes.listByClient, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return notesRepo.listByClient(db, input.clientId)
  })

  // dashboard agregado da empresa
  handle(IPC.nfse.dashboard, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    const notes = notesRepo.listByClient(db, input.clientId)
    const coletas = coletasRepo.listByClient(db, input.clientId)
    const now = new Date()
    const mes = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const emitidasMes = notes.filter((n) => n.situacao === 'autorizada' && n.competencia === mes)
    const totalMes = emitidasMes.reduce((acc, n) => {
      const valor = Number((n.snapshotJson as Record<string, unknown> | null)?.valor ?? 0)
      return acc + (Number.isFinite(valor) ? valor : 0)
    }, 0)
    return {
      clientId: input.clientId,
      notas: notes.slice(0, 20),
      coletas: coletas.slice(0, 20),
      resumo: {
        totalNotas: notes.length,
        emitidasMes: emitidasMes.length,
        totalMes,
        pendentes: notes.filter((n) => n.situacao === 'processando').length,
        falhas: notes.filter((n) => n.situacao === 'falha' || n.situacao === 'rejeitada').length,
        coletas: coletas.length,
      },
    }
  })

  // alíquotas e regime (separados do perfil de serviço)
  handle(IPC.nfse.taxSettings.get, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return taxSettingsRepo.getByClient(db, input.clientId)
  })
  handle(IPC.nfse.taxSettings.save, anySchema, async (input: any) => {
    assertEnabled(deps)
    const saved = taxSettingsRepo.save(db, input)
    audit(deps, 'nfse.tax_settings_saved', 'nfse_tax_settings', saved.id, {
      clientId: saved.clientId,
      regime: saved.regimeTributario,
    })
    return saved
  })

  // abre o painel em janela separada (BrowserWindow filha)
  handle(
    IPC.nfse.windowOpen,
    z.object({
      clientId: z.string(),
      view: z.enum(['painel', 'emitir']).optional(),
    }),
    async (input: any) => {
      assertEnabled(deps)
      if (!deps.openNfseWindow) {
        throw new AppError('UNAVAILABLE', 'Abertura de janela indisponivel')
      }
      deps.openNfseWindow(input.clientId, input.view)
      return { opened: true as const }
    },
  )

  // coleta de notas (nosso cliente como tomador)
  handle(IPC.nfse.coletas.list, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    return coletasRepo.listByClient(db, input.clientId)
  })

  handle(IPC.nfse.coletas.import, z.object({ clientId: z.string() }), async (input: any) => {
    assertEnabled(deps)
    const client = getClient(db, input.clientId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    const picked = await dialog.showOpenDialog({
      title: 'Importar nota fiscal recebida (XML/PDF)',
      properties: ['openFile'],
      filters: [
        { name: 'Documentos fiscais', extensions: ['xml', 'pdf'] },
        { name: 'Todos os arquivos', extensions: ['*'] },
      ],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { canceled: true }
    const filePath = picked.filePaths[0]!
    const bytes = await fs.readFile(filePath)
    const ext = path.extname(filePath).replace(/^\./, '').toLowerCase()
    if (ext !== 'xml' && ext !== 'pdf') {
      throw new AppError('VALIDATION', 'Formato nao suportado (use XML ou PDF)')
    }
    const hash = sha256Hex(bytes)
    const competencia = new Date().toISOString().slice(0, 7)
    const numero = `coleta-${Date.now()}`
    const relativePath = buildNfseRelativePath({
      clientFolder: client.name,
      competencia,
      numero,
      extension: ext,
    })
    const root = deps.getSettings().filesRoot?.path
    if (root) {
      await storeCanonicalFile(root, relativePath, bytes)
    }
    const created = coletasRepo.upsert(db, {
      clientId: input.clientId,
      chaveAcesso: `IMPORT-${hash.slice(0, 40)}`,
      numero,
      competencia,
      emitenteNome: null,
      valorCentavos: null,
      situacao: 'coletada',
      xmlRelativePath: ext === 'xml' ? relativePath : null,
      pdfRelativePath: ext === 'pdf' ? relativePath : null,
      xmlSha256: ext === 'xml' ? hash : null,
      pdfSha256: ext === 'pdf' ? hash : null,
      origem: 'import',
    })
    audit(deps, 'nfse.coleta_imported', 'nfse_collected_note', created.id, {
      clientId: input.clientId,
      kind: ext,
    })
    return created
  })

  // catalogos/status/verificarStatus
  handle(IPC.nfse.catalogos, null, async () => {
    assertEnabled(deps)
    return {
      tomadores: [],
      perfis: [],
      motivosSubstituicao: ['erro_emissao', 'servico_nao_prestado'],
    }
  })
  handle(IPC.nfse.status, null, async () => {
    assertEnabled(deps)
    return { ok: true, module: 'nfse', enabled: deps.getSettings().nfseModuleEnabled === true }
  })
  handle(IPC.nfse.verificarStatus, anySchema, async (input: any) => {
    assertEnabled(deps)
    const { createGateway } = await import('./infrastructure/sefin-adapter')
    const gw = createGateway()
    return gw.consultarStatus(input?.chave ?? input?.chaveAcesso ?? '')
  })
}
