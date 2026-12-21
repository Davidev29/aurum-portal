import { randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import type {
  ClientRevenueMonth,
  ClientRevenueSummary,
  RevenueSource,
} from '../../../../shared/revenue-collection'
import { summarizeRevenueMonths } from '../../../../shared/revenue-collection'
import type { RevenueMonth } from '../../../../shared/revenue-declaration'
import { clientRevenueHistory, clientRevenueImports, type ClientRevenueHistoryRow } from '../schema'
import type { AppDatabase } from '../database'

export interface ApplyRevenueDeclarationInput {
  clientId: string
  obligationId?: string | null
  source: RevenueSource
  /** Rótulo livre que o operador vê (ex.: "PGDAS-D"); ausente usa o bucket. */
  sourceLabel?: string | null
  months: RevenueMonth[]
  documentFileId?: string | null
  /** Identidade do documento: impede aplicar os mesmos meses duas vezes. */
  documentSha256: string
  retificadora?: boolean
  declaredAt?: string | null
  now?: string
}

export interface RevenueDelta {
  competence: string
  previousCentavos: number | null
  valueCentavos: number
  deltaCentavos: number
}

export interface ApplyRevenueDeclarationResult {
  applied: boolean
  reason?: 'ja-processado' | 'sem-meses'
  /** Meses cujo valor efetivamente mudou (diferença ≠ 0). */
  changed: number
  deltas: RevenueDelta[]
  summary: ClientRevenueSummary
}

function toPublic(row: ClientRevenueHistoryRow): ClientRevenueMonth {
  return {
    competence: row.competence,
    source: row.source,
    sourceLabel: row.sourceLabel,
    valueCentavos: row.valueCentavos,
    previousValueCentavos: row.previousValueCentavos,
    deltaCentavos: row.deltaCentavos,
    retificadora: row.retificadora,
    documentFileId: row.documentFileId,
    updatedAt: row.updatedAt,
  }
}

/** Uma linha por competência: o último mês declarado vence dentro do documento. */
function dedupeByCompetence(months: RevenueMonth[]): RevenueMonth[] {
  const map = new Map<string, RevenueMonth>()
  for (const month of months) map.set(month.competence, month)
  return [...map.values()].sort((a, b) => a.competence.localeCompare(b.competence))
}

export function listClientRevenue(db: AppDatabase, clientId: string): ClientRevenueMonth[] {
  return db
    .select()
    .from(clientRevenueHistory)
    .where(eq(clientRevenueHistory.clientId, clientId))
    .orderBy(asc(clientRevenueHistory.competence))
    .all()
    .map(toPublic)
}

export function clientRevenueSummary(db: AppDatabase, clientId: string): ClientRevenueSummary {
  return summarizeRevenueMonths(clientId, listClientRevenue(db, clientId))
}

/**
 * Aplica uma declaração (original ou retificadora).
 *
 * - Retificação: o valor declarado é a verdade daquela competência; a linha
 *   guarda `previous_value_centavos` e `delta_centavos` (novo − anterior), de
 *   modo que a diferença é auditável e nunca aplicada duas vezes.
 * - Idempotência: o par (sha256 do documento, fonte) é único em
 *   `client_revenue_imports`; reprocessar o mesmo arquivo não altera valores.
 * - Um documento pode trazer 1 ou N meses; cada mês é tratado isoladamente.
 */
export function applyRevenueDeclaration(
  db: AppDatabase,
  input: ApplyRevenueDeclarationInput,
): ApplyRevenueDeclarationResult {
  const months = dedupeByCompetence(input.months)
  if (months.length === 0) {
    return {
      applied: false,
      reason: 'sem-meses',
      changed: 0,
      deltas: [],
      summary: clientRevenueSummary(db, input.clientId),
    }
  }
  return db.transaction((tx) => {
    const already = tx
      .select({ id: clientRevenueImports.id })
      .from(clientRevenueImports)
      .where(
        and(
          eq(clientRevenueImports.documentSha256, input.documentSha256),
          eq(clientRevenueImports.source, input.source),
        ),
      )
      .get()
    const rowsNow = () =>
      tx
        .select()
        .from(clientRevenueHistory)
        .where(eq(clientRevenueHistory.clientId, input.clientId))
        .all()
        .map(toPublic)
    if (already) {
      return {
        applied: false,
        reason: 'ja-processado' as const,
        changed: 0,
        deltas: [],
        summary: summarizeRevenueMonths(input.clientId, rowsNow()),
      }
    }

    const now = input.now ?? new Date().toISOString()
    const deltas: RevenueDelta[] = []
    for (const month of months) {
      const existing = tx
        .select()
        .from(clientRevenueHistory)
        .where(
          and(
            eq(clientRevenueHistory.clientId, input.clientId),
            eq(clientRevenueHistory.competence, month.competence),
            eq(clientRevenueHistory.source, input.source),
          ),
        )
        .get()
      const previous = existing?.valueCentavos ?? null
      const delta = month.valueCentavos - (previous ?? 0)
      if (existing) {
        tx.update(clientRevenueHistory)
          .set({
            valueCentavos: month.valueCentavos,
            previousValueCentavos: previous,
            deltaCentavos: delta,
            documentFileId: input.documentFileId ?? existing.documentFileId,
            documentSha256: input.documentSha256,
            sourceLabel: input.sourceLabel ?? existing.sourceLabel,
            retificadora: input.retificadora ?? false,
            declaredAt: input.declaredAt ?? existing.declaredAt,
            updatedAt: now,
          })
          .where(eq(clientRevenueHistory.id, existing.id))
          .run()
      } else {
        tx.insert(clientRevenueHistory)
          .values({
            id: randomUUID(),
            clientId: input.clientId,
            obligationId: input.obligationId ?? null,
            competence: month.competence,
            source: input.source,
            sourceLabel: input.sourceLabel ?? null,
            valueCentavos: month.valueCentavos,
            previousValueCentavos: null,
            deltaCentavos: delta,
            documentFileId: input.documentFileId ?? null,
            documentSha256: input.documentSha256,
            retificadora: input.retificadora ?? false,
            declaredAt: input.declaredAt ?? null,
            createdAt: now,
            updatedAt: now,
          })
          .run()
      }
      deltas.push({
        competence: month.competence,
        previousCentavos: previous,
        valueCentavos: month.valueCentavos,
        deltaCentavos: delta,
      })
    }
    tx.insert(clientRevenueImports)
      .values({
        id: randomUUID(),
        documentFileId: input.documentFileId ?? null,
        documentSha256: input.documentSha256,
        source: input.source,
        sourceLabel: input.sourceLabel ?? null,
        monthsJson: months,
        createdAt: now,
      })
      .run()
    return {
      applied: true,
      changed: deltas.filter((delta) => delta.deltaCentavos !== 0).length,
      deltas,
      summary: summarizeRevenueMonths(input.clientId, rowsNow()),
    }
  })
}
