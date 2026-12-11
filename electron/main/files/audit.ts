import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { asc, desc, gt, inArray, sql } from 'drizzle-orm'
import {
  AUDIT_TYPES,
  FILE_ERROR_CODES,
  type AuditType,
  type FileErrorCode,
} from '../../../shared/constants'
import type {
  AuditChainAppendResult,
  AuditChainEntry,
  AuditChainIssue,
  AuditChainVerification,
  AuditEvent,
  AuditEventMeta,
  FileAuditEvent,
} from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import {
  auditChain,
  auditEventMeta,
  auditEvents,
  type NewAuditChainRow,
  type NewAuditEventMetaRow,
  type NewAuditEventRow,
} from '../db/schema'
import { fileAppError } from '../errors'
import { redactRecord } from '../security/redaction'
import { deriveKey, constantTimeEqualHex } from '../vault/crypto'

/** Sentinela inserido pela migração v12 — seq 0 da cadeia. */
export const AUDIT_CHAIN_SENTINEL_ID = 'audit-chain-bootstrap-v12'
export const AUDIT_CHAIN_SENTINEL_CREATED_AT = '2026-11-28T00:00:00.000Z'

const FILE_AUDIT_ENTITIES = ['file', 'template', 'settings'] as const
const ACTOR_TYPES = ['operator', 'system'] as const
const OUTCOMES = ['success', 'failure', 'denied'] as const

/** Campos aceitos pelo builder — allowlist explícita (nada de path/CNPJ/valor). */
export interface FileAuditEventInput {
  type: AuditType
  entity: (typeof FILE_AUDIT_ENTITIES)[number]
  entityId: string
  clientId?: string | null
  obligationId?: string | null
  templateId?: string | null
  competence?: string | null
  /** Ocorrência baixada (YYYY-MM-DD) — congela o dueDate no momento da baixa. */
  dueDate?: string | null
  resource: string
  sha256?: string | null
  outcome?: (typeof OUTCOMES)[number]
  errorCode?: FileErrorCode | null
  correlationId?: string
  actorId?: string | null
  actorType?: (typeof ACTOR_TYPES)[number]
  mandateId?: string | null
  sessionId?: string | null
  durationMs?: number | null
}

/** JSON estável: chaves ordenadas recursivamente (hash reproduzível). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

interface CanonicalChainPayload {
  eventId: string
  type: string
  entity: string
  entityId: string | null
  createdAt: string
  metadata: Record<string, unknown>
  meta: Omit<AuditEventMeta, 'eventId'>
  hashPrev: string | null
}

/** sha256 sobre JSON canônico de (evento + meta + hashPrev). */
export function computeAuditHash(payload: CanonicalChainPayload): string {
  return createHash('sha256').update(stableStringify(payload), 'utf8').digest('hex')
}

/**
 * HMAC curto do caminho com subchave HKDF por propósito. Windows é
 * case-insensitive: normaliza caixa ANTES do hash para não gerar resources
 * distintos para o mesmo arquivo.
 */
export function hmacPath(masterKey: Buffer, pathValue: string): string {
  const key = deriveKey(masterKey, 'files:path')
  return createHmac('sha256', key)
    .update(pathValue.toUpperCase(), 'utf8')
    .digest('hex')
    .slice(0, 16)
}

/** `files:<rootId>:<hmac_path16>` — nunca basename, path ou CPF em claro. */
export function fileAuditResource(masterKey: Buffer, rootId: string, relativePath: string): string {
  if (!rootId || !relativePath) {
    throw fileAppError('VALIDATION', 'rootId e caminho são obrigatórios para a auditoria')
  }
  return `files:${rootId}:${hmacPath(masterKey, relativePath)}`
}

function assertAllowed<T extends string>(
  value: T | null | undefined,
  allowed: readonly T[],
  field: string,
): T | null | undefined {
  if (value === undefined || value === null) return value
  if (!allowed.includes(value)) {
    throw fileAppError('VALIDATION', `Valor inválido em ${field}`)
  }
  return value
}

