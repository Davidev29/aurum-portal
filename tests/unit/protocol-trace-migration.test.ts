import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { isProtocolTraceCode } from '../../shared/protocol-trace'

describe('migration v59 - código de rastreio do protocolo', () => {
  it('retro-preenche protocolos existentes e inicializa a sequência global', () => {
    const sqlite = new BetterSqlite3(':memory:')
    sqlite.pragma('foreign_keys = OFF')
    try {
      for (const migration of [...MIGRATIONS]
        .sort((a, b) => a.version - b.version)
        .filter((item) => item.version < 59)) {
        sqlite.exec(migration.sql)
      }
      const insert = sqlite.prepare(`
        INSERT INTO protocol_records
          (id, file_id, client_id, relative_path, stored_name, origin, canonicalized, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'conference', 0, ?, ?)
      `)
      insert.run(
        'p1',
        'f1',
        'c1',
        'a\\1.pdf',
        '1.pdf',
        '2026-12-01T10:00:00.000Z',
        '2026-12-01T10:00:00.000Z',
      )
      insert.run(
        'p2',
        'f2',
        'c1',
        'a\\2.pdf',
        '2.pdf',
        '2026-12-02T10:00:00.000Z',
        '2026-12-02T10:00:00.000Z',
      )

      sqlite.exec(MIGRATIONS.find((item) => item.version === 59)!.sql)

      const rows = sqlite
        .prepare('SELECT trace_code FROM protocol_records ORDER BY rowid')
        .all() as Array<{ trace_code: string }>
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => isProtocolTraceCode(row.trace_code))).toBe(true)
      expect(new Set(rows.map((row) => row.trace_code)).size).toBe(2)
      expect(
        sqlite.prepare('SELECT value FROM protocol_trace_sequence WHERE id = 1').get(),
      ).toEqual({
        value: 2,
      })
    } finally {
      sqlite.close()
    }
  })
})
