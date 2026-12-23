import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatabase, type DatabaseContext } from '../../electron/main/db/database'
import {
  acquireCompanyLease,
  isCompanyLeaseActive,
  releaseCompanyLease,
  renewCompanyLease,
  withCompanyLease,
} from '../../electron/main/dfe/dfe-company-lease'
import { adquirir, estado as estadoLease } from '../../electron/main/dfe/repositories/dfe-leases'

const EMPRESA = 'empresa-lease'
const T0 = '2026-03-01T12:00:00.000Z'
const T0_MS = Date.parse(T0)

let ctx: DatabaseContext

beforeEach(() => {
  ctx = createDatabase(':memory:')
})

afterEach(() => {
  releaseCompanyLease(ctx.db, EMPRESA)
  ctx.close()
})

describe('DF-e lease por empresa (fachada do lease durável)', () => {
  it('só uma lane adquire e o TTL vencido libera', () => {
    expect(acquireCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS, ttlMs: 100 })).toBe(true)
    expect(acquireCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS + 50, ttlMs: 100 })).toBe(false)
    // TTL vencido: a linha durável expirou, então a próxima aquisição vale.
    expect(acquireCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS + 150, ttlMs: 100 })).toBe(true)
  })

  it('renova só lease ativo e libera explicitamente', () => {
    expect(renewCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS })).toBe(false)
    acquireCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS, ttlMs: 100 })
    expect(renewCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS + 50, ttlMs: 100 })).toBe(true)
    expect(isCompanyLeaseActive(ctx.db, EMPRESA, T0_MS + 100)).toBe(true)
    expect(isCompanyLeaseActive(ctx.db, EMPRESA, T0_MS + 160)).toBe(false)
    releaseCompanyLease(ctx.db, EMPRESA)
    expect(isCompanyLeaseActive(ctx.db, EMPRESA, T0_MS + 100)).toBe(false)
  })

  it('a linha durável é a mesma do orquestrador: dono externo bloqueia', () => {
    const externo = adquirir(ctx.db, {
      dimensao: 'empresa',
      chave: EMPRESA,
      dono: 'orquestrador',
      agoraIso: T0,
      ttlMs: 60_000,
    })
    expect(externo.ok).toBe(true)
    // Mesmo sem Map local, o lease durável nega a lane manual/automática.
    expect(acquireCompanyLease(ctx.db, EMPRESA, { nowMs: T0_MS })).toBe(false)
    expect(estadoLease(ctx.db, 'empresa', EMPRESA)?.dono).toBe('orquestrador')
  })

  it('withCompanyLease devolve null quando ocupado e sempre libera', async () => {
    await withCompanyLease(ctx.db, EMPRESA, async () => {
      const segunda = await withCompanyLease(ctx.db, EMPRESA, async () => 'nunca')
      expect(segunda).toBeNull()
    })
    await expect(withCompanyLease(ctx.db, EMPRESA, async () => 'ok')).resolves.toBe('ok')

    await expect(
      withCompanyLease(ctx.db, EMPRESA, async () => {
        throw new Error('falhou')
      }),
    ).rejects.toThrow('falhou')
    expect(isCompanyLeaseActive(ctx.db, EMPRESA)).toBe(false)
  })

  it('manual + automático concorrentes = uma única execução', async () => {
    let execucoes = 0
    const tarefa = async () => {
      execucoes += 1
      await new Promise((r) => setTimeout(r, 20))
      return 'executou'
    }
    const [manual, automatico] = await Promise.all([
      withCompanyLease(ctx.db, EMPRESA, tarefa),
      withCompanyLease(ctx.db, EMPRESA, tarefa),
    ])
    expect(execucoes).toBe(1)
    expect([manual, automatico].filter((v) => v === 'executou')).toHaveLength(1)
    expect([manual, automatico].filter((v) => v === null)).toHaveLength(1)
  })
})