/**
 * Constrói o evento por allowlist: somente os campos declarados abaixo são
 * copiados. Um objeto com `fileName`, `path`, `cpf`, `valor` etc. é
 * silenciosamente ignorado — nunca vaza para `audit_events`.
 */
export function buildFileAuditEvent(input: FileAuditEventInput): FileAuditEvent {
  if (!AUDIT_TYPES.includes(input.type as (typeof AUDIT_TYPES)[number])) {
    throw fileAppError('VALIDATION', 'Tipo de auditoria desconhecido')
  }
  if (!input.entityId || input.entityId.length > 120) {
    throw fileAppError('VALIDATION', 'entityId inválido')
  }
  if (!input.resource || input.resource.length > 300) {
    throw fileAppError('VALIDATION', 'resource inválido')
  }
  if (!input.correlationId || input.correlationId.length > 120) {
    throw fileAppError('VALIDATION', 'correlationId inválido')
  }
  if (input.competence && !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.competence)) {
    throw fileAppError('VALIDATION', 'Competência inválida na auditoria')
  }
  if (input.dueDate && !/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(input.dueDate)) {
    throw fileAppError('VALIDATION', 'Vencimento inválido na auditoria')
  }
  assertAllowed(input.entity, FILE_AUDIT_ENTITIES, 'entity')
  assertAllowed(input.actorType, ACTOR_TYPES, 'actorType')
  assertAllowed(input.outcome, OUTCOMES, 'outcome')
  assertAllowed(input.errorCode, FILE_ERROR_CODES, 'errorCode')

  return {
    type: input.type,
    entity: input.entity,
    entityId: input.entityId,
    clientId: input.clientId ?? null,
    obligationId: input.obligationId ?? null,
    templateId: input.templateId ?? null,
    competence: input.competence ?? null,
    dueDate: input.dueDate ?? null,
    resource: input.resource,
    sha256: input.sha256 ?? null,
    outcome: input.outcome ?? 'success',
    errorCode: input.errorCode ?? null,
    correlationId: input.correlationId,
    actorId: input.actorId ?? null,
    actorType: input.actorType ?? 'system',
    mandateId: input.mandateId ?? null,
    sessionId: input.sessionId ?? null,
    durationMs: input.durationMs ?? null,
  }
}

/** Metadata mínima permitida em `audit_events.metadata_json` (2ª camada: redact). */
function eventMetadata(event: FileAuditEvent): Record<string, unknown> {
  return redactRecord({
    clientId: event.clientId,
    obligationId: event.obligationId,
    templateId: event.templateId,
    competence: event.competence,
    dueDate: event.dueDate,
    resource: event.resource,
    sha256: event.sha256,
    outcome: event.outcome,
    errorCode: event.errorCode,
    correlationId: event.correlationId,
    actorType: event.actorType,
  })
}

function chainMetaOf(row: AuditEventMeta): Omit<AuditEventMeta, 'eventId'> {
  return {
    actorId: row.actorId,
    actorType: row.actorType,
    mandateId: row.mandateId,
    outcome: row.outcome,
    correlationId: row.correlationId,
    sessionId: row.sessionId,
    resource: row.resource,
    errorCode: row.errorCode,
    durationMs: row.durationMs,
  }
}

function canonicalFromRow(
  event: Pick<AuditEvent, 'id' | 'type' | 'entity' | 'entityId' | 'metadata' | 'createdAt'>,
  meta: Omit<AuditEventMeta, 'eventId'>,
  hashPrev: string | null,
): string {
  return computeAuditHash({
    eventId: event.id,
    type: event.type,
    entity: event.entity,
    entityId: event.entityId,
    createdAt: event.createdAt,
    metadata: event.metadata,
    meta,
    hashPrev,
  })
}

export interface AppendFileAuditOptions {
  /** Timestamp ISO do evento (padrão: agora). */
  at?: string
  /** ID explícito (padrão: UUID v4). */
  id?: string
  /** Offset NTP em ms, quando conhecido. */
  ntpOffsetMs?: number | null
}

/**
 * Grava `audit_events + audit_event_meta + audit_chain` em UMA transação.
 * Cadeia fail-closed: nunca sobrescreve um hash existente.
 */
