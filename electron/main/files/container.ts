import { and, eq } from 'drizzle-orm'
import { getMandate, isAutoProtocolEnabled } from '../db/repositories/document-mandates'
import { computeDueDate } from '../../../shared/obligation-rules'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import {
  getObligationRow,
  listHolidays,
  listMonthOverview,
  setDelivery,
} from '../db/repositories/obligations'
import { obligationDeliveries } from '../db/schema'
import {
  PdfjsExtractionAdapter,
  type ExtractInput,
  type ExtractionAdapter,
  type SuggestInput,
  type WorkerClientOptions,
} from '../documents/extract-worker-client'
import type { DocumentAutomationDeps } from '../documents/automation'
import type { DocumentWatcherDeps } from '../documents/watcher'
import type { ProtocolDelivery, ProtocolDeliveryInput, ProtocolDeps } from '../documents/protocol'
import { AppError } from '../errors'
import { appendFileAuditEvent, buildFileAuditEvent, fileAuditResource } from './audit'
import type { FileAuditEventInput } from './audit'

export type RegisterDeliveryFn = (input: ProtocolDeliveryInput) => ProtocolDelivery

/**
 * Adaptador real com a raiz lida a cada chamada: `files:setRoot` pode trocar
 * a raiz durante a sessão e o adaptador não pode ficar preso ao caminho antigo.
 */
class LazyPdfjsAdapter implements ExtractionAdapter {
  private readonly adapters = new Set<PdfjsExtractionAdapter>()

  constructor(
    private readonly getSettings: () => AppSettings,
    private readonly options: Pick<
      WorkerClientOptions,
      'workerPath' | 'workerFactory' | 'timeoutMs'
    > = {},
  ) {}

  private current(): PdfjsExtractionAdapter {
    const settings = this.getSettings()
    const adapter = new PdfjsExtractionAdapter({
      root: settings.filesRoot?.path ?? '',
      isEnabled: () => this.getSettings().filesModuleEnabled === true,
      maxBytes: settings.filesMaxBytes,
      ...this.options,
    })
    this.adapters.add(adapter)
    return adapter
  }

  private async run<T>(fn: (adapter: PdfjsExtractionAdapter) => Promise<T>): Promise<T> {
    const adapter = this.current()
    try {
      return await fn(adapter)
    } finally {
      this.adapters.delete(adapter)
    }
  }

  extract(input: ExtractInput) {
    return this.run((adapter) => adapter.extract(input))
  }

  suggest(input: SuggestInput) {
    return this.run((adapter) => adapter.suggest(input))
  }

  inspect(input: { stagingPath: string }) {
    return this.run((adapter) => adapter.inspect(input))
  }

  cancelAll(): void {
    for (const adapter of this.adapters) adapter.cancelAll()
  }
}

/**
 * Liga `registerProtocol` à baixa real em `obligation_deliveries` usando o
 * repositório existente (sem escrever tabela diretamente). `setDelivery`
 * valida vínculo, regra de vencimento e idempotência.
 */
export function createRegisterDelivery(db: AppDatabase): RegisterDeliveryFn {
  return (input: ProtocolDeliveryInput): ProtocolDelivery => {
    const [year, month] = input.competence.split('-').map(Number)
    if (!year || !month || month < 1 || month > 12) {
      throw new AppError('VALIDATION', 'Competência inválida para a baixa')
    }
    const monthItem = listMonthOverview(db, input.competence).find(
      (item) => item.clientId === input.clientId && item.obligationId === input.obligationId,
    )
    let dueDate = monthItem?.dueDate ?? null
    if (!dueDate) {
      const obligation = getObligationRow(db, input.obligationId)
      if (!obligation) throw new AppError('NOT_FOUND', 'Obrigação não encontrada')
      dueDate = computeDueDate(
        {
          recurrence: obligation.recurrence,
          dueRule: obligation.dueRule,
          diaFixo: obligation.diaFixo,
          diaUtil: obligation.diaUtil,
          mesReferencia: obligation.mesReferencia,
          antecedenciaNotificacaoDias: obligation.antecedenciaNotificacaoDias,
        },
        year,
        month - 1,
        listHolidays(db).map((holiday) => holiday.date),
      )
    }
    if (!dueDate) throw new AppError('VALIDATION', 'Obrigação sem vencimento nesta competência')

    const result = setDelivery(db, {
      clientId: input.clientId,
      obligationId: input.obligationId,
      dueDate,
      delivered: true,
    })
    if (!result.delivered || !result.completedAt) {
      throw new AppError('CONFLICT', 'Não foi possível registrar a baixa da obrigação')
    }
    const row = db
      .select({ id: obligationDeliveries.id })
      .from(obligationDeliveries)
      .where(
        and(
          eq(obligationDeliveries.clientId, input.clientId),
          eq(obligationDeliveries.obligationId, input.obligationId),
          eq(obligationDeliveries.dueDate, dueDate),
        ),
      )
      .get()
    if (!row) throw new AppError('NOT_FOUND', 'Baixa registrada sem identificador')
    return { id: row.id, completedAt: result.completedAt }
  }
}

