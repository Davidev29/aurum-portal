import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import { auditEvents } from '../../electron/main/db/schema'
import { AUDIT_TYPES, AUTO_PROTOCOL_MIN_CONFIDENCE, FILES_MAX_BYTES } from '../../shared/constants'
import { isSafeRegex, settingsUpdateSchema } from '../../shared/contracts'
import {
  appSettingsSchema,
  coerceSettings,
  DEFAULT_SETTINGS,
  filesRootSchema,
} from '../../shared/settings'

const VALID_ROOT = {
  path: 'C:\\Clientes\\Arquivos',
  canonicalPath: 'C:\\Clientes\\Arquivos',
  rootId: '11111111-2222-4333-8444-555555555555',
  validatedAt: '2026-11-28T12:00:00.000Z',
}

describe('settings do módulo de arquivos (decisão do dono, 28/nov/2026)', () => {
  it('nasce habilitado com raiz nula e prazos de retenção', () => {
    expect(DEFAULT_SETTINGS.filesModuleEnabled).toBe(true)
    expect(DEFAULT_SETTINGS.filesRoot).toBeNull()
    expect(DEFAULT_SETTINGS.filesMaxBytes).toBe(FILES_MAX_BYTES)
    expect(DEFAULT_SETTINGS.autoProtocolEnabledDefault).toBe(false)
    expect(DEFAULT_SETTINGS.filesRetentionDays).toBe(90)
    expect(DEFAULT_SETTINGS.filesMetadataRetentionDays).toBe(1825)
    expect(appSettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true)
  })

  it('coerceSettings de config legacy mantém os demais campos', () => {
    const result = coerceSettings({ theme: 'dark', filesMaxBytes: 1024 })
    expect(result.theme).toBe('dark')
    expect(result.filesRoot).toBeNull()
    expect(result.filesModuleEnabled).toBe(true)
    expect(result.filesMaxBytes).toBe(1024)
    expect(result.filesRetentionDays).toBe(90)
    expect(result.filesMetadataRetentionDays).toBe(1825)
  })

  it('descarta raiz inválida sem derrubar o boot', () => {
    const legacy = coerceSettings({
      theme: 'light',
      filesRoot: 'C:\\Clientes', // formato antigo: string, não objeto
    })
    expect(legacy.filesRoot).toBeNull()
    expect(legacy.theme).toBe('light')

    const malformed = coerceSettings({ filesRoot: { ...VALID_ROOT, validatedAt: 'ontem' } })
    expect(malformed.filesRoot).toBeNull()
    expect(malformed).toEqual(DEFAULT_SETTINGS)
  })

  it('aceita raiz válida com todos os campos', () => {
    expect(filesRootSchema.safeParse(VALID_ROOT).success).toBe(true)
    expect(coerceSettings({ filesRoot: VALID_ROOT }).filesRoot).toEqual(VALID_ROOT)
  })

  it('settingsUpdateSchema cobre os campos novos sem exigir os antigos', () => {
    const patch = settingsUpdateSchema.parse({
      filesModuleEnabled: true,
      filesRoot: VALID_ROOT,
      filesMaxBytes: 1024,
      autoProtocolEnabledDefault: true,
      filesRetentionDays: 30,
      filesMetadataRetentionDays: 1825,
    })
    expect(patch).toMatchObject({
      filesModuleEnabled: true,
      filesRoot: VALID_ROOT,
      filesMaxBytes: 1024,
      autoProtocolEnabledDefault: true,
      filesRetentionDays: 30,
      filesMetadataRetentionDays: 1825,
    })
    expect(patch.theme).toBeUndefined()
    expect(settingsUpdateSchema.safeParse({ filesMaxBytes: 0 }).success).toBe(false)
    expect(settingsUpdateSchema.safeParse({ filesRetentionDays: 0 }).success).toBe(false)
    expect(settingsUpdateSchema.safeParse({ filesMetadataRetentionDays: 99_999 }).success).toBe(
      false,
    )
    expect(coerceSettings({ filesRetentionDays: -5 }).filesRetentionDays).toBe(90)
  })

  it('limiares seguem a escala 0..100 do banco', () => {
    expect(AUTO_PROTOCOL_MIN_CONFIDENCE).toBe(90)
  })

  it('isSafeRegex barra quantificador aninhado e regex inválida', () => {
    expect(isSafeRegex('\\d{2}/\\d{4}')).toBe(true)
    expect(isSafeRegex('(a+)+$')).toBe(false)
    expect(isSafeRegex('([a-z]|\\d)*')).toBe(false)
    expect(isSafeRegex('(')).toBe(false)
  })
})