export function appendFileAuditEvent(
  db: AppDatabase,
  event: FileAuditEvent,
  options: AppendFileAuditOptions = {},
): AuditChainAppendResult {
  const createdAt = options.at ?? new Date().toISOString()
  const id = options.id ?? randomUUID()
  return db.transaction((tx) => {
    const last = tx.select().from(auditChain).orderBy(desc(auditChain.seq)).limit(1).get()
    const seq = (last?.seq ?? -1) + 1
    const hashPrev = last?.hash ?? null
    const metadata = eventMetadata(event)
    const hash = canonicalFromRow(
      { id, type: event.type, entity: event.entity, entityId: event.entityId, metadata, createdAt },
      {
        actorId: event.actorId,
        actorType: event.actorType,
        mandateId: event.mandateId,
        outcome: event.outcome,
        correlationId: event.correlationId,
        sessionId: event.sessionId,
        resource: event.resource,
        errorCode: event.errorCode,
        durationMs: event.durationMs,
      },
      hashPrev,
    )

    const eventRow: NewAuditEventRow = {
      id,
      type: event.type,
      entity: event.entity,
      entityId: event.entityId,
      metadata,
      createdAt,
    }
    const metaRow: NewAuditEventMetaRow = {
      eventId: id,
      actorId: event.actorId,
      actorType: event.actorType,
      mandateId: event.mandateId,
      outcome: event.outcome,
      correlationId: event.correlationId,
      sessionId: event.sessionId,
      resource: event.resource,
      errorCode: event.errorCode,
      durationMs: event.durationMs,
    }
    const chainRow: NewAuditChainRow = {
      eventId: id,
      seq,
      hashPrev,
      hash,
      ntpOffsetMs: options.ntpOffsetMs ?? null,
    }

    tx.insert(auditEvents).values(eventRow).run()
    tx.insert(auditEventMeta).values(metaRow).run()
    tx.insert(auditChain).values(chainRow).run()

    return {
      event: {
        id,
        type: event.type,
        entity: event.entity,
        entityId: event.entityId,
        metadata,
        createdAt,
        actorId: event.actorId,
        actorType: event.actorType,
        mandateId: event.mandateId,
        outcome: event.outcome,
        correlationId: event.correlationId,
        resource: event.resource,
        errorCode: event.errorCode,
        durationMs: event.durationMs,
      },
      meta: {
        eventId: id,
        actorId: event.actorId,
        actorType: event.actorType,
        mandateId: event.mandateId,
        outcome: event.outcome,
        correlationId: event.correlationId,
        sessionId: event.sessionId,
        resource: event.resource,
        errorCode: event.errorCode,
        durationMs: event.durationMs,
      },
      chain: {
        eventId: id,
        seq,
        hashPrev,
        hash,
        ntpOffsetMs: options.ntpOffsetMs ?? null,
      },
    }
  })
}

/**
 * Verifica a trilha: UPDATE (hash), DELETE de evento com linha na cadeia
 * (missing-event) ou de linha intermediária (gap), reordenação (hashPrev),
 * duplicata (seq/eventId) e quebra de hash_prev/hash.
 *
 * Eventos SEM linha na cadeia são legado do `appendAuditEvent` original
 * (fora do módulo): contabilizados em `legacyCount`, sem issue de corrupção —
 * não geram `audit.chain_invalid` em boots seguintes.
 */
