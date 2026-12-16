import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { runSigaScanTick } from '../../electron/main/dfe/dfe-siga-scan'
import * as jobsRepo from '../../electron/main/dfe/repositories/dfe-portal-jobs'
import * as scansRepo from '../../electron/main/dfe/repositories/dfe-portal-scans'

const CNPJ = '11222333000181'

function chave55(emitenteCnpj: string): string {
  const chave = '35' + '2612' + emitenteCnpj + '55' + '001' + '000000001' + '1' + '00000001' + '0'
  expect(chave).toHaveLength(44)
  return chave
}

const CHAVE = chave55(CNPJ)

let closeDb: (() => void) | null = null
afterEach(() => {
  closeDb?.()
  closeDb = null
})

function setup() {
  const opened = createDatabase(':memory:')
  closeDb = opened.close
  const client = createClient(opened.db, { type: 'PJ', name: 'EMPRESA', document: CNPJ })
  scansRepo.ensure(opened.db, client.id, CNPJ)
  return { db: opened.db, companyId: client.id }
}

describe('DF-e scan de chaves do SIGA', () => {
  it('sem fonte calibrada não enfileira nada', async () => {
    const { db } = setup()
    const result = await runSigaScanTick({ db })
    expect(result.skipped).toBe('fonte-de-chaves-do-siga-nao-calibrada')
    expect(jobsRepo.counts(db).pendente).toBe(0)
  })

  it('enfileira chaves válidas, ignora inválidas e grava o cursor', async () => {
    const { db, companyId } = setup()
    const result = await runSigaScanTick({
      db,
      now: () => Date.parse('2026-12-15T12:00:00Z'),
      listarChaves: async () => ({ chaves: [CHAVE, '123', `${CHAVE}9`], cursor: 'pagina-2' }),
    })
    expect(result.enqueued).toBe(1)
    expect(jobsRepo.counts(db).pendente).toBe(1)
    expect(scansRepo.get(db, companyId)?.cursor).toBe('pagina-2')
    expect(scansRepo.get(db, companyId)?.status).toBe('aguardando')
  })

  it('deduplica entre varreduras e respeita o teto de chaves', async () => {
    const { db } = setup()
    await runSigaScanTick({ db, listarChaves: async () => ({ chaves: [CHAVE], cursor: null }) })
    const segunda = await runSigaScanTick({
      db,
      listarChaves: async () => ({ chaves: [CHAVE, CHAVE], cursor: null }),
    })
    expect(segunda.enqueued).toBe(0)
    expect(jobsRepo.counts(db).pendente).toBe(1)
  })

  it('erro da fonte agenda retry e não derruba o tick', async () => {
    const { db, companyId } = setup()
    const result = await runSigaScanTick({
      db,
      listarChaves: async () => {
        throw new Error('sessão expirada')
      },
    })
    expect(result.errors[0]).toContain('sessão expirada')
    const scan = scansRepo.get(db, companyId)
    expect(scan?.status).toBe('erro')
    expect(scan?.attempts).toBe(1)
    expect(scan?.nextScanAt).toBeTruthy()
  })

  it('fonte que devolve null marca erro sem apagar o cursor', async () => {
    const { db, companyId } = setup()
    scansRepo.markDone(db, companyId, { cursor: 'antigo', nextScanAt: null })
    await runSigaScanTick({ db, listarChaves: async () => null })
    const scan = scansRepo.get(db, companyId)
    expect(scan?.cursor).toBe('antigo')
    expect(scan?.status).toBe('erro')
  })
})
