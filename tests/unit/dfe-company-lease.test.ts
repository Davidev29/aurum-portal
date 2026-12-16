import { afterEach, describe, expect, it } from 'vitest'
import {
  acquireCompanyLease,
  isCompanyLeaseActive,
  releaseCompanyLease,
  renewCompanyLease,
  withCompanyLease,
} from '../../electron/main/dfe/dfe-company-lease'

const EMPRESA = 'empresa-lease'

afterEach(() => releaseCompanyLease(EMPRESA))

describe('DF-e lease por empresa', () => {
  it('só uma lane adquire; TTL vencido libera', () => {
    expect(acquireCompanyLease(EMPRESA, { nowMs: 1_000, ttlMs: 100 })).toBe(true)
    expect(acquireCompanyLease(EMPRESA, { nowMs: 1_050, ttlMs: 100 })).toBe(false)
    expect(acquireCompanyLease(EMPRESA, { nowMs: 1_150, ttlMs: 100 })).toBe(true)
  })

  it('renova só lease ativo e libera explicitamente', () => {
    expect(renewCompanyLease(EMPRESA)).toBe(false)
    acquireCompanyLease(EMPRESA, { nowMs: 1_000, ttlMs: 100 })
    expect(renewCompanyLease(EMPRESA, { nowMs: 1_050, ttlMs: 100 })).toBe(true)
    expect(isCompanyLeaseActive(EMPRESA, 1_100)).toBe(true)
    expect(isCompanyLeaseActive(EMPRESA, 1_160)).toBe(false)
    releaseCompanyLease(EMPRESA)
    expect(isCompanyLeaseActive(EMPRESA, 1_100)).toBe(false)
  })

  it('withCompanyLease devolve null quando ocupado e sempre libera', async () => {
    await withCompanyLease(EMPRESA, async () => {
      const segunda = await withCompanyLease(EMPRESA, async () => 'nunca')
      expect(segunda).toBeNull()
    })
    await expect(withCompanyLease(EMPRESA, async () => 'ok')).resolves.toBe('ok')

    await expect(
      withCompanyLease(EMPRESA, async () => {
        throw new Error('falhou')
      }),
    ).rejects.toThrow('falhou')
    expect(isCompanyLeaseActive(EMPRESA)).toBe(false)
  })
})
