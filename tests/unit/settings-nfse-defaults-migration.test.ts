import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { getSettings } from '../../electron/main/db/seed'

/**
 * A migração v42 alinha bancos existentes com a decisão do dono (09/dez/2026):
 * a coleta NFS-e consulta todas as empresas sem habilitação manual, mantendo
 * as flags como kill-switch.
 */
describe('migração v42 — NFS-e automática por padrão', () => {
  it('liga transporte real e produção em settings existentes preservando o resto', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'settings-v42-'))
    const file = path.join(dir, 'app.db')
    try {
      const sqlite = new BetterSqlite3(file)
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `)
      const registrar = sqlite.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      )
      for (const migration of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
        if (migration.version > 41) continue
        sqlite.exec(migration.sql)
        registrar.run(migration.version, migration.name, '2026-12-01T00:00:00.000Z')
      }
      sqlite.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
        'app',
        JSON.stringify({
          nfseModuleEnabled: true,
          nfseRealTransportEnabled: false,
          nfseProductionEnabled: false,
          dfeNfseEnabled: true,
          theme: 'dark',
        }),
        '2026-12-01T00:00:00.000Z',
      )
      sqlite.close()

      const { db, close } = createDatabase(file)
      try {
        const settings = getSettings(db)
        expect(settings.nfseRealTransportEnabled).toBe(true)
        expect(settings.nfseProductionEnabled).toBe(true)
        // Nada mais é tocado.
        expect(settings.nfseModuleEnabled).toBe(true)
        expect(settings.dfeNfseEnabled).toBe(true)
        expect(settings.theme).toBe('dark')
      } finally {
        close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('banco novo nasce com as flags ligadas (DEFAULT_SETTINGS)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const settings = getSettings(db)
      expect(settings.nfseRealTransportEnabled).toBe(true)
      expect(settings.nfseProductionEnabled).toBe(true)
    } finally {
      close()
    }
  }, 60_000)
})
