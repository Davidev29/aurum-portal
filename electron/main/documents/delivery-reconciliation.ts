/**
 * Reconciliação automática da baixa (ADR 0022).
 *
 * Para cada arquivo já protocolado (registered/complemented), confere a cadeia
 * ponta a ponta:
 *
 *   document_files (protocolStatus) → obligation_deliveries (dueDate)
 *     → document_files.delivery_id → protocol_records (dueDate/deliveryId)
 *
 * Quando encontra inconsistência SEGURA de corrigir, autorremedia de forma
 * aditiva (cria a baixa que falta, preenche o vínculo, faz o backfill do
 * registro) e audita cada correção. Quando não é seguro (vínculo inativo,
 * vencimento fora do período, competência sem ocorrência), não toca em nada:
 * devolve o motivo para o operador resolver na conferência.
 *
 * Nunca apaga nada, nunca altera o vínculo cliente↔obrigação e nunca mexe em
 * arquivo no disco. Idempotente: uma segunda execução não encontra o que já
 * foi corrigido.
 */

import { and, eq } from 'drizzle-orm'
import type { DeliveryReconcileIssue, DeliveryReconcileReport } from '../../../shared/types'
import { resolveDeliveryDueDate } from '../../../shared/obligation-delivery'
import type { AppDatabase } from '../db/database'
import { clientObligations, obligationDeliveries } from '../db/schema'
import { getObligationRow, listHolidays, setDelivery } from '../db/repositories/obligations'
import { listProtocoledFiles, updateDocumentFile } from '../db/repositories/document-files'
import { getProtocolByFile, recordProtocol } from '../db/repositories/protocol-records'
import type { FileAuditEventInput } from '../files/audit'

const MAX_REPORTED_ISSUES = 500

export interface DeliveryReconcileDeps {
  db: AppDatabase
  /** HMAC do caminho relativo (mesma função do módulo de arquivos). */
  resource: (relativePath: string) => string
  audit: (event: FileAuditEventInput) => void
  now?: () => string
}

export interface DeliveryReconcileOptions {
  dryRun?: boolean
  clientId?: string
  obligationId?: string
  limit?: number
}

interface IssueBase {
  fileId: string
  clientId: string
  obligationId: string | null
  competence: string | null
}

