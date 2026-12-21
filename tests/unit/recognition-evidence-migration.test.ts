import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../../electron/main/db/migrations'

function migrated(): BetterSqlite3.Database {
  const sqlite = new BetterSqlite3(':memory:')
  sqlite.pragma('foreign_keys = OFF')
  for (const migration of [...MIGRATIONS]
    .sort((a, b) => a.version - b.version)
    .filter((item) => item.version < 60)) {
    sqlite.exec(migration.sql)
  }
  sqlite.exec(MIGRATIONS.find((item) => item.version === 60)!.sql)
  return sqlite
}

describe('migration v60 - evidência do reconhecimento', () => {
  it('marca o passado como legado e mantém a view só com evidência presente', () => {
    const sqlite = new BetterSqlite3(':memory:')
    sqlite.pragma('foreign_keys = OFF')
    try {
      for (const migration of [...MIGRATIONS]
        .sort((a, b) => a.version - b.version)
        .filter((item) => item.version < 60)) {
        sqlite.exec(migration.sql)
      }
      const insert = sqlite.prepare(`
        INSERT INTO document_files (id, client_id, relative_path, stored_name, created_at, updated_at)
        VALUES (?, 'c1', ?, ?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')
      `)
      insert.run('f1', 'a\\1.pdf', '1.pdf')
      insert.run('f2', 'a\\2.pdf', '2.pdf')

      sqlite.exec(MIGRATIONS.find((item) => item.version === 60)!.sql)

      const legacy = sqlite
        .prepare('SELECT evidence_status, engine_version FROM document_files ORDER BY id')
        .all() as Array<{ evidence_status: string; engine_version: string }>
      expect(legacy).toEqual([
        { evidence_status: 'legacy', engine_version: 'legacy' },
        { evidence_status: 'legacy', engine_version: 'legacy' },
      ])
      expect(
        (
          sqlite.prepare('SELECT COUNT(*) AS n FROM v_recognition_calibration').get() as {
            n: number
          }
        ).n,
      ).toBe(0)

      // Presente entra na view; defeito (missing) fica de fora.
      sqlite
        .prepare(
          `UPDATE document_files SET evidence_status = 'present', engine_version = 'recognition-2026-12-1', evidence_json = '{"nivel":4}' WHERE id = 'f1'`,
        )
        .run()
      sqlite.prepare(`UPDATE document_files SET evidence_status = 'missing' WHERE id = 'f2'`).run()
      const visible = sqlite
        .prepare('SELECT id FROM v_recognition_calibration ORDER BY id')
        .all() as Array<{ id: string }>
      expect(visible).toEqual([{ id: 'f1' }])
    } finally {
      sqlite.close()
    }
  })

  it('aplica a migração sobre banco vazio sem erro', () => {
    const sqlite = migrated()
    try {
      expect(
        (
          sqlite.prepare('SELECT COUNT(*) AS n FROM v_recognition_calibration').get() as {
            n: number
          }
        ).n,
      ).toBe(0)
    } finally {
      sqlite.close()
    }
  })
})