export function verifyChain(db: AppDatabase): AuditChainVerification {
  const events = db.select().from(auditEvents).all()
  const metas = db.select().from(auditEventMeta).all()
  const chains = db.select().from(auditChain).orderBy(asc(auditChain.seq)).all()
  const eventById = new Map(events.map((event) => [event.id, event]))
  const metaById = new Map(metas.map((meta) => [meta.eventId, meta]))
  const issues: AuditChainIssue[] = []
  const seenSeq = new Set<number>()
  const seenEvent = new Set<string>()

  for (let index = 0; index < chains.length; index += 1) {
    const row = chains[index]!
    if (seenSeq.has(row.seq)) {
      issues.push({ kind: 'duplicate-seq', seq: row.seq, eventId: row.eventId })
    }
    if (seenEvent.has(row.eventId)) {
      issues.push({ kind: 'duplicate-event', seq: row.seq, eventId: row.eventId })
    }
    seenSeq.add(row.seq)
    seenEvent.add(row.eventId)

    if (index === 0 && row.seq !== 0) {
      issues.push({ kind: 'unexpected-first-seq', seq: row.seq, eventId: row.eventId })
    } else if (index > 0 && row.seq !== chains[index - 1]!.seq + 1) {
      issues.push({ kind: 'gap', seq: row.seq, eventId: row.eventId })
    }

    const expectedPrev = index === 0 ? null : (chains[index - 1]!.hash ?? null)
    if (row.hashPrev !== expectedPrev) {
      issues.push({ kind: 'prev-mismatch', seq: row.seq, eventId: row.eventId })
    }

    if (row.eventId === AUDIT_CHAIN_SENTINEL_ID) {
      // Genesis: não existe evento em `audit_events` (flag desligada não
      // altera contagens). Validação por constante canônica.
      if (!constantTimeEqualHex(row.hash, sentinelChainHash())) {
        issues.push({ kind: 'hash-mismatch', seq: row.seq, eventId: row.eventId })
      }
      continue
    }

    const event = eventById.get(row.eventId)
    if (!event) {
      issues.push({ kind: 'missing-event', seq: row.seq, eventId: row.eventId })
      continue
    }
    const meta = metaById.get(row.eventId)
    if (!meta) {
      issues.push({ kind: 'missing-meta', seq: row.seq, eventId: row.eventId })
      continue
    }

    const expectedHash = canonicalFromRow(event, chainMetaOf(meta), row.hashPrev)
    if (!constantTimeEqualHex(row.hash, expectedHash)) {
      issues.push({ kind: 'hash-mismatch', seq: row.seq, eventId: row.eventId })
    }
  }

  // Ausência de linha na cadeia NÃO é corrupção: eventos gravados pelo
  // appendAuditEvent antigo simplesmente não participavam da cadeia.
  const legacyCount = events.filter((event) => !seenEvent.has(event.id)).length

  return { ok: issues.length === 0, checked: chains.length, legacyCount, issues }
}

/**
 * Variante cooperativa de `verifyChain` para o boot: mesma verificação,
 * mas paginada por `seq` e cedendo o event loop entre lotes. A versão
 * síncrona carrega a trilha inteira e recalcula todos os hashes de uma
 * vez — no boot isso bloqueava o processo principal (e, com ele, a
 * primeira pintura e todo IPC) pelo tempo proporcional ao tamanho da
 * trilha. Uso pretendido: boot do app, depois que a janela já abriu.
 * `verifyChain` síncrona permanece para testes e chamadores pontuais.
 */
