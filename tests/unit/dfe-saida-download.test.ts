import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  beginSaidaPortalCollection,
  clearSaidaPortalCollection,
  getPendingSaidaCollection,
  handleSaidaPortalDownload,
} from '../../electron/main/dfe/dfe-saida-portal'

const ALPHA = '11222333000181'

afterEach(() => clearSaidaPortalCollection())

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-saida-download-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
  const xmlPath = path.join(dir, 'nota.xml')
  // XML inválido: a ingestão rejeita, mas o download FOI consumido.
  writeFileSync(xmlPath, '<xml>invalido</xml>')
  return { db, close, dir, client, xmlPath }
}

describe('DF-e SAÍDA — captura de download', () => {
  it('não captura download de outra sessão', async () => {
    const { db, close, dir, client, xmlPath } = setup()
    try {
      beginSaidaPortalCollection({
        companyId: client.id,
        cnpj: ALPHA,
        competencia: '2026-11',
        sessionId: 'sess-1',
        etapa: 'baixar',
      })
      const result = await handleSaidaPortalDownload(db, { filesRoot: { path: dir } } as never, {
        filename: 'nota.xml',
        state: 'completed',
        savePath: xmlPath,
        sessionId: 'sess-2',
      })
      expect(result).toBeNull()
      expect(getPendingSaidaCollection()).not.toBeNull()
    } finally {
      close()
    }
  })

  it('libera a pendência mesmo quando o arquivo é rejeitado (nunca trava a próxima coleta)', async () => {
    const { db, close, dir, client, xmlPath } = setup()
    try {
      beginSaidaPortalCollection({
        companyId: client.id,
        cnpj: ALPHA,
        competencia: '2026-11',
        sessionId: 'sess-1',
        etapa: 'baixar',
      })
      const result = await handleSaidaPortalDownload(db, { filesRoot: { path: dir } } as never, {
        filename: 'nota.xml',
        state: 'completed',
        savePath: xmlPath,
        sessionId: 'sess-1',
      })
      expect(result).not.toBeNull()
      expect(result?.importados).toBe(0)
      expect(getPendingSaidaCollection()).toBeNull()
    } finally {
      close()
    }
  })

  it('pendência expirada não captura mais nada', () => {
    beginSaidaPortalCollection({
      companyId: 'company-1',
      cnpj: ALPHA,
      competencia: '2026-11',
      sessionId: 'sess-1',
      etapa: 'baixar',
      expiresAt: Date.now() - 1,
    })
    expect(getPendingSaidaCollection()).toBeNull()
  })
})
