import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import * as leaseRepo from '../../electron/main/dfe/repositories/dfe-leases'
import { abrirGuardaDeLease } from '../../electron/main/dfe/orquestrador/despachante'

const NOW = '2026-12-19T12:00:00.000Z'
const MAIS_10MIN = '2026-12-19T12:10:00.000Z'
const MAIS_20MIN = '2026-12-19T12:20:00.000Z'
const TTL = 10 * 60_000

let cleanup: (() => void) | null = null

function setup() {
  const { db, close } = createDatabase(':memory:')
  cleanup = close
  return db
}

afterEach(() => {
  cleanup?.()
  cleanup = null
})

describe('lease durável com fencing', () => {
  it('adquire, valida, renova e libera somente com dono + token', () => {
    const db = setup()
    const adquirido = leaseRepo.adquirir(db, {
      dimensao: 'certificado',
      chave: 'cert-1',
      dono: 'orquestrador',
      agoraIso: NOW,
      ttlMs: TTL,
    })
    expect(adquirido.ok).toBe(true)
    if (!adquirido.ok) return
    expect(adquirido.token).toBe(1)

    const base = { dimensao: 'certificado' as const, chave: 'cert-1', agoraIso: NOW }
    expect(leaseRepo.validar(db, { ...base, dono: 'orquestrador', token: 1 })).toBe(true)
    expect(leaseRepo.validar(db, { ...base, dono: 'orquestrador', token: 2 })).toBe(false)
    expect(leaseRepo.validar(db, { ...base, dono: 'outro', token: 1 })).toBe(false)
    // Token vencido não vale nem para o dono certo.
    expect(
      leaseRepo.validar(db, { ...base, agoraIso: MAIS_20MIN, dono: 'orquestrador', token: 1 }),
    ).toBe(false)

    expect(
      leaseRepo.renovar(db, {
        ...base,
        agoraIso: MAIS_10MIN,
        dono: 'orquestrador',
        token: 1,
        ttlMs: TTL,
      }),
    ).toBe(true)
    expect(
      leaseRepo.renovar(db, {
        ...base,
        agoraIso: MAIS_10MIN,
        dono: 'outro',
        token: 1,
        ttlMs: TTL,
      }),
    ).toBe(false)

    leaseRepo.liberar(db, { dimensao: 'certificado', chave: 'cert-1', dono: 'outro', token: 1 })
    expect(leaseRepo.estado(db, 'certificado', 'cert-1')).not.toBeNull()
    leaseRepo.liberar(db, {
      dimensao: 'certificado',
      chave: 'cert-1',
      dono: 'orquestrador',
      token: 1,
    })
    expect(leaseRepo.estado(db, 'certificado', 'cert-1')).toBeNull()
  })

  it('após expirar, outro dono adquire com token maior e o token antigo não escreve', () => {
    const db = setup()
    const primeiro = leaseRepo.adquirir(db, {
      dimensao: 'empresa',
      chave: 'empresa-1',
      dono: 'a',
      agoraIso: NOW,
      ttlMs: TTL,
    })
    expect(primeiro.ok).toBe(true)
    // Enquanto vivo, o segundo dono é recusado.
    expect(
      leaseRepo.adquirir(db, {
        dimensao: 'empresa',
        chave: 'empresa-1',
        dono: 'b',
        agoraIso: NOW,
        ttlMs: TTL,
      }).ok,
    ).toBe(false)

    const segundo = leaseRepo.adquirir(db, {
      dimensao: 'empresa',
      chave: 'empresa-1',
      dono: 'b',
      agoraIso: MAIS_20MIN,
      ttlMs: TTL,
    })
    expect(segundo.ok).toBe(true)
    if (!segundo.ok || !primeiro.ok) return
    expect(segundo.token).toBeGreaterThan(primeiro.token)
    expect(
      leaseRepo.validar(db, {
        dimensao: 'empresa',
        chave: 'empresa-1',
        dono: 'a',
        token: primeiro.token,
        agoraIso: MAIS_20MIN,
      }),
    ).toBe(false)
    // A liberação atrasada do dono antigo não apaga o lease do novo dono.
    leaseRepo.liberar(db, {
      dimensao: 'empresa',
      chave: 'empresa-1',
      dono: 'a',
      token: primeiro.token,
    })
    expect(leaseRepo.estado(db, 'empresa', 'empresa-1')?.dono).toBe('b')
  })
})

describe('guarda de lease da ativação', () => {
  const leases = [{ dimensao: 'certificado' as const, chave: 'cert-1', token: 1 }]

  it('heartbeat renova todos os leases enquanto a ação corre', () => {
    vi.useFakeTimers()
    try {
      const renovar = vi.fn(() => true)
      const guarda = abrirGuardaDeLease({
        leases,
        dono: 'dono',
        ttlMs: 900,
        prazoMs: 60_000,
        heartbeatMs: 300,
        agoraIso: () => NOW,
        validar: () => true,
        renovar,
      })
      vi.advanceTimersByTime(900)
      expect(renovar).toHaveBeenCalledTimes(3)
      expect(guarda.sinal.aborted).toBe(false)
      guarda.parar()
    } finally {
      vi.useRealTimers()
    }
  })

  it('falha de renovação aborta o sinal e marca perda de lease', () => {
    vi.useFakeTimers()
    try {
      const guarda = abrirGuardaDeLease({
        leases,
        dono: 'dono',
        ttlMs: 900,
        prazoMs: 60_000,
        heartbeatMs: 300,
        agoraIso: () => NOW,
        validar: () => true,
        renovar: () => false,
      })
      vi.advanceTimersByTime(300)
      expect(guarda.abortadoPorLease()).toBe(true)
      expect(guarda.sinal.aborted).toBe(true)
      guarda.parar()
    } finally {
      vi.useRealTimers()
    }
  })

  it('prazo aborta o sinal sem ser confundido com perda de lease', () => {
    vi.useFakeTimers()
    try {
      const guarda = abrirGuardaDeLease({
        leases,
        dono: 'dono',
        ttlMs: 900,
        prazoMs: 1_000,
        heartbeatMs: 300,
        agoraIso: () => NOW,
        validar: () => true,
        renovar: () => true,
      })
      vi.advanceTimersByTime(1_000)
      expect(guarda.sinal.aborted).toBe(true)
      expect(guarda.abortadoPorLease()).toBe(false)
      guarda.parar()
    } finally {
      vi.useRealTimers()
    }
  })
})
