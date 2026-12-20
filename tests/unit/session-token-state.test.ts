import { describe, expect, it } from 'vitest'
import {
  aoObservarToken,
  podeInvalidar,
  tokenUtilizavel,
  type TokenCapturado,
} from '../../electron/main/sessions/token-state'

/**
 * Semântica de geração do Bearer: um token novo abre geração nova, repetir o
 * mesmo token não abre, e um 401 só invalida a geração que ele usou.
 */
describe('estado do token por partição', () => {
  it('primeiro token é geração 1; repetir o mesmo valor mantém a geração', () => {
    const t1 = aoObservarToken(null, { valor: 'Bearer a', expMs: 1000 })
    expect(t1).toEqual({ valor: 'Bearer a', expMs: 1000, geracao: 1 })
    const t2 = aoObservarToken(t1, { valor: 'Bearer a', expMs: 2000 })
    expect(t2).toEqual({ valor: 'Bearer a', expMs: 2000, geracao: 1 })
    const t3 = aoObservarToken(t2, { valor: 'Bearer b', expMs: 3000 })
    expect(t3).toEqual({ valor: 'Bearer b', expMs: 3000, geracao: 2 })
  })

  it('só invalida quando a geração usada ainda é a atual', () => {
    const atual: TokenCapturado = { valor: 'Bearer b', expMs: null, geracao: 2 }
    expect(podeInvalidar(atual, 2)).toBe(true)
    // 401 atrasado da lane que usou a geração 1: o token 2 fica.
    expect(podeInvalidar(atual, 1)).toBe(false)
    // Chamador antigo, sem geração: comportamento anterior.
    expect(podeInvalidar(atual, undefined)).toBe(true)
    expect(podeInvalidar(null, 1)).toBe(true)
  })

  it('token vencido não é utilizável; opaco sem exp é aceito', () => {
    expect(tokenUtilizavel(null, 10)).toBe(false)
    expect(tokenUtilizavel({ valor: 'x', expMs: 9, geracao: 1 }, 10)).toBe(false)
    expect(tokenUtilizavel({ valor: 'x', expMs: 11, geracao: 1 }, 10)).toBe(true)
    expect(tokenUtilizavel({ valor: 'x', expMs: null, geracao: 1 }, 10)).toBe(true)
  })
})