export interface FilesContainerInput {
  db: AppDatabase
  getSettings: () => AppSettings
  broadcast?: (channel: string, payload?: unknown) => void
  /** Chave mestra do cofre — usada apenas para o HMAC do resource de auditoria. */
  masterKey?: Buffer
  /** Seam de teste; substitui `fileAuditResource`. */
  resource?: (relativePath: string) => string
  /** Seam de teste; substitui build+append da trilha encadeada. */
  audit?: (event: FileAuditEventInput) => void
  /** Seam de teste; padrão: pdfjs no worker. */
  adapter?: ExtractionAdapter
  /** Seam de teste; padrão: gravação via `setDelivery`. */
  registerDelivery?: RegisterDeliveryFn
  /** Seam de teste; padrão: mandato ativo em `document_mandates`. */
  mandateResolver?: (clientId: string, obligationId: string) => string | null
  /** Seam de teste; padrão: `document_auto_protocol` com fallback global. */
  autoProtocolResolver?: (clientId: string, obligationId: string) => boolean
  now?: () => string
  workerOptions?: Pick<WorkerClientOptions, 'workerPath' | 'workerFactory' | 'timeoutMs'>
}

export interface FilesContainer {
  automation: DocumentAutomationDeps
  protocol: ProtocolDeps
  watcher: DocumentWatcherDeps
  adapter: ExtractionAdapter
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  registerDelivery: RegisterDeliveryFn
  /** `mandateId` somente quando o mandato do par está ativo. */
  mandateIdFor: (clientId: string, obligationId: string) => string | null
  /** Configuração por par, com fallback para `autoProtocolEnabledDefault`. */
  autoProtocolEnabledFor: (clientId: string, obligationId: string) => boolean
  cancelActiveExtractions: () => void
}

/** Monta os três objetos de serviço com as mesmas dependências injetadas. */
export function createFilesContainer(input: FilesContainerInput): FilesContainer {
  const { db, getSettings, broadcast, now } = input
  const resource =
    input.resource ??
    ((relativePath: string) =>
      fileAuditResource(
        input.masterKey ?? Buffer.alloc(32),
        getSettings().filesRoot?.rootId ?? 'unconfigured',
        relativePath,
      ))
  const audit =
    input.audit ??
    ((event: FileAuditEventInput) => appendFileAuditEvent(db, buildFileAuditEvent(event)))
  const registerDelivery = input.registerDelivery ?? createRegisterDelivery(db)
  const mandateIdFor =
    input.mandateResolver ??
    ((clientId: string, obligationId: string) => {
      const mandate = getMandate(db, clientId, obligationId)
      return mandate?.active ? mandate.mandateId : null
    })
  const autoProtocolEnabledFor =
    input.autoProtocolResolver ??
    ((clientId: string, obligationId: string) =>
      isAutoProtocolEnabled(db, clientId, obligationId, getSettings().autoProtocolEnabledDefault))
  const adapter = input.adapter ?? new LazyPdfjsAdapter(getSettings, input.workerOptions ?? {})
  const timestamp = now ?? (() => new Date().toISOString())

  const automation: DocumentAutomationDeps = {
    db,
    adapter,
    getSettings: () => getSettings(),
    resource,
    audit,
    broadcast,
    now: timestamp,
  }
  const protocol: ProtocolDeps = {
    db,
    resource,
    audit,
    registerDelivery,
    now: timestamp,
  }
  const watcher: DocumentWatcherDeps = {
    db,
    getSettings: () => getSettings(),
    resource,
    audit,
    broadcast,
    now: timestamp,
  }
  return {
    automation,
    protocol,
    watcher,
    adapter,
    resource,
    audit,
    registerDelivery,
    mandateIdFor,
    autoProtocolEnabledFor,
    cancelActiveExtractions: () => {
      if ('cancelAll' in adapter && typeof adapter.cancelAll === 'function') adapter.cancelAll()
    },
  }
}
