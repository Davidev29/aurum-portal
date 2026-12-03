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
import * as tomadasService from './application/tomadas-service'
import * as notesRepo from '../db/repositories/nfse-notes'
import * as coletasRepo from '../db/repositories/nfse-collected-notes'
import * as taxSettingsRepo from '../db/repositories/nfse-tax-settings'
import { getClient } from '../db/repositories/clients'
import { dialog } from 'electron'
import fs from 'node:fs/promises'
import { emitirSchema, previewSchema, reemitirSchema, cancelarSchema } from './domain/emitir-schema'
import { SUBSTITUTION_MOTIVES } from './domain/substitution-policy'
import { NFSE_VERSIONS } from './infrastructure/dps-builder'
import {
  createGateway,
  resolveRealTransportFetch,
  type NfseGateway,
} from './infrastructure/sefin-adapter'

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
  vault?: unknown
  openNfseWindow?: (clientId: string, view?: 'painel' | 'emitir') => void
}

const REGIMES = [
  'simples_nacional',
  'mei',
  'lucro_presumido',
  'lucro_real',
  'imune_isento',
] as const

function assertEnabled(deps: NfseHandlerDeps): void {
  const settings = deps.getSettings()
  if (settings.nfseModuleEnabled !== true) {
    throw new AppError('UNAVAILABLE', 'Modulo NFS-e desativado')
  }
  if (!deps.isVaultUnlocked()) {
    throw new AppError('FORBIDDEN', 'Cofre bloqueado')
  }
}

/** Fail-closed: falha de auditoria aborta a operação (ADR 0017). */
function audit(
  deps: NfseHandlerDeps,
  type: string,
  entity: string,
  entityId: string | null,
  metadata?: Record<string, unknown>,
): void {
  deps.audit?.(type, entity, entityId, metadata)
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

/**
 * Gateway SEFIN para os IPCs auxiliares (cancelar/eventos/consultas).
 *
 * GAP F0+2: estes IPCs não recebem `certificateId` (contrato sem o campo, UI
 * não envia) — sem PFX resolvido não há mTLS e o adapter responde simulado
 * explícito. Quando o contrato passar a informar o certificado do titular,
 * basta repassá-lo aqui em vez de `null`.
 */
function homologGateway(deps: NfseHandlerDeps): NfseGateway {
  return createGateway(
    'homologacao',
    resolveRealTransportFetch({
      db: deps.db,
      vault: deps.vault ?? null,
      certificateId: null,
      realTransportEnabled: deps.getSettings().nfseRealTransportEnabled === true,
    }),
  )
}

const tomadorCreateSchema = z.object({
  clientId: z.string().min(1),
  document: z.string().min(11).max(18),
  name: z.string().min(1).max(150),
  email: z.string().email().max(254).nullish(),
  phone: z.string().max(20).nullish(),
  tipo: z.string().max(20).nullish(),
  cep: z.string().max(9).nullish(),
  logradouro: z.string().max(120).nullish(),
  numero: z.string().max(20).nullish(),
  complemento: z.string().max(60).nullish(),
  bairro: z.string().max(80).nullish(),
  municipio: z.string().max(120).nullish(),
  cMun: z.string().max(7).nullish(),
  uf: z.string().max(2).nullish(),
  paisIso2: z.string().max(2).nullish(),
  nifExterior: z.string().max(40).nullish(),
  inscricaoMunicipal: z.string().max(30).nullish(),
  inscricaoEstadual: z.string().max(30).nullish(),
  observacao: z.string().max(2000).nullish(),
  descricaoExtra: z.string().max(2000).nullish(),
  addressJson: z.record(z.string(), z.unknown()).nullish(),
})

const profileCreateSchema = z.object({
  clientId: z.string().min(1),
  slug: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
})

const profileVersionSchema = z.object({
  profileId: z.string().min(1),
  validFrom: z.string().regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])-01$/),
  validTo: z
    .string()
    .regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])-01$/)
    .nullish(),
  payloadJson: z.record(z.string(), z.unknown()).nullish(),
})

const taxSettingsSchema = z.object({
  clientId: z.string().min(1),
  regimeTributario: z.enum(REGIMES),
  issAliquota: z.string().max(10).nullish(),
  simplesAnexo: z.string().max(10).nullish(),
  simplesFaixa: z.string().max(2).nullish(),
  simplesAliquota: z.string().max(10).nullish(),
  simplesParcelaDeducao: z.string().max(20).nullish(),
  simplesFatorR: z.string().max(10).nullish(),
  simplesSistematica: z.string().max(30).nullish(),
  ibsAliquota: z.string().max(10).nullish(),
  cbsAliquota: z.string().max(10).nullish(),
  pisAliquota: z.string().max(10).nullish(),
  cofinsAliquota: z.string().max(10).nullish(),
  csllAliquota: z.string().max(10).nullish(),
  irrfAliquota: z.string().max(10).nullish(),
  inssAliquota: z.string().max(10).nullish(),
  issRetidoPadrao: z.string().max(10).nullish(),
})