describe('migração v12 (§3.3)', () => {
  it('não contém ALTER/DROP em tabelas existentes', () => {
    const v12 = MIGRATIONS.find((migration) => migration.version === 12)
    expect(v12).toBeDefined()
    expect(v12!.sql).not.toMatch(/\bALTER\s+TABLE\b/i)
    expect(v12!.sql).not.toMatch(/\bDROP\s+(TABLE|INDEX)\b/i)
    expect(v12!.sql).toMatch(/CREATE TABLE IF NOT EXISTS document_templates/)
    expect(v12!.sql).toMatch(/CREATE TABLE IF NOT EXISTS audit_chain/)
  })

  it('aplica sobre schema v11 sem erro e cria índices/tabelas novas', () => {
    const sqlite = new BetterSqlite3(':memory:')
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version < 12)) {
        sqlite.exec(migration.sql)
      }
      const before = sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='audit_chain'")
        .get()
      expect(before).toBeUndefined()

      sqlite.exec(MIGRATIONS.find((item) => item.version === 12)!.sql)

      const tables = new Set(
        (
          sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{
            name: string
          }>
        ).map((row) => row.name),
      )
      for (const name of [
        'document_templates',
        'document_template_clients',
        'document_files',
        'document_jobs',
        'audit_event_meta',
        'audit_chain',
      ]) {
        expect(tables.has(name)).toBe(true)
      }
      const indexes = new Set(
        (
          sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{
            name: string
          }>
        ).map((row) => row.name),
      )
      for (const name of [
        'doc_files_dest_unique',
        'doc_files_obligation_panel_idx',
        'doc_templates_name_version_unique',
        'doc_jobs_idempotency_unique',
        'audit_chain_seq_unique',
      ]) {
        expect(indexes.has(name)).toBe(true)
      }
    } finally {
      sqlite.close()
    }
  })

  it('createDatabase entrega as tabelas e um sentinela sem alterar audit_events', () => {
    const { db, sqlite, close } = createDatabase(':memory:')
    try {
      const events = db.select().from(auditEvents).all()
      expect(events).toHaveLength(0)
      expect(sqlite.prepare('SELECT COUNT(*) AS n FROM audit_chain').get()).toMatchObject({ n: 1 })
      expect(sqlite.prepare('SELECT event_id FROM audit_chain').get()).toMatchObject({
        event_id: 'audit-chain-bootstrap-v12',
      })
    } finally {
      close()
    }
  })

  it('eventos de auditoria do módulo estão no catálogo', () => {
    for (const type of [
      'file.detected',
      'file.archived',
      'file.protocol_undone',
      'template.mismatch',
      'template.deleted',
      'delivery.protocol_recorded',
      'files.root_invalid',
      'audit.chain_bootstrapped',
      'audit.chain_invalid',
    ]) {
      expect(AUDIT_TYPES).toContain(type)
    }
  })
})

describe('migração v18 (source visual e arquivamento de moldes)', () => {
  it('adiciona source visual e active a um banco já migrado até v17', () => {
    const sqlite = new BetterSqlite3(':memory:')
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version < 18)) {
        sqlite.exec(migration.sql)
      }
      const v18 = MIGRATIONS.find((item) => item.version === 18)
      expect(v18).toBeDefined()
      sqlite.exec(v18!.sql)

      const columns = new Set(
        (
          sqlite.prepare('PRAGMA table_info(document_templates)').all() as Array<{ name: string }>
        ).map((column) => column.name),
      )
      expect(columns.has('active')).toBe(true)
      expect(columns.has('visual_source_path')).toBe(true)
      expect(columns.has('visual_source_name')).toBe(true)
      expect(
        sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='index' AND name='doc_templates_active_idx'",
          )
          .get(),
      ).toBeDefined()
    } finally {
      sqlite.close()
    }
  })
})

describe('migração v19 (classificação manual)', () => {
  it('adiciona metadados manuais sem alterar documentos existentes', () => {
    const sqlite = new BetterSqlite3(':memory:')
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version < 19)) {
        sqlite.exec(migration.sql)
      }
      const v19 = MIGRATIONS.find((item) => item.version === 19)
      expect(v19).toBeDefined()
      sqlite.exec(v19!.sql)
      const columns = new Set(
        (sqlite.prepare('PRAGMA table_info(document_files)').all() as Array<{ name: string }>).map(
          (column) => column.name,
        ),
      )
      expect(columns.has('manual_data_json')).toBe(true)
    } finally {
      sqlite.close()
    }
  })
})
