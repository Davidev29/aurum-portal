import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { MIGRATIONS } from '../../electron/main/db/migrations'

const CLIENTE = 'cli-legado'
const CHAVE_EMITIDA = '35503081112223330001810000000000001234567890123456'
const CHAVE_COLETADA = '35503089998887770001660000000000009876543210987654'

/**
 * Monta um banco no estado da v39 (antes da migração destrutiva), com dados de
 * emissão e de coleta, e devolve o caminho do arquivo.
 */
function bancoV39(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'nfse-v40-'))
  const file = path.join(dir, 'legado.db')
  const sqlite = new BetterSqlite3(file)
  sqlite.pragma('foreign_keys = ON')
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
    if (migration.version > 39) continue
    sqlite.exec(migration.sql)
    registrar.run(migration.version, migration.name, '2026-12-01T00:00:00.000Z')
  }
  const agora = '2026-12-01T10:00:00.000Z'
  sqlite
    .prepare(
      `INSERT INTO clients (id, type, name, document, tags_json, status, nfse_emission_enabled, nfse_enabled_at, nfse_enabled_by, created_at, updated_at)
       VALUES (?, 'PJ', 'Cliente Legado', '11222333000181', '[]', 'active', 1, ?, 'operator', ?, ?)`,
    )
    .run(CLIENTE, agora, agora, agora)

  // Nota EMITIDA (vai ser importada para o acervo de coletas).
  sqlite
    .prepare(
      `INSERT INTO nfse_notes (id, dps_id, client_id, chave_acesso, competencia, situacao, created_at, updated_at)
       VALUES ('nota-1', 'DPS-1', ?, ?, '2026-11', 'autorizada', ?, ?)`,
    )
    .run(CLIENTE, CHAVE_EMITIDA, agora, agora)
  sqlite
    .prepare(
      `INSERT INTO nfse_note_documents (id, note_id, kind, relative_path, sha256, canonicalized, created_at, updated_at)
       VALUES ('doc-xml', 'nota-1', 'xml', 'Cliente/DEPARTAMENTOS/FISCAL/NFS-e/2026/11.2026/SAIDA/NFS-E N° 1.xml', 'hash-xml', 1, ?, ?),
              ('doc-pdf', 'nota-1', 'pdf', 'Cliente/DEPARTAMENTOS/FISCAL/NFS-e/2026/11.2026/SAIDA/NFS-E N° 1.pdf', 'hash-pdf', 1, ?, ?)`,
    )
    .run(agora, agora, agora, agora)

  // Acervo de coleta existente (deve sobreviver intacto).
  sqlite
    .prepare(
      `INSERT INTO nfse_collected_notes (id, client_id, chave_acesso, competencia, situacao, xml_relative_path, direcao, origem, created_at, updated_at)
       VALUES ('coleta-1', ?, ?, '2026-12', 'coletada', 'Cliente/DEPARTAMENTOS/FISCAL/NFS-e/2026/12.2026/ENTRADA/NFS-E N° 2.xml', 'entrada', 'api', ?, ?)`,
    )
    .run(CLIENTE, CHAVE_COLETADA, agora, agora)
  sqlite
    .prepare(
      `INSERT INTO nfse_nsu_control (client_id, ambiente, cnpj_consulta, ult_nsu, created_at, updated_at)
       VALUES (?, 'producao', '11222333000181', '77', ?, ?)`,
    )
    .run(CLIENTE, agora, agora)

  sqlite.close()
  return file
}

describe('migração v40 — NFS-e somente coleta', () => {
  it('importa o histórico emitido, preserva a coleta e remove tabelas/colunas de emissão', () => {
    const file = bancoV39()
    try {
      const { sqlite, close } = createDatabase(file)
      try {
        // Histórico importado para o acervo de coletas, apontando para os MESMOS arquivos.
        const legado = sqlite
          .prepare(`SELECT * FROM nfse_collected_notes WHERE chave_acesso = ?`)
          .get(CHAVE_EMITIDA) as Record<string, unknown> | undefined
        expect(legado).toBeTruthy()
        expect(legado?.id).toBe('legado-nota-1')
        expect(legado?.direcao).toBe('saida')
        expect(legado?.origem).toBe('import')
        expect(legado?.xml_relative_path).toContain('SAIDA/NFS-E N° 1.xml')
        expect(legado?.pdf_relative_path).toContain('SAIDA/NFS-E N° 1.pdf')
        expect(legado?.xml_sha256).toBe('hash-xml')

        // Coleta existente intacta e sem duplicata.
        const coletada = sqlite
          .prepare(`SELECT * FROM nfse_collected_notes WHERE chave_acesso = ?`)
          .get(CHAVE_COLETADA) as Record<string, unknown> | undefined
        expect(coletada?.id).toBe('coleta-1')
        expect(
          sqlite.prepare(`SELECT COUNT(*) AS n FROM nfse_collected_notes`).get() as { n: number },
        ).toMatchObject({ n: 2 })

        // Cursor NSU preservado (e com as colunas da v39).
        const cursor = sqlite
          .prepare(`SELECT ult_nsu, backoff_until, error_count FROM nfse_nsu_control`)
          .get() as Record<string, unknown>
        expect(cursor.ult_nsu).toBe('77')
        expect(cursor.error_count).toBe(0)

        // Cliente preservado, sem as colunas de emissor.
        const cliente = sqlite.prepare(`SELECT id, name FROM clients`).get() as Record<
          string,
          unknown
        >
        expect(cliente).toEqual({ id: CLIENTE, name: 'Cliente Legado' })
        const colunas = (sqlite.pragma('table_info(clients)') as Array<{ name: string }>).map(
          (c) => c.name,
        )
        expect(colunas).not.toContain('nfse_emission_enabled')
        expect(colunas).not.toContain('nfse_enabled_at')

        // Tabelas de emissão removidas; coleta e dados tributários permanecem.
        const tabelas = new Set(
          (
            sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{
              name: string
            }>
          ).map((r) => r.name),
        )
        for (const removida of [
          'nfse_notes',
          'nfse_note_events',
          'nfse_note_documents',
          'nfse_jobs',
          'nfse_dps_sequences',
          'nfse_certificate_leases',
          'nfse_service_profiles',
          'nfse_service_profile_versions',
          'nfse_tomadores',
          'nfse_export_batches',
          'nfse_homologacao_checklist',
          'nfse_municipal_params',
        ]) {
          expect(tabelas.has(removida), `tabela não removida: ${removida}`).toBe(false)
        }
        expect(tabelas.has('nfse_collected_notes')).toBe(true)
        expect(tabelas.has('nfse_nsu_control')).toBe(true)
        expect(tabelas.has('nfse_tax_settings')).toBe(false)

        expect(sqlite.pragma('foreign_key_check')).toEqual([])
      } finally {
        close()
      }
    } finally {
      rmSync(path.dirname(file), { recursive: true, force: true })
    }
    // Aplicar 39 migrações em SQLite real passa fácil de 60 s no runner do CI
    // (I/O lento); o teto acompanha o restante da suíte.
  }, 180_000)
})