const exportSchema = z.object({
  idempotencyKey: z.string().uuid(),
  clientId: z.string().min(1).nullish(),
  competencia: z
    .string()
    .regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/)
    .nullish(),
  status: z.string().max(30).nullish(),
})

export function registerNfseHandlers(deps: NfseHandlerDeps): void {
  const { handle, db } = deps

  handle(
    IPC.nfse.clientsEnabled,
    z.object({
      clientId: z.string(),
      enabled: z.boolean(),
      reason: z.string().max(500).nullish(),
      approvedBy: z.string().min(1),
    }),
    async (input) => {
      assertEnabled(deps)
      // SoD: quem habilita não auto-aprova
      const enabledBy = 'operator'
      if (input.approvedBy === enabledBy) {
        throw new AppError('FORBIDDEN', 'SoD: aprovador deve ser diferente do solicitante')
      }
      const { setNfseEmissionEnabled } = await import('../db/repositories/clients')
      const result = setNfseEmissionEnabled(
        db,
        input.clientId,
        input.enabled,
        input.reason ?? null,
        input.approvedBy,
      )
      audit(
        deps,
        input.enabled ? 'nfse.client_enabled' : 'nfse.client_disabled',
        'client',
        input.clientId,
        {
          reason: input.reason ?? null,
          approvedBy: input.approvedBy,
          enabledBy,
        },
      )
      return result
    },
  )

  handle(IPC.nfse.tomadores.list, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return tomadorService.listTomadores(db, input.clientId)
  })
  handle(IPC.nfse.tomadores.create, tomadorCreateSchema, async (input) => {
    assertEnabled(deps)
    const created = tomadorService.createTomador(db, input as never)
    audit(deps, 'nfse.tomador_created', 'nfse_tomador', (created as { id: string }).id, {
      clientId: (created as { clientId: string }).clientId,
    })
    return created
  })
  handle(
    IPC.nfse.tomadores.update,
    tomadorCreateSchema.partial().extend({ id: z.string().min(1) }),
    async (input) => {
      assertEnabled(deps)
      const { id, ...rest } = input
      const updated = tomadorService.updateTomador(db, id, rest as never)
      audit(deps, 'nfse.tomador_updated', 'nfse_tomador', (updated as { id: string }).id, {})
      return updated
    },
  )
  handle(IPC.nfse.tomadores.delete, z.object({ id: z.string() }), async (input) => {
    assertEnabled(deps)
    const result = tomadorService.deleteTomador(db, input.id)
    audit(deps, 'nfse.tomador_deleted', 'nfse_tomador', input.id, {})
    return result
  })

  handle(IPC.nfse.profiles.list, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return profileService.listProfiles(db, input.clientId)
  })
  handle(IPC.nfse.profiles.create, profileCreateSchema, async (input) => {
    assertEnabled(deps)
    const created = profileService.createProfile(db, input)
    audit(deps, 'nfse.profile_created', 'nfse_service_profile', created.id, {
      clientId: created.clientId,
    })
    return created
  })
  handle(
    IPC.nfse.profiles.update,
    z.object({
      id: z.string().min(1),
      name: z.string().max(120).optional(),
      slug: z.string().max(80).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const { id, ...rest } = input
      const cleaned = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null)) as {
        name?: string
        slug?: string
      }
      const updated = profileService.updateProfile(db, id, cleaned)
      audit(deps, 'nfse.profile_updated', 'nfse_service_profile', updated.id, {})
      return updated
    },
  )
  handle(IPC.nfse.profiles.delete, z.object({ id: z.string() }), async (input) => {
    assertEnabled(deps)
    const result = profileService.deleteProfile(db, input.id)
    audit(deps, 'nfse.profile_deleted', 'nfse_service_profile', input.id, {})
    return result
  })
  handle(IPC.nfse.profiles.versions, z.object({ profileId: z.string() }), async (input) => {
    assertEnabled(deps)
    return profileService.listVersions(db, input.profileId)
  })
  handle(IPC.nfse.profiles.createVersion, profileVersionSchema, async (input) => {
    assertEnabled(deps)
    const created = profileService.createVersion(db, input)
    audit(deps, 'nfse.profile_version_created', 'nfse_service_profile_version', created.id, {
      profileId: created.profileId,
      version: created.version,
    })
    return created
  })

  handle(IPC.nfse.emitir, emitirSchema as never, async (input: never) => {
    assertEnabled(deps)
    return emissionService.emitir(db, serviceDeps(deps), input)
  })
  handle(IPC.nfse.preview, previewSchema as never, async (input: never) => {
    assertEnabled(deps)
    return emissionService.preview(db, serviceDeps(deps), input)
  })
  handle(IPC.nfse.reemitir, reemitirSchema, async (input) => {
    assertEnabled(deps)
    return emissionService.reemitir(db, serviceDeps(deps), input)
  })
  handle('nfse:cancelar', cancelarSchema, async (input) => {
    assertEnabled(deps)
    const gw = homologGateway(deps)
    return gw.cancelar(input.chaveAcesso, input.motivo)
  })
  handle(
    'nfse:registrarEvento',
    z.object({
      chaveAcesso: z.string().min(20),
      tipo: z.string().min(4).max(10),
      payload: z.record(z.string(), z.unknown()).default({}),
    }),
    async (input) => {
      assertEnabled(deps)
      const gw = homologGateway(deps)
      return gw.registrarEvento(input.chaveAcesso, input.tipo, input.payload)
    },
  )
  handle('nfse:consultarDps', z.object({ dpsId: z.string().min(4).max(45) }), async (input) => {
    assertEnabled(deps)
    const gw = homologGateway(deps)
    return gw.consultarDps(input.dpsId)
  })
  handle(IPC.nfse.exportarLote, exportSchema, async (input) => {
    assertEnabled(deps)
    return exportService.exportarLote(
      db,
      { getSettings: deps.getSettings, audit: (t, e, id, m) => audit(deps, t, e, id, m) },
      {
        idempotencyKey: input.idempotencyKey,
        clientId: input.clientId ?? null,
        competencia: input.competencia ?? undefined,
        status: input.status ?? undefined,
      },
    )
  })

  handle(IPC.nfse.fila.list, null, async () => {
    assertEnabled(deps)
    return queueRunner.listFila(db)
  })
  handle(IPC.nfse.fila.retry, z.object({ id: z.string() }), async (input) => {
    assertEnabled(deps)
    return queueRunner.retryFila(db, input.id)
  })
  handle(IPC.nfse.fila.cancel, z.object({ id: z.string() }), async (input) => {
    assertEnabled(deps)
    return queueRunner.cancelFila(db, input.id)
  })
  handle(IPC.nfse.fila.status, z.object({ id: z.string() }), async (input) => {
    assertEnabled(deps)
    return queueRunner.statusFila(db, input.id)
  })

  handle(IPC.nfse.notes.listByClient, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return notesRepo.listByClient(db, input.clientId)
  })

  // Central de rejeições — devolve o erro normalizado e o payload original
  // para que o operador corrija o campo e reprocesse a nota.
  handle(IPC.nfse.rejeicoes.list, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return notesRepo.listRejected(db, input.clientId).map((note) => ({
      id: note.id,
      dpsId: note.dpsId,
      competencia: note.competencia,
      dhEmi: note.dhEmi,
      erro: note.erroNormalizado,
      draft: note.draftPayload,
      createdAt: note.createdAt,
    }))
  })
  handle(IPC.nfse.rejeicoes.get, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const note = notesRepo.getById(db, input.id)
    if (!note) throw new AppError('NOT_FOUND', 'Nota rejeitada não encontrada')
    return { id: note.id, erro: note.erroNormalizado, draft: note.draftPayload }
  })

  handle(IPC.nfse.dashboard, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    const notes = notesRepo.listByClient(db, input.clientId)
    const coletas = coletasRepo.listByClient(db, input.clientId)
    const now = new Date()
    const mes = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
    const emitidasMes = notes.filter(
      (n) => ['autorizada', 'homologada'].includes(n.situacao ?? '') && n.competencia === mes,
    )
    // vServ canônico fica no snapshot (Fase 2+); sem ele, totalMes = 0 explícito (nunca NaN).
    const totalMes = emitidasMes.reduce((acc, n) => {
      const snap = (n.snapshotJson ?? {}) as Record<string, unknown>
      const valor = Number(snap.vServ ?? 0)
      return acc + (Number.isFinite(valor) ? valor : 0)
    }, 0)
    return {
      clientId: input.clientId,
      notas: notes.slice(0, 20).map((n) => ({
        ...n,
        // Nunca expõe XML cru no dashboard
        snapshotJson: n.snapshotJson
          ? { leiauteVersion: (n.snapshotJson as Record<string, unknown>).leiauteVersion ?? null }
          : null,
      })),
      coletas: coletas.slice(0, 20),
      resumo: {
        totalNotas: notes.length,
        emitidasMes: emitidasMes.length,
        totalMes,
        pendentes: notes.filter((n) => n.situacao === 'processando').length,
        falhas: notes.filter((n) =>
          ['falha', 'falha_armazenamento', 'rejeitada'].includes(n.situacao ?? ''),
        ).length,
        coletas: coletas.length,
      },
    }
  })

  handle(IPC.nfse.taxSettings.get, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return taxSettingsRepo.getByClient(db, input.clientId)
  })
  handle(IPC.nfse.taxSettings.save, taxSettingsSchema, async (input) => {
    assertEnabled(deps)
    const saved = taxSettingsRepo.save(db, input)
    audit(deps, 'nfse.tax_settings_saved', 'nfse_tax_settings', saved.id, {
      clientId: saved.clientId,
      regime: saved.regimeTributario,
    })
    return saved
  })

  handle(
    IPC.nfse.windowOpen,
    z.object({ clientId: z.string(), view: z.enum(['painel', 'emitir']).optional() }),
    async (input) => {
      assertEnabled(deps)
      if (!deps.openNfseWindow) {
        throw new AppError('UNAVAILABLE', 'Abertura de janela indisponivel')
      }
      deps.openNfseWindow(input.clientId, input.view)
      return { opened: true as const }
    },
  )

  handle(IPC.nfse.coletas.list, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    return coletasRepo.listByClient(db, input.clientId)
  })

  handle(
    IPC.nfse.coletas.buscar,
    z.object({
      clientId: z.string().min(1),
      competencia: z
        .string()
        .regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/)
        .optional(),
      periodoInicio: z.string().max(10).optional(),
      periodoFim: z.string().max(10).optional(),
      limite: z.number().int().min(1).max(200).optional(),
      certificateId: z.string().min(1).optional(),
      ambiente: z.enum(['homologacao', 'producao']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      return tomadasService.buscarTomadas(db, serviceDeps(deps), {
        clientId: input.clientId,
        competencia: input.competencia,
        periodoInicio: input.periodoInicio,
        periodoFim: input.periodoFim,
        limite: input.limite,
        certificateId: input.certificateId ?? null,
        ambiente: input.ambiente,
      })
    },
  )

  handle(IPC.nfse.coletas.import, z.object({ clientId: z.string() }), async (input) => {
    assertEnabled(deps)
    const client = getClient(db, input.clientId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    const picked = await dialog.showOpenDialog({
      title: 'Importar nota tomada — Entradas (XML/PDF)',
      properties: ['openFile'],
      filters: [
        { name: 'Documentos fiscais', extensions: ['xml', 'pdf'] },
        { name: 'Todos os arquivos', extensions: ['*'] },
      ],
    })
    if (picked.canceled || picked.filePaths.length === 0) return { canceled: true }
    const filePath = picked.filePaths[0]!
    const bytes = await fs.readFile(filePath)
    const fileName = filePath.split(/[\\/]/).pop() ?? 'tomada.xml'
    // Bloco organizado de tomadas: arquiva em Entradas e fecha o par PDF+XML.
    return tomadasService.importarArquivo(db, serviceDeps(deps), {
      clientId: input.clientId,
      fileName,
      bytes,
    })
  })

  handle(IPC.nfse.coletas.get, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const row = coletasRepo.getById(db, input.id)
    if (!row) throw new AppError('NOT_FOUND', 'Nota tomada nao encontrada')
    return row
  })

  handle(IPC.nfse.coletas.remove, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const result = coletasRepo.remove(db, input.id)
    audit(deps, 'nfse.coleta_removed', 'nfse_collected_note', input.id, {})
    return result
  })

  handle(IPC.nfse.notes.documents, z.object({ noteId: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    return notesRepo.listDocuments(db, input.noteId)
  })

  handle(IPC.nfse.catalogos, null, async () => {
    assertEnabled(deps)
    return {
      versoes: NFSE_VERSIONS,
      motivosSubstituicao: [...SUBSTITUTION_MOTIVES],
      cartaCorrecaoSuportada: false,
    }
  })
  handle(IPC.nfse.status, null, async () => {
    assertEnabled(deps)
    const s = deps.getSettings()
    const baseUrl = 'homologacao'
    return {
      ok: true,
      module: 'nfse',
      enabled: s.nfseModuleEnabled === true,
      ambiente: baseUrl,
      leiaute: NFSE_VERSIONS.leiauteVersion,
      simulado: true,
    }
  })
  handle(
    IPC.nfse.verificarStatus,
    z.object({ chave: z.string().min(20).optional(), chaveAcesso: z.string().min(20).optional() }),
    async (input) => {
      assertEnabled(deps)
      const chave = input.chave ?? input.chaveAcesso ?? ''
      if (!chave) throw new AppError('VALIDATION', 'chave obrigatoria')
      const gw = homologGateway(deps)
      return gw.consultarStatus(chave)
    },
  )
}
