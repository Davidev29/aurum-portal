import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { auditChain, auditEventMeta, auditEvents } from '../../electron/main/db/schema'
import {
  appendFileAuditEvent,
  buildFileAuditEvent,
  fileAuditResource,
  hmacPath,
  sentinelChainHash,
  stableStringify,
  verifyChain,
  verifyChainChunked,
  type FileAuditEventInput,
} from '../../electron/main/files/audit'
import { generateMasterKey } from '../../electron/main/vault/crypto'

const SENTINELS = ['PFXPASS-SENTINEL-7', 'CPF-SENTINEL-123', 'C:\\Clientes\\segredo\\']

function baseEvent(overrides: Partial<FileAuditEventInput> = {}) {
  return buildFileAuditEvent({
    type: 'file.archived',
    entity: 'file',
    entityId: 'file-1',
    clientId: 'client-1',
    obligationId: 'obligation-1',
    competence: '2026-10',
    resource: 'files:root-1:0123456789abcdef',
    sha256: 'a'.repeat(64),
    correlationId: 'job-1',
    actorId: 'operator-1',
    actorType: 'operator',
    ...overrides,
  })
}

describe('auditoria aditiva — builder por allowlist', () => {
  it('copia somente os campos declarados (sentinels nunca vazam)', () => {
    const dirty = {
      type: 'file.archived',
      entity: 'file',
      entityId: 'file-1',
      resource: 'files:root-1:0123456789abcdef',
      correlationId: 'job-1',
      fileName: SENTINELS[2],
      path: SENTINELS[2],
      cpf: SENTINELS[1],
      password: SENTINELS[0],
      extractedValue: SENTINELS[1],
    } as unknown as FileAuditEventInput
    const built = buildFileAuditEvent(dirty)
    const serialized = stableStringify(built)
    for (const sentinel of SENTINELS) expect(serialized).not.toContain(sentinel)
    expect(Object.keys(built).sort()).toEqual([
      'actorId',
      'actorType',
      'clientId',
      'competence',
      'correlationId',
      'dueDate',
      'durationMs',
      'entity',
      'entityId',
      'errorCode',
      'mandateId',
      'obligationId',
      'outcome',
      'resource',
      'sessionId',
      'sha256',
      'templateId',
      'type',
    ])
  })

  it('valida tipo, competência, vencimento e código de erro', () => {
    expect(() => buildFileAuditEvent({ ...baseEvent(), type: 'tipo.inventado' as never })).toThrow()
    expect(() => buildFileAuditEvent(baseEvent({ competence: '13.2026' }))).toThrow()
    expect(() => buildFileAuditEvent(baseEvent({ dueDate: '2026-13-01' }))).toThrow()
    expect(() =>
      buildFileAuditEvent(baseEvent({ errorCode: 'mensagem livre com stack' as never })),
    ).toThrow()
    expect(
      buildFileAuditEvent(baseEvent({ outcome: 'failure', errorCode: 'INVALID_PDF' })).errorCode,
    ).toBe('INVALID_PDF')
  })

  it('HMAC de caminho normaliza caixa e usa subchave por propósito', () => {
    const key = generateMasterKey()
    const other = generateMasterKey()
    expect(hmacPath(key, 'Cliente\\Arquivo.PDF')).toBe(hmacPath(key, 'cliente\\arquivo.pdf'))
    expect(hmacPath(key, 'Cliente\\Arquivo.PDF')).not.toBe(hmacPath(other, 'Cliente\\Arquivo.PDF'))
    expect(hmacPath(key, 'Cliente\\Arquivo.PDF')).toHaveLength(16)
    expect(fileAuditResource(key, 'root-1', 'Cliente\\Arquivo.PDF')).toBe(
      `files:root-1:${hmacPath(key, 'cliente\\arquivo.pdf')}`,
    )
    expect(() => fileAuditResource(key, '', 'x')).toThrow()
  })

  it('o hash do sentinela é estável e igual ao da migração v12', () => {
    expect(sentinelChainHash()).toBe(
      'ccbd9e4636b8febd5a98375ea380abdd0b5f6e6e6bb5f559706d2a71344ca662',
    )
  })
})