export async function verifyChainChunked(
  db: AppDatabase,
  options?: { chunkSize?: number; isStopped?: () => boolean },
): Promise<AuditChainVerification> {
  const chunkSize = Math.min(Math.max(Math.round(options?.chunkSize ?? 250) || 250, 1), 2000)
  const isStopped = options?.isStopped ?? (() => false)
  const issues: AuditChainIssue[] = []
  const seenSeq = new Set<number>()
  const seenEvent = new Set<string>()
  const foundEventIds = new Set<string>()
  let checked = 0
  let prevSeq: number | null = null
  let prevHash: string | null = null

  const totalEventsRow = db
    .select({ n: sql<number>`count(*)` })
    .from(auditEvents)
    .get()
  const totalEvents = Number(totalEventsRow?.n ?? 0)

  // Paginação por chave (keyset `seq > últimoSeq`) em vez de `OFFSET`: o
  // custo por lote fica constante conforme a trilha cresce (o OFFSET varria
  // e descartava as linhas anteriores a cada lote). Mesmo chunkSize, mesmos
  // contadores/checks — apenas a forma de avançar muda.
  let lastSeq = -1
  for (;;) {
    if (isStopped()) break
    const chains = db
      .select()
      .from(auditChain)
      .where(gt(auditChain.seq, lastSeq))
      .orderBy(asc(auditChain.seq))
      .limit(chunkSize)
      .all()
    if (chains.length === 0) break
    lastSeq = chains[chains.length - 1]?.seq ?? lastSeq

    const ids = chains
      .map((row) => row.eventId)
      .filter((eventId) => eventId !== AUDIT_CHAIN_SENTINEL_ID)
    const events =
      ids.length > 0 ? db.select().from(auditEvents).where(inArray(auditEvents.id, ids)).all() : []
    const metas =
      ids.length > 0
        ? db.select().from(auditEventMeta).where(inArray(auditEventMeta.eventId, ids)).all()
        : []
    const eventById = new Map(events.map((event) => [event.id, event]))
    const metaById = new Map(metas.map((meta) => [meta.eventId, meta]))

    for (const row of chains) {
      const index = checked
      checked += 1
      if (seenSeq.has(row.seq)) {
        issues.push({ kind: 'duplicate-seq', seq: row.seq, eventId: row.eventId })
      }
      if (seenEvent.has(row.eventId)) {
        issues.push({ kind: 'duplicate-event', seq: row.seq, eventId: row.eventId })
      }
      seenSeq.add(row.seq)
      seenEvent.add(row.eventId)

      if (index === 0 && row.seq !== 0) {
        issues.push({ kind: 'unexpected-first-seq', seq: row.seq, eventId: row.eventId })
      } else if (index > 0 && prevSeq !== null && row.seq !== prevSeq + 1) {
        issues.push({ kind: 'gap', seq: row.seq, eventId: row.eventId })
      }

      const expectedPrev = index === 0 ? null : prevHash
      if (row.hashPrev !== expectedPrev) {
        issues.push({ kind: 'prev-mismatch', seq: row.seq, eventId: row.eventId })
      }

      prevSeq = row.seq
      prevHash = row.hash ?? null

      if (row.eventId === AUDIT_CHAIN_SENTINEL_ID) {
        if (!constantTimeEqualHex(row.hash, sentinelChainHash())) {
          issues.push({ kind: 'hash-mismatch', seq: row.seq, eventId: row.eventId })
        }
        continue
      }

      const event = eventById.get(row.eventId)
      if (!event) {
        issues.push({ kind: 'missing-event', seq: row.seq, eventId: row.eventId })
        continue
      }
      foundEventIds.add(event.id)
      const meta = metaById.get(row.eventId)
      if (!meta) {
        issues.push({ kind: 'missing-meta', seq: row.seq, eventId: row.eventId })
        continue
      }

      const expectedHash = canonicalFromRow(event, chainMetaOf(meta), row.hashPrev)
      if (!constantTimeEqualHex(row.hash, expectedHash)) {
        issues.push({ kind: 'hash-mismatch', seq: row.seq, eventId: row.eventId })
      }
    }

    if (chains.length < chunkSize) break
    // Cede o loop: o IPC da interface continua respondendo entre lotes.
    await new Promise<void>((resolve) => setImmediate(resolve))
  }

  return { ok: issues.length === 0, checked, legacyCount: totalEvents - foundEventIds.size, issues }
}

/** Hash canônico do sentinela da migração v12 (seq 0, hashPrev null). */
export function sentinelChainHash(): string {
  return computeAuditHash({
    eventId: AUDIT_CHAIN_SENTINEL_ID,
    type: 'audit.chain_bootstrapped',
    entity: 'system',
    entityId: 'v12',
    createdAt: AUDIT_CHAIN_SENTINEL_CREATED_AT,
    metadata: {},
    meta: {
      actorId: null,
      actorType: 'system',
      mandateId: null,
      outcome: 'success',
      correlationId: AUDIT_CHAIN_SENTINEL_ID,
      sessionId: null,
      resource: null,
      errorCode: null,
      durationMs: null,
    },
    hashPrev: null,
  })
}

/** Verificação de igualdade com tempo constante (hash hex). */
export function hashEquals(actual: string, expected: string): boolean {
  return timingSafeEqual(Buffer.from(actual, 'utf8'), Buffer.from(expected, 'utf8'))
}

/** Tipos auxiliares reexportados para A2/A3/A4. */
export type { AuditChainEntry }