export function reconcileDeliveries(
  deps: DeliveryReconcileDeps,
  options: DeliveryReconcileOptions = {},
): DeliveryReconcileReport {
  const now = deps.now ?? (() => new Date().toISOString())
  const startedAt = now()
  const dryRun = options.dryRun ?? false
  const files = listProtocoledFiles(deps.db, {
    clientId: options.clientId,
    obligationId: options.obligationId,
    limit: options.limit,
  })
  const holidays = listHolidays(deps.db).map((holiday) => holiday.date)

  const issues: DeliveryReconcileIssue[] = []
  let fixed = 0
  let needsAttention = 0
  let checked = 0

  const push = (
    base: IssueBase,
    reason: DeliveryReconcileIssue['reason'],
    issueFixed: boolean,
    detail: string,
    dueDate: string | null = null,
  ): void => {
    if (!issueFixed) needsAttention += 1
    if (issues.length >= MAX_REPORTED_ISSUES) return
    issues.push({ ...base, dueDate, reason, fixed: issueFixed, detail })
  }

  const audit = (
    file: (typeof files)[number],
    dueDate: string | null,
    outcome: 'success' | 'failure',
  ): void => {
    try {
      deps.audit({
        type: 'delivery.reconciled',
        entity: 'file',
        entityId: file.id,
        clientId: file.clientId,
        obligationId: file.obligationId,
        competence: file.competence,
        dueDate,
        resource: deps.resource(file.relativePath),
        sha256: file.sha256,
        outcome,
        correlationId: file.id,
        actorType: 'system',
      })
    } catch {
      // Auditoria é melhor-esforço: a reconciliação de dados já foi concluída.
    }
  }

  const deliveryFor = (clientId: string, obligationId: string, dueDate: string) =>
    deps.db
      .select()
      .from(obligationDeliveries)
      .where(
        and(
          eq(obligationDeliveries.clientId, clientId),
          eq(obligationDeliveries.obligationId, obligationId),
          eq(obligationDeliveries.dueDate, dueDate),
        ),
      )
      .get()

  for (const file of files) {
    checked += 1
    if (!file.obligationId || !file.competence) continue
    const obligationId = file.obligationId
    const competence = file.competence
    const base: IssueBase = {
      fileId: file.id,
      clientId: file.clientId,
      obligationId,
      competence,
    }
    const obligation = getObligationRow(deps.db, obligationId)
    if (!obligation) {
      push(base, 'obligation-missing', false, 'Obrigação do arquivo não existe mais.')
      continue
    }
    const resolution = resolveDeliveryDueDate(
      {
        recurrence: obligation.recurrence,
        dueRule: obligation.dueRule,
        diaFixo: obligation.diaFixo,
        diaUtil: obligation.diaUtil,
        mesReferencia: obligation.mesReferencia,
        antecedenciaNotificacaoDias: obligation.antecedenciaNotificacaoDias,
      },
      competence,
      holidays,
    )
    if (!resolution.ok) {
      const next = resolution.nextOccurrence
        ? ` Próxima ocorrência: ${resolution.nextOccurrence}.`
        : ''
      push(
        base,
        'competence-unresolved',
        false,
        `Competência ${competence} não resolvida (${resolution.reason})${resolution.deliveryMonth ? `; mês de entrega ${resolution.deliveryMonth}` : ''}.${next}`,
      )
      continue
    }
    const dueDate = resolution.dueDate
    const link = deps.db
      .select()
      .from(clientObligations)
      .where(
        and(
          eq(clientObligations.clientId, file.clientId),
          eq(clientObligations.obligationId, obligationId),
        ),
      )
      .get()
    if (!link || !link.active) {
      push(
        base,
        'link-missing',
        false,
        'Vínculo inexistente ou inativo para o par cliente/obrigação.',
        dueDate,
      )
      continue
    }
    if (dueDate < link.dataInicio || (link.dataFim && dueDate > link.dataFim)) {
      push(
        base,
        'due-before-link',
        false,
        `Vencimento ${dueDate} fora do período do vínculo (${link.dataInicio}–${link.dataFim ?? 'sem fim'}).`,
        dueDate,
      )
      continue
    }

    const delivery = deliveryFor(file.clientId, obligationId, dueDate)
    const record = getProtocolByFile(deps.db, file.id)
    const previousDelivery = file.deliveryId
      ? deps.db
          .select()
          .from(obligationDeliveries)
          .where(eq(obligationDeliveries.id, file.deliveryId))
          .get()
      : undefined

    const pending: Array<{ reason: DeliveryReconcileIssue['reason']; detail: string }> = []
    if (
      previousDelivery &&
      (previousDelivery.dueDate !== dueDate ||
        previousDelivery.clientId !== file.clientId ||
        previousDelivery.obligationId !== obligationId)
    ) {
      pending.push({
        reason: 'legacy-delivery-month',
        detail: `Arquivo aponta para baixa de ${previousDelivery.dueDate} (esperado ${dueDate}); baixa antiga preservada.`,
      })
    }
    if (!delivery) {
      pending.push({
        reason: 'missing-delivery',
        detail: `Sem baixa registrada para o vencimento ${dueDate}.`,
      })
    } else if (file.deliveryId !== delivery.id) {
      pending.push({
        reason: 'delivery-link-mismatch',
        detail: `delivery_id do arquivo (${file.deliveryId ?? 'nulo'}) ≠ baixa ${delivery.id}.`,
      })
    }
    if (!record) {
      pending.push({
        reason: 'missing-protocol-record',
        detail: 'Sem linha em protocol_records para o arquivo protocolado.',
      })
    } else if (
      record.dueDate !== dueDate ||
      record.deliveryId !== (delivery?.id ?? file.deliveryId)
    ) {
      pending.push({
        reason: 'protocol-record-incomplete',
        detail: `Registro de protocolo incompleto (vencimento ${record.dueDate ?? '—'}, baixa ${record.deliveryId ?? '—'}).`,
      })
    }
    if (pending.length === 0) continue

    if (dryRun) {
      for (const item of pending) push(base, item.reason, false, item.detail, dueDate)
      continue
    }

    try {
      deps.db.transaction(() => {
        let target = delivery
        if (!target) {
          setDelivery(deps.db, {
            clientId: file.clientId,
            obligationId,
            dueDate,
            delivered: true,
          })
          target = deliveryFor(file.clientId, obligationId, dueDate)
        }
        if (!target) throw new Error('baixa não encontrada após gravação')
        if (file.deliveryId !== target.id) {
          updateDocumentFile(deps.db, file.id, { deliveryId: target.id })
        }
        recordProtocol(deps.db, {
          fileId: file.id,
          clientId: file.clientId,
          obligationId,
          competence,
          dueDate,
          deliveryId: target.id,
          relativePath: file.relativePath,
          storedName: file.storedName,
          sha256: file.sha256,
          origin: 'worker',
          // Não sobrescreve `canonicalized` de registros já movidos para DEPARTAMENTOS.
        })
      })
      // `legacy-delivery-month` é informativo (a baixa antiga é preservada de
      // propósito), não uma correção concluída.
      for (const item of pending) {
        const informational = item.reason === 'legacy-delivery-month'
        if (!informational) fixed += 1
        push(base, item.reason, !informational, item.detail, dueDate)
        audit(file, dueDate, 'success')
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'falha desconhecida'
      for (const item of pending) {
        push(base, item.reason, false, `${item.detail} Correção falhou: ${detail}.`, dueDate)
        audit(file, dueDate, 'failure')
      }
    }
  }

  return {
    startedAt,
    finishedAt: now(),
    checked,
    fixed,
    needsAttention,
    dryRun,
    issues,
  }
}
