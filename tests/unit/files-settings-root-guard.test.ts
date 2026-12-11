import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { getSettings, resetSettings, saveSettings } from '../../electron/main/db/seed'
import { settingsUpdateSchema } from '../../shared/contracts'
import { withoutFilesRoot } from '../../shared/settings'
import type { FilesRootConfig } from '../../shared/types'

const ROOT: FilesRootConfig = {
  path: 'C:\\Clientes\\Arquivos',
  canonicalPath: 'C:\\Clientes\\Arquivos',
  rootId: 'root-1',
  validatedAt: '2026-11-28T12:00:00.000Z',
}

describe('raiz dos arquivos fora de settings:set/reset (P1-1)', () => {
  it('semeadura/strip: filesRoot nunca chega ao saveSettings do settings:set', () => {
    // Compatibilidade: o schema continua aceitando o campo de clientes antigos…
    const legacy = settingsUpdateSchema.parse({ filesRoot: ROOT, theme: 'dark' })
    expect(legacy.filesRoot).toEqual(ROOT)
    // …mas o handler o remove antes de persistir.
    expect(withoutFilesRoot(legacy)).toEqual({ theme: 'dark' })
  })

  it('"Restaurar padrões" mantém a raiz atual e restaura os demais defaults', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      saveSettings(db, { filesRoot: ROOT, theme: 'dark', filesRetentionDays: 30 })
      const reset = resetSettings(db)
      expect(reset.filesRoot).toEqual(ROOT)
      expect(reset.theme).toBe('system')
      expect(reset.filesRetentionDays).toBe(90)
      expect(getSettings(db).filesRoot).toEqual(ROOT)
    } finally {
      close()
    }
  })

  it('"Restaurar padrões" sem raiz configurada mantém a raiz nula', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      expect(resetSettings(db).filesRoot).toBeNull()
    } finally {
      close()
    }
  })
})
