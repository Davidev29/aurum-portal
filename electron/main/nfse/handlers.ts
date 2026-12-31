import type { ZodType } from 'zod'
import { z } from 'zod'
import type { IpcMainInvokeEvent } from 'electron'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { AppError } from '../errors'
import * as tomadasService from './application/tomadas-service'
import { runNfseColetaRound } from './application/coleta-worker'
import { coletaKey, withColeta } from './application/coleta-lock'
import * as coletasRepo from '../db/repositories/nfse-collected-notes'
import * as eventosRepo from '../db/repositories/nfse-events'
import * as nsuControlRepo from './infrastructure/nfse-nsu-control'
import { getClient } from '../db/repositories/clients'
import { dialog } from 'electron'
import fs from 'node:fs/promises'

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
  /** Avisa o renderer (contadores/listas NFS-e) depois de coleta manual. */
  broadcast?: (channel: string, payload?: unknown) => void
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

export function registerNfseHandlers(deps: NfseHandlerDeps): void {
  const { handle, db } = deps

  handle(IPC.nfse.coletas.list, z.object({ clientId: z.string().optional() }), async (input) => {
    assertEnabled(deps)
    return input.clientId ? coletasRepo.listByClient(db, input.clientId) : coletasRepo.listAll(db)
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
      // Mesmo lock do Worker DF-e: nunca duas consultas ao ADN para a mesma
      // empresa/ambiente (o cursor teria dois donos).
      const ambiente = input.ambiente ?? tomadasService.resolverAmbienteNfse(deps.getSettings())
      const resultado = await withColeta(coletaKey(input.clientId, ambiente), () =>
        tomadasService.buscarTomadas(db, serviceDeps(deps), {
          clientId: input.clientId,
          competencia: input.competencia,
          periodoInicio: input.periodoInicio,
          periodoFim: input.periodoFim,
          limite: input.limite,
          nsu: input.nsu === undefined ? undefined : Number(input.nsu),
          certificateId: input.certificateId ?? null,
          ambiente,
        }),
      )
      // Coleta manual também alimenta as abas/contadores NFS-e ao vivo (o
      // Worker já faz isso por empresa); sem evento a UI só reagia ao reabrir.
      const novas = Number((resultado as { novas?: number } | null)?.novas ?? 0)
      const atualizadas = Number((resultado as { atualizadas?: number } | null)?.atualizadas ?? 0)
      if (novas > 0 || atualizadas > 0) {
        deps.broadcast?.('nfse:changed', { origem: 'manual', clientId: input.clientId })
      }
      return resultado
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

  handle(IPC.nfse.coletas.regenerarPdf, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    return tomadasService.regenerarPdfColeta(db, serviceDeps(deps), input.id)
  })

  handle(
    IPC.nfse.coletas.recuperarArquivos,
    z.object({
      clientId: z.string().min(1),
      nsu: z.number().int().min(0).optional(),
      limite: z.number().int().min(1).max(5000).optional(),
      certificateId: z.string().min(1).optional(),
      ambiente: z.enum(['homologacao', 'producao']).optional(),
    }),
    async (input) => {
      assertEnabled(deps)
      const ambiente = input.ambiente ?? tomadasService.resolverAmbienteNfse(deps.getSettings())
      const resultado = await withColeta(coletaKey(input.clientId, ambiente), () =>
        tomadasService.recuperarArquivosFaltantes(db, serviceDeps(deps), {
          clientId: input.clientId,
          nsu: input.nsu,
          limite: input.limite,
          certificateId: input.certificateId ?? null,
          ambiente,
        }),
      )
      if (resultado.xmlRecuperados > 0 || resultado.pdfRecuperados > 0) {
        deps.broadcast?.('nfse:changed', {
          origem: 'recuperacao',
          clientId: input.clientId,
        })
      }
      return resultado
    },
  )

  handle(IPC.nfse.coletas.remove, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const result = coletasRepo.remove(db, input.id)
    audit(deps, 'nfse.coleta_removed', 'nfse_collected_note', input.id, {})
    return result
  })

  // Saúde da coleta NFS-e (Worker + manual): cursors NSU por empresa/ambiente,
  // backoff e janela do ADN. Somente leitura.
  handle(IPC.nfse.coletas.health, null, async () => {
    assertEnabled(deps)
    const settings = deps.getSettings()
    const ambiente = tomadasService.resolverAmbienteNfse(settings)
    const agora = Date.now()
    const items = nsuControlRepo.listAll(db).map((ctrl) => ({
      clientId: ctrl.clientId,
      cnpjConsulta: ctrl.cnpjConsulta,
      ambiente: ctrl.ambiente,
      ultNsu: ctrl.ultNsu,
      lastSyncAt: ctrl.lastSyncAt,
      lastError: ctrl.lastError,
      backoffUntil: ctrl.backoffUntil,
      errorCount: ctrl.errorCount,
      proximoPermitido: ctrl.backoffUntil
        ? ctrl.backoffUntil
        : ctrl.lastSyncAt
          ? new Date(Date.parse(ctrl.lastSyncAt) + 60 * 60_000).toISOString()
          : null,
      emBackoff: Boolean(ctrl.backoffUntil && Date.parse(ctrl.backoffUntil) > agora),
    }))
    return {
      ambiente,
      flags: {
        nfseModuleEnabled: settings.nfseModuleEnabled === true,
        dfeNfseEnabled: settings.dfeNfseEnabled === true,
        transporteReal: settings.nfseRealTransportEnabled === true,
        producao: settings.nfseProductionEnabled === true,
      },
      items,
    }
  })

  handle(
    IPC.nfse.coletas.counts,
    z.object({ clientId: z.string().optional() }).optional(),
    async (input) => {
      assertEnabled(deps)
      return coletasRepo.countByDirecao(db, input?.clientId ?? null)
    },
  )

  // Linha do tempo de eventos da nota (cancelamento/substituição/manifestações):
  // só metadados de negócio; XML cru e caminhos de disco nunca cruzam o IPC.
  handle(IPC.nfse.coletas.events, z.object({ id: z.string().min(1) }), async (input) => {
    assertEnabled(deps)
    const coleta = coletasRepo.getById(db, input.id)
    if (!coleta) throw new AppError('NOT_FOUND', 'Nota coletada nao encontrada')
    return eventosRepo.listByChave(db, coleta.clientId, coleta.chaveAcesso).map((evento) => ({
      id: evento.id,
      tpEvento: evento.tipoEvento ?? '',
      descricaoEvento: evento.descricao,
      nSeqEvento: evento.nSeqEvento,
      dataEvento: evento.dataEvento,
      status: evento.status,
      efeito: evento.efeito,
      nsu: evento.nsu,
      temXml: Boolean(evento.xmlRelativePath),
      createdAt: evento.createdAt,
    }))
  })

  // Ronda de coleta de TODAS as empresas sob demanda (botão "Buscar novas
  // notas"): mesmo serviço do Worker, com cooldown zerado e sem teto de
  // empresas. O lock por empresa continua impedindo consulta dupla.
  handle(
    IPC.nfse.coletas.buscarTodas,
    z.object({ maxEmpresas: z.number().int().min(1).max(10000).optional() }).optional(),
    async (input) => {
      assertEnabled(deps)
      if (!deps.isVaultUnlocked()) throw new AppError('FORBIDDEN', 'Cofre bloqueado')
      return runNfseColetaRound({
        db,
        getSettings: deps.getSettings,
        isVaultUnlocked: deps.isVaultUnlocked,
        audit: (type, entity, entityId, metadata) => audit(deps, type, entity, entityId, metadata),
        vault: deps.vault ?? null,
        cooldownMs: 0,
        maxEmpresas: input?.maxEmpresas ?? Number.POSITIVE_INFINITY,
      })
    },
  )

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
      ambienteDefault,
      realTransportEnabled,
      productionEnabled,
      producaoBloqueada: productionEnabled && !realTransportEnabled,
      simulatedTransport,
      simulado: simulatedTransport,
    }
  })
}
