import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../../electron/main/db/migrations'

describe('sanidade das migrações', () => {
  it('versões são únicas (duplicata quebraria o runner no boot)', () => {
    const versions = MIGRATIONS.map((migration) => migration.version)
    expect(new Set(versions).size).toBe(versions.length)
  })

  it('toda migração tem nome e SQL não vazios', () => {
    for (const migration of MIGRATIONS) {
      expect(migration.version).toBeGreaterThan(0)
      expect(migration.name.trim().length).toBeGreaterThan(0)
      expect(migration.sql.trim().length).toBeGreaterThan(0)
    }
  })
})
