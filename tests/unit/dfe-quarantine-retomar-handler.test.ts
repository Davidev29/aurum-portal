import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { registerDfeHandlers } from '../../electron/main/dfe/dfe-handlers'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { IPC } from '../../shared/contracts'

vi.mock('../../electron/main/dfe/dfe-sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../electron/main/dfe/dfe-sync')>()
  return { ...actual, retomarQuarentenaDfe: vi.fn() }
})

import { retomarQuarentenaDfe } from '../../electron/main/dfe/dfe-sync'

const CNPJ_A = '11222333000181'
const CHAVE_A = '35261112345678000199550030000012341000012340'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
  vi.mocked(retomarQuarentenaDfe).mockReset()
})

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-quarantine-'))
  const { db, close } = createDatabase(':memory:')
  cleanup = close
  const audit = vi.fn()
  const fns = new Map<string, (input: never) => Promise<unknown>>()
  const handle = ((channel: string, _schema: unknown, fn: (input: never) => Promise<unknown>) => {
    fns.set(channel, fn)
  }) as never
  registerDfeHandlers({
    handle,
    db,
    getSettings: () => ({ dfeModuleEnabled: true, filesRoot: { path: root } }) as never,
    isVaultUnlocked: () => true,
    audit,
    vault: {},
  } as never)
  const chamar = <T>(channel: string, input?: unknown): Promise<T> => {
    const fn = fns.get(channel)
    if (!fn) throw new Error(`canal ausente: ${channel}`)
    return fn(input as never) as Promise<T>
  }
  return { db, chamar, audit }
}

function criarQuarentena(db: ReturnType<typeof setup>['db']) {
  const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
  const item = inboxRepo.stage(db, {
    companyId: a.id,
    cnpjConsulta: CNPJ_A,
    service: 'nfe',
    ambiente: 'producao',
    nsu: '43',
    schemaName: 'procNFe_v4.00.xsd',
    xmlHash: 'hash-sucesso',
    xmlPath: 'quarentena/ok.xml',
  })
  inboxRepo.markQuarantined(db, item, { reasonCode: 'XML_INVALIDO', chaveAcesso: CHAVE_A })
  return { a, item, quarentena: inboxRepo.getQuarantineByInboxItemId(db, item.id)! }
}

describe('retomada de quarentena (resultado do Main)', () => {
  it('sucesso resolve a quarentena e devolve o estado posterior', async () => {
    const { db, chamar, audit } = setup()
    const { a, quarentena } = criarQuarentena(db)
    vi.mocked(retomarQuarentenaDfe).mockImplementation(async (database, _root, id) => {
      const atual = inboxRepo.getQuarantineById(database, id)!
      inboxRepo.resolveQuarantine(database, atual.inboxItemId)
      return { ok: true, documentId: 'doc-1', quarentenaResolvida: true }
    })
    const resultado = await chamar<{
      ok: boolean
      documentId: string | null
      quarentenaResolvida: boolean
      status: string | null
    }>(IPC.dfe.quarantine.retomar, {
      id: quarentena.id,
      ator: 'ana',
      motivo: 'XML corrigido',
      confirmado: true,
    })
    expect(resultado).toMatchObject({
      ok: true,
      documentId: 'doc-1',
      quarentenaResolvida: true,
      status: 'resolved',
    })
    expect(inboxRepo.getQuarantineById(db, quarentena.id)?.status).toBe('resolved')
    expect(audit).toHaveBeenCalledWith(
      'dfe.quarantine_retomada',
      'dfe_quarantine',
      quarentena.id,
      expect.objectContaining({ ator: 'ana', ok: true, status: 'resolved', companyId: a.id }),
    )
  })

  it('item inexistente é recusado antes de qualquer tentativa', async () => {
    const { chamar, audit } = setup()
    await expect(
      chamar(IPC.dfe.quarantine.retomar, {
        id: 'nao-existe',
        ator: 'ana',
        motivo: 'x',
        confirmado: true,
      }),
    ).rejects.toThrow(/nao encontrado/)
    expect(retomarQuarentenaDfe).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })

  it('item já resolvido não é retomado de novo', async () => {
    const { db, chamar } = setup()
    const { item, quarentena } = criarQuarentena(db)
    inboxRepo.resolveQuarantine(db, item.id)
    await expect(
      chamar(IPC.dfe.quarantine.retomar, {
        id: quarentena.id,
        ator: 'ana',
        motivo: 'x',
        confirmado: true,
      }),
    ).rejects.toThrow(/ja resolvido/)
    expect(retomarQuarentenaDfe).not.toHaveBeenCalled()
  })
})
