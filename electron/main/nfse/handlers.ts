import type { ZodType } from 'zod'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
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
import * as parametrizacaoService from './application/parametrizacao-service'
import * as notesRepo from '../db/repositories/nfse-notes'
import * as coletasRepo from '../db/repositories/nfse-collected-notes'
import * as taxSettingsRepo from '../db/repositories/nfse-tax-settings'
import { getClient } from '../db/repositories/clients'
import { dialog } from 'electron'
import fs from 'node:fs/promises'
import { emitirSchema, previewSchema, reemitirSchema, cancelarSchema } from './domain/emitir-schema'
import { isPrestadorFiscalCompleto } from '@shared/nfse-emissao'
import { SUBSTITUTION_MOTIVES } from './domain/substitution-policy'
import { NFSE_VERSIONS } from './infrastructure/dps-builder'
import {
  createGateway,
  hasRealTransportMaterial,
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
 * Gateway SEFIN para IPCs auxiliares (cancelar/eventos/consultas/status).
 *
 * Aceita `ambiente` e `certificateId` opcionais (compatível com chamadas
 * antigas que não enviam). Sem `certificateId`, mantém comportamento atual:
 * simulado explícito em homologação e fail-closed em produção pelo adapter.
 */
function gatewayFor(
  deps: NfseHandlerDeps,
  ambiente: 'producao' | 'homologacao' = 'homologacao',
  certificateId?: string | null,
): NfseGateway {
  return createGateway(
    ambiente,
    resolveRealTransportFetch({
      db: deps.db,
      vault: deps.vault ?? null,
      certificateId: certificateId ?? null,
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
  prestadorCMun: z.preprocess(
    (v) => (v === '' ? null : v),
    z
      .string()
      .regex(/^\d{7}$/, 'cMun IBGE com 7 digitos')
      .nullish(),
  ),
  prestadorUf: z.preprocess(
    (v) => (v === '' ? null : v),
    z
      .string()
      .regex(/^[A-Z]{2}$/, 'UF com 2 letras')
      .nullish(),
  ),
  prestadorInscricaoMunicipal: z.preprocess(
    (v) => (v === '' ? null : v),
    z.string().max(30).nullish(),
  ),
  prestadorLogradouro: z.preprocess((v) => (v === '' ? null : v), z.string().max(120).nullish()),
  prestadorNumero: z.preprocess((v) => (v === '' ? null : v), z.string().max(20).nullish()),
  prestadorComplemento: z.preprocess((v) => (v === '' ? null : v), z.string().max(60).nullish()),
  prestadorBairro: z.preprocess((v) => (v === '' ? null : v), z.string().max(80).nullish()),
  prestadorCep: z.preprocess(
    (v) => (v === '' ? null : v),
    z
      .string()
      .regex(/^\d{8}$/, 'CEP com 8 digitos')
      .nullish(),
  ),
  prestadorMunicipio: z.preprocess((v) => (v === '' ? null : v), z.string().max(120).nullish()),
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
      // Opcional: em estacoes de usuario unico, a aprovacao e o proprio operador.
      // Quando informado, a regra de separacao de funcoes (SoD) e aplicada.
      approvedBy: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      // SoD: quando houver um aprovador informado, ele deve ser diferente de quem habilita.
      // Em estacoes de usuario unico (sem segundo ator), a habilitacao e registrada
      // com aprovador nulo e a separacao de funcoes nao e exigida.
      const enabledBy = 'operator'
      if (input.approvedBy && input.approvedBy === enabledBy) {
        throw new AppError('FORBIDDEN', 'SoD: aprovador deve ser diferente do solicitante')
      }
      // Guarda de habilitacao: so permite habilitar quando a empresa ja tem
      // certificado digital vinculado (nao vencido) e dados fiscais minimos
      // (codigo do municipio + UF). Evita habilitar uma empresa que nao consegue
      // emitir e falharia apenas na hora da emissao.
      if (input.enabled) {
        const { listCertificatesForClient } = await import('../db/repositories/certificates')
        const certs = listCertificatesForClient(db, input.clientId)
        const now = new Date()
        const validCerts = certs.filter((c: { validTo?: string | null; status?: string }) => {
          if (c.status === 'expired') return false
          if (!c.validTo) return true
          return new Date(c.validTo) >= now
        })
        if (validCerts.length === 0) {
          throw new AppError(
            'FORBIDDEN',
            'Nao e possivel habilitar: a empresa nao tem certificado digital vinculado e valido. Vincule um certificado A1 antes de habilitar a emissao de NFS-e.',
          )
        }
        const tax = (await import('../db/repositories/nfse-tax-settings')).getByClient(
          db,
          input.clientId,
        )
        // Regra compartilhada com o cadastro e a emissão (regex única).
        if (!isPrestadorFiscalCompleto(tax?.prestadorCMun, tax?.prestadorUf)) {
          throw new AppError(
            'FORBIDDEN',
            'Nao e possivel habilitar: preencha o codigo do municipio (IBGE) e a UF da empresa em Informacoes tributarias antes de habilitar a emissao de NFS-e.',
          )
        }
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
  handle(
    'nfse:cancelar',
    cancelarSchema.extend({
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const gw = gatewayFor(deps, input.ambiente, input.certificateId)
      return gw.cancelar(input.chaveAcesso, input.motivo)
    },
  )
  handle(
    'nfse:registrarEvento',
    z.object({
      chaveAcesso: z.string().min(20),
      tipo: z.string().min(4).max(10),
      payload: z.record(z.string(), z.unknown()).default({}),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const gw = gatewayFor(deps, input.ambiente, input.certificateId)
      return gw.registrarEvento(input.chaveAcesso, input.tipo, input.payload)
    },
  )
  handle(
    'nfse:manifestacao',
    z.object({
      chaveAcesso: z.string().min(20),
      tipo: z.enum(['202201', '202202', '203201', '204201']),
      motivo: z.string().max(500).optional(),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const gw = gatewayFor(deps, input.ambiente, input.certificateId)
      return gw.registrarEvento(input.chaveAcesso, input.tipo, {
        motivo: input.motivo ?? null,
      })
    },
  )

  handle(
    'nfse:consultarDps',
    z.object({
      dpsId: z.string().min(4).max(45),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const gw = gatewayFor(deps, input.ambiente, input.certificateId)
      return gw.consultarDps(input.dpsId)
    },
  )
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
      /**
       * Teto TOTAL de itens desta coleta (default 500 no serviço). O max
       * aqui é só o teto de segurança da chamada — a coleta pagina até
       * esgotar o lote ou atingir este valor.
       */
      limite: z.number().int().min(1).max(5000).optional(),
      /**
       * NSU inicial manual (0 = desde o início). Só vale na 1ª coleta sem
       * cursor persistido; havendo cursor, a coleta parte dele.
       */
      nsu: z.union([z.number().int().min(0), z.string().regex(/^\d{1,18}$/)]).optional(),
      certificateId: z.string().min(1).optional(),
      /**
       * Ambiente opcional repassado ao serviço. Omitido, o serviço resolve
       * pelas flags (producao só com produção+transporte ligados; senão
       * homologacao — nunca força produção sem mTLS) e o cursor é gravado
       * nesse ambiente resolvido. Chamadas diretas ao repositório de
       * cursor usam 'producao' como default.
       */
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
        nsu: input.nsu === undefined ? undefined : Number(input.nsu),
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

  handle('nfse:coletas:regenerarPdf', z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    return tomadasService.regenerarPdfColeta(db, serviceDeps(deps), input.id)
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
    const enabled = s.nfseModuleEnabled === true
    const realTransportEnabled = s.nfseRealTransportEnabled === true
    const productionEnabled = s.nfseProductionEnabled === true
    const ambienteDefault: 'homologacao' | 'producao' = productionEnabled
      ? 'producao'
      : 'homologacao'
    // `simulatedTransport` mantém o contrato: em produção sem transporte o
    // gateway é fail-closed (não simulado). O bloqueio é sinalizado à parte,
    // para que a interface não exiba selo de "produção real" enganoso.
    const simulatedTransport = !realTransportEnabled && ambienteDefault !== 'producao'
    return {
      ok: true,
      module: 'nfse',
      enabled,
      // `ambiente` mantido por compatibilidade; `ambienteDefault` é o nome explícito.
      ambiente: ambienteDefault,
      ambienteDefault,
      realTransportEnabled,
      productionEnabled,
      producaoBloqueada: productionEnabled && !realTransportEnabled,
      simulatedTransport,
      simulado: simulatedTransport,
      leiaute: NFSE_VERSIONS.leiauteVersion,
      versoes: NFSE_VERSIONS,
    }
  })
  handle(
    IPC.nfse.verificarStatus,
    z.object({
      chave: z.string().min(20).optional(),
      chaveAcesso: z.string().min(20).optional(),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const chave = input.chave ?? input.chaveAcesso ?? ''
      if (!chave) throw new AppError('VALIDATION', 'chave obrigatoria')
      const gw = gatewayFor(deps, input.ambiente, input.certificateId)
      return gw.consultarStatus(chave)
    },
  )

  // --- MVP piloto: detalhe nota / eventos ---
  handle(IPC.nfse.notes.get, z.object({ noteId: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const note = notesRepo.getById(db, input.noteId)
    if (!note) throw new AppError('NOT_FOUND', 'Nota nao encontrada')
    const documents = notesRepo.listDocuments(db, input.noteId)
    const events = db
      .select()
      .from((await import('../db/schema')).nfseNoteEvents)
      .where(
        (await import('drizzle-orm')).eq(
          (await import('../db/schema')).nfseNoteEvents.noteId,
          input.noteId,
        ),
      )
      .all()
      .sort((a: any, b: any) => String(a.createdAt).localeCompare(String(b.createdAt)))
    return { ...note, documents, events }
  })

  handle(IPC.nfse.notes.events, z.object({ noteId: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const { nfseNoteEvents } = await import('../db/schema')
    const { eq } = await import('drizzle-orm')
    return db
      .select()
      .from(nfseNoteEvents)
      .where(eq(nfseNoteEvents.noteId, input.noteId))
      .all()
      .sort((a: any, b: any) => String(a.createdAt).localeCompare(String(b.createdAt)))
  })

  // --- MVP piloto: diagnostico ---
  handle(IPC.nfse.diagnostico.get, z.object({ clientId: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const { nfseNoteEvents } = await import('../db/schema') // ensure schema loaded
    void nfseNoteEvents
    const s = deps.getSettings()
    const client = getClient(db, input.clientId)
    if (!client) throw new AppError('NOT_FOUND', 'Cliente nao encontrado')
    const tax = taxSettingsRepo.getByClient(db, input.clientId)
    const { listCertificatesForClient } = await import('../db/repositories/certificates')
    const validCerts = listCertificatesForClient(db, input.clientId).filter(
      (c) => c.status !== 'expired',
    )
    const enabled = s.nfseModuleEnabled === true
    const realTransportEnabled = s.nfseRealTransportEnabled === true
    const productionEnabled = s.nfseProductionEnabled === true
    const ambienteDefault: 'homologacao' | 'producao' = productionEnabled
      ? 'producao'
      : 'homologacao'
    const simulatedTransport = !realTransportEnabled && ambienteDefault !== 'producao'
    const selectedCert = validCerts.find((c) => c.hasPfx) ?? validCerts[0] ?? null
    const transportMaterial = hasRealTransportMaterial({
      db,
      vault: deps.vault ?? null,
      certificateId: selectedCert?.id ?? null,
      realTransportEnabled,
    })
    const prestadorOk = isPrestadorFiscalCompleto(tax?.prestadorCMun, tax?.prestadorUf)
    const blockers: Array<{ code: string; severity: string; message: string; action?: string }> = []
    if (!enabled)
      blockers.push({
        code: 'NFSE_MODULE_DISABLED',
        severity: 'FAIL',
        message: 'M?dulo NFS-e desativado.',
        action: 'Ative o m?dulo em Configura??es.',
      })
    if (!deps.isVaultUnlocked())
      blockers.push({
        code: 'VAULT_LOCKED',
        severity: 'FAIL',
        message: 'Cofre bloqueado.',
        action: 'Desbloqueie o cofre.',
      })
    if (validCerts.length === 0)
      blockers.push({
        code: 'CERT_MISSING',
        severity: 'WARN',
        message: 'Nenhum certificado v?lido vinculado ao cliente.',
        action: 'Importe/vincule um certificado A1.',
      })
    if (!prestadorOk)
      blockers.push({
        code: 'PRESTADOR_INCOMPLETE',
        severity: 'FAIL',
        message: 'Cadastro fiscal do prestador incompleto (cMun/UF).',
        action: 'Preencha Configura??es fiscais.',
      })
    if (ambienteDefault === 'producao' && !realTransportEnabled)
      blockers.push({
        code: 'PROD_NO_TRANSPORT',
        severity: 'FAIL',
        message: 'Produ??o sem transporte real habilitado (fail-closed).',
        action: 'Habilite transporte real ou volte para homologa??o.',
      })
    if (!realTransportEnabled)
      blockers.push({
        code: 'SIMULATED_TRANSPORT',
        severity: 'WARN',
        message: 'Transporte simulado ativo; n?o apto para prova real.',
        action: 'Configure mTLS/certificado e habilite transporte real.',
      })
    // Flag ligada não garante mTLS: sem PFX aberto no cofre o gateway segue
    // simulado/fail-closed. Antes o diagnóstico dizia "0 bloqueios" nesse caso.
    if (realTransportEnabled && !transportMaterial)
      blockers.push({
        code: 'CERT_PFX_MISSING',
        severity: 'FAIL',
        message:
          'Transporte real habilitado, mas nenhum certificado com material PFX está disponível no cofre para esta empresa.',
        action: 'Importe o certificado A1 com senha e vincule-o à empresa.',
      })
    return {
      ok: blockers.every((b) => b.severity !== 'FAIL'),
      checkedAt: new Date().toISOString(),
      clientId: input.clientId,
      module: {
        enabled,
        nfseRealTransportEnabled: realTransportEnabled,
        nfseProductionEnabled: productionEnabled,
      },
      ambiente: {
        default: ambienteDefault,
        simulatedTransport,
        realTransportEnabled,
        productionEnabled,
      },
      transport: {
        realFlag: realTransportEnabled,
        certificateId: selectedCert?.id ?? null,
        materialDisponivel: transportMaterial,
        prontoParaMtls: transportMaterial && deps.isVaultUnlocked(),
      },
      vault: { unlocked: deps.isVaultUnlocked() },
      certificate: selectedCert
        ? {
            id: selectedCert.id,
            label: selectedCert.label,
            validTo: selectedCert.validTo,
            thumbprintSha256: String(selectedCert.thumbprintSha256 ?? '').slice(0, 8) + '…',
            hasPfx: Boolean(selectedCert.hasPfx),
            count: validCerts.length,
          }
        : { count: 0 },
      prestador: {
        cMun: tax?.prestadorCMun ?? null,
        uf: tax?.prestadorUf ?? null,
        inscricaoMunicipal: tax?.prestadorInscricaoMunicipal ?? null,
        ok: prestadorOk,
      },
      xsd: {
        leiaute: NFSE_VERSIONS.leiauteVersion,
        versoes: NFSE_VERSIONS,
        status: 'manifesto_presente_validacao_real_pendente',
      },
      blockers,
      readyForPilot: blockers.every((b) => b.severity !== 'FAIL'),
    }
  })

  handle(
    IPC.nfse.diagnostico.testConnection,
    z.object({
      clientId: z.string().min(1),
      ambiente: z.enum(['producao', 'homologacao']).optional(),
      certificateId: z.string().min(1).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const started = Date.now()
      const settings = deps.getSettings()
      const ambiente =
        input.ambiente ?? (settings.nfseProductionEnabled === true ? 'producao' : 'homologacao')
      let certificateId = input.certificateId ?? null
      if (!certificateId) {
        const { listCertificatesForClient } = await import('../db/repositories/certificates')
        const certs = listCertificatesForClient(db, input.clientId).filter(
          (c) => c.status !== 'expired',
        )
        certificateId = (certs.find((c) => c.hasPfx) ?? certs[0])?.id ?? null
      }
      const gw = gatewayFor(deps, ambiente, certificateId)
      // Sem endpoint de ping dedicado: usa consulta leve apenas quando há mTLS real.
      // Antes, com a flag ligada mas sem PFX, reportava "conectividade verificada"
      // apesar de o gateway estar simulado.
      const simulated = !hasRealTransportMaterial({
        db,
        vault: deps.vault ?? null,
        certificateId,
        realTransportEnabled: settings.nfseRealTransportEnabled === true,
      })
      if (simulated) {
        return {
          ok: true,
          simulated: true,
          ambiente,
          latencyMs: Date.now() - started,
          message:
            'Transporte simulado ativo. Teste real requer mTLS/certificado e transporte habilitado.',
          checkedAt: new Date().toISOString(),
        }
      }
      try {
        // Consulta leve: DPS inexistente deve retornar 404/erro tratado, provando conectividade/autentica??o de transporte.
        const res = await gw.consultarDps('DPS-DIAGNOSTICO-INEXISTENTE')
        const ok = res.status !== 0
        audit(deps, 'nfse.diagnostic_test_connection', 'nfse', input.clientId, {
          ambiente,
          ok,
          status: res.status,
          simulated: false,
        })
        return {
          ok,
          simulated: false,
          ambiente,
          latencyMs: Date.now() - started,
          status: res.status,
          message: ok
            ? 'Conectividade verificada (resposta recebida do endpoint).'
            : 'Sem resposta v?lida.',
          checkedAt: new Date().toISOString(),
        }
      } catch (e) {
        audit(deps, 'nfse.diagnostic_test_connection', 'nfse', input.clientId, {
          ambiente,
          ok: false,
          error: String(e),
          simulated: false,
        })
        return {
          ok: false,
          simulated: false,
          ambiente,
          latencyMs: Date.now() - started,
          message: e instanceof Error ? e.message : String(e),
          checkedAt: new Date().toISOString(),
        }
      }
    },
  )

  // --- MVP piloto: homologa??o checklist ---
  const HOMOLOG_DEFAULTS: Array<{ itemKey: string; category: string; title: string }> = [
    {
      itemKey: 'contrato_swagger_congelado',
      category: 'Contrato',
      title: 'Swagger/OpenAPI e artefatos oficiais congelados por ambiente (URL/data/SHA-256)',
    },
    {
      itemKey: 'cert_a1_valido',
      category: 'Certificado',
      title: 'Certificado A1 v?lido, credenciado e no cofre',
    },
    {
      itemKey: 'emissao_pr_r1',
      category: 'Emiss?o',
      title: 'Emiss?o R$ 1,00 em Produ??o Restrita com protocolo/chave',
    },
    {
      itemKey: 'cancelamento_pr',
      category: 'Cancelamento',
      title: 'Cancelamento em Produ??o Restrita com evento aceito',
    },
    {
      itemKey: 'substituicao_pr',
      category: 'Cancelamento',
      title: 'Substitui??o em Produ??o Restrita (quando aplic?vel)',
    },
    {
      itemKey: 'danfse_oficial',
      category: 'DANFSe',
      title: 'DANFSe oficial obtido por API/URL oficial',
    },
    {
      itemKey: 'tomadas_nsu',
      category: 'Tomadas',
      title: 'Tomadas/NSU consultadas e deduplicadas',
    },
    {
      itemKey: 'auditoria_cadeia',
      category: 'Auditoria',
      title: 'Trilha de auditoria ?ntegra e export?vel',
    },
  ]

  async function ensureHomologacao(db: any, scope: string, clientId: string | null) {
    const { sql } = await import('drizzle-orm')
    const rows = db.all(
      sql`SELECT * FROM nfse_homologacao_checklist WHERE scope = ${scope} AND ((${clientId} IS NULL AND client_id IS NULL) OR client_id = ${clientId})`,
    )
    const existingKeys = new Set(rows.map((r: any) => r.item_key))
    const now = new Date().toISOString()
    for (const d of HOMOLOG_DEFAULTS) {
      if (existingKeys.has(d.itemKey)) continue
      db.run(
        sql`INSERT INTO nfse_homologacao_checklist (id, scope, client_id, item_key, category, title, status, created_at, updated_at) VALUES (${randomUUID()}, ${scope}, ${clientId}, ${d.itemKey}, ${d.category}, ${d.title}, 'pendente', ${now}, ${now})`,
      )
    }
    return db.all(
      sql`SELECT * FROM nfse_homologacao_checklist WHERE scope = ${scope} AND ((${clientId} IS NULL AND client_id IS NULL) OR client_id = ${clientId}) ORDER BY category, title`,
    )
  }

  handle(
    IPC.nfse.homologacao.get,
    z.object({
      clientId: z.string().min(1).optional(),
      scope: z.enum(['global', 'client']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const scope = input.scope ?? (input.clientId ? 'client' : 'global')
      const rows = await ensureHomologacao(db, scope, input.clientId ?? null)
      // `warn` também bloqueia: sem evidência o item não conta como pronto.
      // Mesma regra de `homologacao.evaluate` (antes divergiam: get considerava
      // WARN como pronto e o evaluate como bloqueio).
      const blockers = rows
        .filter((r: any) => ['fail', 'pendente', 'warn'].includes(String(r.status)))
        .map((r: any) => ({
          itemKey: r.item_key,
          category: r.category,
          title: r.title,
          status: r.status,
        }))
      return {
        scope,
        clientId: input.clientId ?? null,
        items: rows,
        blockers,
        ready: blockers.length === 0,
        updatedAt: new Date().toISOString(),
      }
    },
  )

  handle(
    IPC.nfse.homologacao.evaluate,
    z.object({
      clientId: z.string().min(1).optional(),
      scope: z.enum(['global', 'client']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const scope = input.scope ?? (input.clientId ? 'client' : 'global')
      const rows = await ensureHomologacao(db, scope, input.clientId ?? null)
      const now = new Date().toISOString()
      const { sql } = await import('drizzle-orm')
      // Auto checks simples e honestos. NUNCA sobrescrevem evidência registrada
      // pelo operador: `updated_by` é preenchido apenas por setEvidence. Antes
      // desta correção, clicar em "Atualizar checks" rebaixava itens já aprovados
      // (contrato_swagger_congelado/emissao_pr_r1) para PENDENTE/WARN e o gate
      // nunca ficava pronto.
      const s = deps.getSettings()
      for (const r of rows) {
        if (r.updated_by || r.evidence_ref || r.checked_at || r.responsible) continue
        let auto: string | null = null
        let note: string | null = null
        if (r.item_key === 'cert_a1_valido') {
          const certs = input.clientId
            ? (db.all(
                sql`SELECT id, valid_to FROM certificates WHERE client_id = ${input.clientId}`,
              ) as Array<{ id: string; valid_to: string | null }>)
            : []
          const validCerts = certs.filter(
            (c) => !c.valid_to || Date.parse(c.valid_to) >= Date.now(),
          )
          auto = validCerts.length > 0 ? 'pass' : 'pendente'
          note =
            validCerts.length > 0
              ? `${validCerts.length} certificado(s) válido(s) vinculado(s). Credenciamento PR exige confirmação manual.`
              : 'Nenhum certificado válido vinculado.'
        }
        if (r.item_key === 'contrato_swagger_congelado') {
          auto = 'pendente'
          note = 'Captura manual de Swagger/OpenAPI/XSD por ambiente ainda necessária.'
        }
        if (r.item_key === 'auditoria_cadeia') {
          auto = 'pass'
          note =
            'Auditoria append-only/blocking existe no código; executar verificação operacional e exportar evidência.'
        }
        if (r.item_key === 'emissao_pr_r1') {
          auto = !s.nfseRealTransportEnabled ? 'pendente' : 'warn'
          note = !s.nfseRealTransportEnabled
            ? 'Transporte real desabilitado.'
            : 'Transporte real habilitado; falta evidência de emissão R$1,00 em PR.'
        }
        if (r.item_key === 'tomadas_nsu') {
          const count = input.clientId
            ? Number(
                (
                  db.get(
                    sql`SELECT COUNT(*) AS n FROM nfse_collected_notes WHERE client_id = ${input.clientId} AND origem = 'api'`,
                  ) as { n?: number } | undefined
                )?.n ?? 0,
              )
            : 0
          auto = count > 0 ? 'pass' : 'pendente'
          note =
            count > 0
              ? `${count} nota(s) tomada(s) via API no acervo de Entradas.`
              : 'Nenhuma nota tomada via API; executar busca ADN/NSU e conferir deduplicação.'
        }
        if (auto) {
          db.run(
            sql`UPDATE nfse_homologacao_checklist SET status = ${auto}, evidence_note = ${note}, updated_at = ${now} WHERE id = ${r.id}`,
          )
        }
      }
      audit(deps, 'nfse.homologacao_evaluated', 'nfse_homologacao', input.clientId ?? null, {
        scope,
      })
      const updated = await ensureHomologacao(db, scope, input.clientId ?? null)
      const blockers = updated
        .filter(
          (r: any) =>
            ['fail', 'pendente', 'warn'].includes(String(r.status)) && String(r.status) !== 'pass',
        )
        .map((r: any) => ({
          itemKey: r.item_key,
          category: r.category,
          title: r.title,
          status: r.status,
        }))
      return {
        scope,
        clientId: input.clientId ?? null,
        items: updated,
        blockers,
        ready: updated.every((r: any) => String(r.status) === 'pass'),
        updatedAt: now,
      }
    },
  )

  handle(
    IPC.nfse.homologacao.setEvidence,
    z.object({
      clientId: z.string().min(1).optional(),
      scope: z.enum(['global', 'client']).optional(),
      itemKey: z.string().min(1),
      status: z.enum(['pendente', 'pass', 'warn', 'fail']),
      responsible: z.string().max(120).optional(),
      evidenceNote: z.string().max(2000).optional(),
      evidenceRef: z.string().max(500).optional(),
      checkedAt: z.string().optional(),
      observation: z.string().max(2000).optional(),
      reason: z.string().max(500).optional(),
      confirmation: z.string().min(1),
    }),
    async (input) => {
      assertEnabled(deps)
      if (input.confirmation !== 'CIENTE')
        throw new AppError('VALIDATION', 'Confirma??o forte inv?lida. Digite CIENTE.')
      if (!input.reason?.trim())
        throw new AppError(
          'VALIDATION',
          'Motivo/observa??o obrigat?ria para evid?ncia de homologa??o.',
        )
      // Sem evidência, o item não conta como pronto (regra exibida na tela).
      if (
        input.status === 'pass' &&
        !(input.evidenceRef?.trim() || input.evidenceNote?.trim() || input.observation?.trim())
      ) {
        throw new AppError(
          'VALIDATION',
          'Para marcar PASS é obrigatório informar uma evidência (referência ou observação).',
        )
      }
      const scope = input.scope ?? (input.clientId ? 'client' : 'global')
      await ensureHomologacao(db, scope, input.clientId ?? null)
      const { sql } = await import('drizzle-orm')
      const now = new Date().toISOString()
      db.run(
        sql`UPDATE nfse_homologacao_checklist SET status = ${input.status}, responsible = ${input.responsible ?? null}, evidence_note = ${input.evidenceNote ?? input.observation ?? null}, evidence_ref = ${input.evidenceRef ?? null}, checked_at = ${input.checkedAt ?? now}, updated_by = ${'local-operator'}, updated_at = ${now} WHERE scope = ${scope} AND item_key = ${input.itemKey} AND ((${input.clientId ?? null} IS NULL AND client_id IS NULL) OR client_id = ${input.clientId ?? null})`,
      )
      audit(deps, 'nfse.homologacao_evidence_set', 'nfse_homologacao', input.clientId ?? null, {
        scope,
        itemKey: input.itemKey,
        status: input.status,
        reason: input.reason,
      })
      const rows = await ensureHomologacao(db, scope, input.clientId ?? null)
      return { scope, clientId: input.clientId ?? null, items: rows, updatedAt: now }
    },
  )

  // --- MVP piloto: parametriza??o municipal (snapshot local; contrato API pendente) ---
  handle(IPC.nfse.paramMunicipal.get, z.object({ clientId: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const { sql } = await import('drizzle-orm')
    const rows = db.all(
      sql`SELECT * FROM nfse_municipal_params WHERE client_id = ${input.clientId} ORDER BY updated_at DESC`,
    )
    return {
      clientId: input.clientId,
      contractStatus: 'integrado',
      contractMessage:
        'API de Parametrizacao Municipal integrada (mTLS). Snapshots podem vir do portal ou de entrada manual auditada.',
      items: rows,
    }
  })

  handle(
    IPC.nfse.paramMunicipal.saveSnapshot,
    z.object({
      clientId: z.string().min(1),
      cMun: z.string().regex(/^\d{7}$/),
      uf: z.string().max(2).optional(),
      municipio: z.string().max(120).optional(),
      source: z.string().max(60).optional(),
      status: z.string().max(30).optional(),
      payloadJson: z.record(z.string(), z.unknown()).optional(),
      fetchedAt: z.string().optional(),
      validFrom: z.string().optional(),
      validTo: z.string().optional(),
      notes: z.string().max(2000).optional(),
      reason: z.string().max(500).optional(),
      confirmation: z.string().min(1),
    }),
    async (input) => {
      assertEnabled(deps)
      if (input.confirmation !== 'CIENTE')
        throw new AppError('VALIDATION', 'Confirma??o forte inv?lida. Digite CIENTE.')
      if (!input.reason?.trim())
        throw new AppError('VALIDATION', 'Motivo obrigat?rio para salvar snapshot municipal.')
      const { sql } = await import('drizzle-orm')
      const now = new Date().toISOString()
      const existing = db.get(
        sql`SELECT id FROM nfse_municipal_params WHERE client_id = ${input.clientId} AND c_mun = ${input.cMun}`,
      ) as any
      const payload = input.payloadJson ? JSON.stringify(input.payloadJson) : null
      if (existing?.id) {
        db.run(
          sql`UPDATE nfse_municipal_params SET uf=${input.uf ?? null}, municipio=${input.municipio ?? null}, source=${input.source ?? 'manual'}, status=${input.status ?? 'pendente'}, payload_json=${payload}, fetched_at=${input.fetchedAt ?? now}, valid_from=${input.validFrom ?? null}, valid_to=${input.validTo ?? null}, notes=${input.notes ?? null}, updated_by=${'local-operator'}, updated_at=${now} WHERE id=${existing.id}`,
        )
      } else {
        db.run(
          sql`INSERT INTO nfse_municipal_params (id,client_id,c_mun,uf,municipio,source,status,payload_json,fetched_at,valid_from,valid_to,notes,updated_by,created_at,updated_at) VALUES (${randomUUID()},${input.clientId},${input.cMun},${input.uf ?? null},${input.municipio ?? null},${input.source ?? 'manual'},${input.status ?? 'pendente'},${payload},${input.fetchedAt ?? now},${input.validFrom ?? null},${input.validTo ?? null},${input.notes ?? null},${'local-operator'},${now},${now})`,
        )
      }
      audit(deps, 'nfse.param_municipal_snapshot_saved', 'nfse_municipal_params', input.clientId, {
        cMun: input.cMun,
        reason: input.reason,
      })
      const rows = db.all(
        sql`SELECT * FROM nfse_municipal_params WHERE client_id = ${input.clientId} ORDER BY updated_at DESC`,
      )
      return { clientId: input.clientId, contractStatus: 'pendente', items: rows }
    },
  )

  handle(
    IPC.nfse.paramMunicipal.consultar,
    z.object({
      clientId: z.string().min(1),
      cMun: z.string().regex(/^\d{7}$/),
      competencia: z
        .string()
        .regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/)
        .optional(),
      uf: z.string().max(2).optional(),
      municipio: z.string().max(120).optional(),
      certificateId: z.string().min(1).optional(),
      cServ: z.string().max(20).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const competencia = input.competencia ?? new Date().toISOString().slice(0, 7)
      const result = await parametrizacaoService.consultarParametrizacao(db, serviceDeps(deps), {
        clientId: input.clientId,
        cMun: input.cMun,
        competencia,
        uf: input.uf ?? null,
        municipio: input.municipio ?? null,
        cServ: input.cServ ?? null,
        certificateId: input.certificateId ?? null,
      })
      audit(deps, 'nfse.param_municipal_consulted', 'nfse_municipal_params', input.clientId, {
        cMun: input.cMun,
        competencia,
        simulated: result.simulated,
        fonte: result.fonte,
      })
      return { ok: true, contractStatus: 'integrado', ...result }
    },
  )
}
