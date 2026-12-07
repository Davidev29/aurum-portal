import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { IPC } from '../../shared/contracts'
import { registerDfeHandlers } from '../../electron/main/dfe/dfe-handlers'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'

const CNPJ_A = '11222333000181'
const CNPJ_TRANS = '22334455000166'

function chave(modelo: string, emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  return `35` + `2601` + emitenteCnpj + modelo + `001` + nn + `1` + `00000001` + `0`
}

function captureHandlers(
  db: ReturnType<typeof createDatabase>['db'],
  settings: Record<string, unknown>,
) {
  const fns = new Map<string, (input: never) => Promise<unknown>>()
  const handle = ((channel: string, _schema: unknown, fn: (input: never) => Promise<unknown>) => {
    fns.set(channel, fn)
  }) as never
  registerDfeHandlers({
    handle,
    db,
    getSettings: () => settings as never,
    isVaultUnlocked: () => true,
    vault: {},
  } as never)
  return fns
}

describe('DF-e handlers — serviço CT-e/MDF-e', () => {
  it('sync servico=cte com flag desligada: UNAVAILABLE antes de qualquer SEFAZ', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-off-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const fns = captureHandlers(db, {
        dfeModuleEnabled: true,
        dfeCteEnabled: false,
        dfeMdfeEnabled: false,
      })
      const syncFn = fns.get(IPC.dfe.sync)!
      await expect(
        syncFn({ companyId: a.id, cnpj: CNPJ_A, servico: 'cte' } as never),
      ).rejects.toThrow(/CT-e desativada/)
      await expect(
        syncFn({ companyId: a.id, cnpj: CNPJ_A, servico: 'mdfe' } as never),
      ).rejects.toThrow(/MDF-e desativada/)
    } finally {
      close()
    }
  })

  it('manifestar em documento 57: FORBIDDEN (manifestação só NF-e 55), status intacto', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-manif-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const doc = docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: chave('57', CNPJ_TRANS, 301),
        modelo: '57',
        tipo: 'CT-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_TRANS,
        tomadorCnpj: CNPJ_A,
      })
      const fns = captureHandlers(db, { dfeModuleEnabled: true })
      const manifestarFn = fns.get(IPC.dfe.manifestar)!
      await expect(manifestarFn({ documentId: doc.id, tipo: 'CIENCIA' } as never)).rejects.toThrow(
        /somente para NF-e/,
      )
      expect(docRepo.getById(db, doc.id)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })
})