describe('encadeamento (F-17)', () => {
  it('cadeia íntegra passa; HashPrev liga cada evento ao anterior', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      expect(verifyChain(db)).toMatchObject({ ok: true, checked: 1, legacyCount: 0 })
      const first = appendFileAuditEvent(db, baseEvent(), { at: '2026-11-28T13:00:00.000Z' })
      expect(first.chain.seq).toBe(1)
      expect(first.chain.hashPrev).toBe(
        'ccbd9e4636b8febd5a98375ea380abdd0b5f6e6e6bb5f559706d2a71344ca662',
      )
      const second = appendFileAuditEvent(db, baseEvent({ entityId: 'file-2' }), {
        at: '2026-11-28T13:01:00.000Z',
      })
      expect(second.chain.hashPrev).toBe(first.chain.hash)
      expect(verifyChain(db)).toMatchObject({ ok: true, checked: 3, legacyCount: 0 })
    } finally {
      close()
    }
  })

  it('detecta UPDATE em audit_event_meta', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const appended = appendFileAuditEvent(db, baseEvent())
      db.update(auditEventMeta)
        .set({ actorId: 'outro-ator' })
        .where(eq(auditEventMeta.eventId, appended.event.id))
        .run()
      const result = verifyChain(db)
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.kind === 'hash-mismatch')).toBe(true)
    } finally {
      close()
    }
  })

  it('detecta DELETE de evento que TEM linha na cadeia', () => {
    const { db, sqlite, close } = createDatabase(':memory:')
    try {
      const appended = appendFileAuditEvent(db, baseEvent())
      // O trigger RAISE(ABORT) impede DELETE em produção; removido só aqui para
      // simular adulteração direta do banco e provar que a cadeia detecta.
      sqlite.exec('DROP TRIGGER IF EXISTS audit_events_no_delete')
      db.delete(auditEvents).where(eq(auditEvents.id, appended.event.id)).run()
      const result = verifyChain(db)
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.kind === 'missing-event')).toBe(true)
    } finally {
      close()
    }
  })

  it('detecta reordenação (hashPrev trocado)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const first = appendFileAuditEvent(db, baseEvent(), { at: '2026-11-28T13:00:00.000Z' })
      const second = appendFileAuditEvent(db, baseEvent({ entityId: 'file-2' }), {
        at: '2026-11-28T13:01:00.000Z',
      })
      db.update(auditChain)
        .set({ hashPrev: second.chain.hash })
        .where(eq(auditChain.eventId, first.event.id))
        .run()
      const result = verifyChain(db)
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.kind === 'prev-mismatch')).toBe(true)
    } finally {
      close()
    }
  })

  it('detecta duplicata de seq (índice único removido = adulteração)', () => {
    const { db, sqlite, close } = createDatabase(':memory:')
    try {
      const first = appendFileAuditEvent(db, baseEvent())
      const second = appendFileAuditEvent(db, baseEvent({ entityId: 'file-2' }))
      sqlite.exec('DROP INDEX IF EXISTS audit_chain_seq_unique')
      db.update(auditChain)
        .set({ seq: first.chain.seq })
        .where(eq(auditChain.eventId, second.event.id))
        .run()
      const result = verifyChain(db)
      expect(result.ok).toBe(false)
      expect(result.issues.some((issue) => issue.kind === 'duplicate-seq')).toBe(true)
    } finally {
      close()
    }
  })

  it('reporta todo evento sem linha na cadeia como legado, sem issue', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      for (const [id, createdAt] of [
        ['legacy-antigo', '2026-01-01T00:00:00.000Z'],
        ['legacy-recente', '2026-11-28T23:59:59.000Z'],
      ] as const) {
        db.insert(auditEvents)
          .values({
            id,
            type: 'client.created',
            entity: 'client',
            entityId: 'client-1',
            metadata: {},
            createdAt,
          })
          .run()
      }
      const result = verifyChain(db)
      expect(result).toMatchObject({ ok: true, checked: 1, legacyCount: 2 })
      expect(result.issues).toEqual([])
    } finally {
      close()
    }
  })

  it('triggers RAISE(ABORT) de audit_events permanecem intactos', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const appended = appendFileAuditEvent(db, baseEvent())
      expect(() =>
        db
          .update(auditEvents)
          .set({ type: 'adulterado' })
          .where(eq(auditEvents.id, appended.event.id))
          .run(),
      ).toThrow()
      expect(() =>
        db.delete(auditEvents).where(eq(auditEvents.id, appended.event.id)).run(),
      ).toThrow()
    } finally {
      close()
    }
  })

  it('eventos de falha não carregam mensagem livre nem stack', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const appended = appendFileAuditEvent(
        db,
        baseEvent({ outcome: 'failure', errorCode: 'ENCRYPTED_PDF' }),
      )
      const serialized = stableStringify(appended.event.metadata)
      for (const sentinel of SENTINELS) expect(serialized).not.toContain(sentinel)
      expect(appended.event.metadata.errorCode).toBe('ENCRYPTED_PDF')
      expect(verifyChain(db).ok).toBe(true)
    } finally {
      close()
    }
  })

  it('verifyChainChunked equivale à síncrona em lotes pequenos (boot)', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      for (let i = 0; i < 7; i += 1) {
        appendFileAuditEvent(db, baseEvent({ entityId: `file-${i}` }), {
          at: `2026-11-28T13:0${i}:00.000Z`,
        })
      }
      const sync = verifyChain(db)
      // chunkSize=2 força várias páginas + yields entre lotes.
      const chunked = await verifyChainChunked(db, { chunkSize: 2 })
      expect(chunked).toEqual(sync)
      expect(chunked).toMatchObject({ ok: true, checked: 8, legacyCount: 0 })
    } finally {
      close()
    }
  })
})
