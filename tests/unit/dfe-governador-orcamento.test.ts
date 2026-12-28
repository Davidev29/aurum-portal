import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatabase, type DatabaseContext } from '../../electron/main/db/database'
import {
  estado as estadoOrcamento,
  garantir,
} from '../../electron/main/dfe/repositories/dfe-orcamentos'
import {
  adquirir,
  estado as estadoLease,
  liberar,
  renovar,
  validar,
} from '../../electron/main/dfe/repositories/dfe-leases'
import {
  bloquear,
  comReservas,
  devolverReservas,
  disponivel,
  garantirReservas,
  LIMITES_PADRAO,
  reservarReservas,
  type GovernadorDeps,
} from '../../electron/main/dfe/orquestrador/governador-orcamento'
import type { ReservaOrcamento } from '../../electron/main/dfe/orquestrador/tipos'

const T0 = '2026-03-01T12:00:00.000Z'
const UMA_HORA_MS = 60 * 60_000

function mais(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString()
}

/** Relógio falso: o governador nunca lê o relógio do sistema por conta própria. */
function relogioFixo(iso: string): GovernadorDeps {
  return { agoraIso: () => iso }
}

let ctx: DatabaseContext

beforeEach(() => {
  ctx = createDatabase(':memory:')
})

afterEach(() => {
  ctx.close()
})

describe('governador de orçamento por dimensão', () => {
  const reservaSiga: ReservaOrcamento = { dimensao: 'certificado', chave: 'contribuinte-1', n: 1 }

  it('limite estourado não reserva e retryAt aponta a virada da janela', () => {
    const agora = relogioFixo(T0).agoraIso()
    garantirReservas(ctx.db, [reservaSiga], agora)
    expect(reservarReservas(ctx.db, [reservaSiga], agora)).toEqual({ ok: true })

    expect(reservarReservas(ctx.db, [reservaSiga], agora)).toEqual({
      ok: false,
      motivo: 'limite',
      retryAt: mais(agora, UMA_HORA_MS),
      reserva: reservaSiga,
    })
    expect(disponivel(ctx.db, 'certificado', 'contribuinte-1')).toEqual({
      restante: 0,
      bloqueadoAte: null,
    })
  })

  it('janela reseta depois de 1 h usando o agoraIso avançado', () => {
    garantirReservas(ctx.db, [reservaSiga], T0)
    expect(reservarReservas(ctx.db, [reservaSiga], T0)).toEqual({ ok: true })

    const virada = mais(T0, UMA_HORA_MS)
    expect(reservarReservas(ctx.db, [reservaSiga], mais(virada, -1)).ok).toBe(false)
    expect(reservarReservas(ctx.db, [reservaSiga], virada)).toEqual({ ok: true })
  })

  it('bloqueio durável impede a reserva e expira no horário registrado', () => {
    const chave = 'ip-203-0-113-7'
    const bloqueadoAte = mais(T0, 30 * 60_000)
    bloquear(ctx.db, 'sefaz', chave, bloqueadoAte, T0)
    expect(disponivel(ctx.db, 'sefaz', chave)).toEqual({
      restante: LIMITES_PADRAO.sefaz,
      bloqueadoAte,
    })

    const reserva: ReservaOrcamento = { dimensao: 'sefaz', chave, n: 1 }
    expect(reservarReservas(ctx.db, [reserva], mais(T0, 10 * 60_000))).toEqual({
      ok: false,
      motivo: 'bloqueado',
      retryAt: bloqueadoAte,
      reserva,
    })
    // No instante do bloqueio ele já conta como expirado (bloqueado_ate <= agora).
    expect(reservarReservas(ctx.db, [reserva], bloqueadoAte)).toEqual({ ok: true })
  })

  it('100 tentativas com limite 10 nunca passam de 10', () => {
    const chave = 'cnpj-12345678000199'
    garantir(ctx.db, { dimensao: 'sefaz', chave, limite: 10, agoraIso: T0 })
    const reserva: ReservaOrcamento = { dimensao: 'sefaz', chave, n: 1 }

    let concedidas = 0
    for (let tentativa = 0; tentativa < 100; tentativa++) {
      if (reservarReservas(ctx.db, [reserva], T0).ok) concedidas++
    }

    expect(concedidas).toBe(10)
    expect(estadoOrcamento(ctx.db, 'sefaz', chave)?.contagem).toBe(10)
    expect(disponivel(ctx.db, 'sefaz', chave).restante).toBe(0)
  })

  it('falha no meio do conjunto devolve as reservas anteriores', () => {
    garantir(ctx.db, { dimensao: 'sefaz', chave: 'cnpj-a', limite: 5, agoraIso: T0 })
    garantir(ctx.db, { dimensao: 'sefaz', chave: 'ip-b', limite: 0, agoraIso: T0 })
    const lote: ReservaOrcamento[] = [
      { dimensao: 'sefaz', chave: 'cnpj-a', n: 2 },
      { dimensao: 'sefaz', chave: 'ip-b', n: 1 },
    ]

    const resultado = reservarReservas(ctx.db, lote, T0)
    expect(resultado.ok).toBe(false)
    if (!resultado.ok) {
      expect(resultado.motivo).toBe('limite')
      expect(resultado.reserva).toEqual(lote[1])
    }
    // A primeira reserva foi debitada e devolvida: nada fica preso.
    expect(estadoOrcamento(ctx.db, 'sefaz', 'cnpj-a')?.contagem).toBe(0)
  })

  it('bloqueio nunca encurta um bloqueio maior', () => {
    const chave = 'cert-1'
    const longo = mais(T0, 2 * UMA_HORA_MS)
    bloquear(ctx.db, 'certificado', chave, longo, T0)
    bloquear(ctx.db, 'certificado', chave, mais(T0, 10 * 60_000), T0)
    expect(disponivel(ctx.db, 'certificado', chave).bloqueadoAte).toBe(longo)

    const maior = mais(T0, 3 * UMA_HORA_MS)
    bloquear(ctx.db, 'certificado', chave, maior, T0)
    expect(disponivel(ctx.db, 'certificado', chave).bloqueadoAte).toBe(maior)
  })

  it('devolverReservas libera a cota manualmente', () => {
    const reserva: ReservaOrcamento = { dimensao: 'empresa', chave: 'empresa-1', n: 1 }
    garantirReservas(ctx.db, [reserva], T0)
    expect(reservarReservas(ctx.db, [reserva], T0)).toEqual({ ok: true })
    expect(disponivel(ctx.db, 'empresa', 'empresa-1').restante).toBe(0)

    devolverReservas(ctx.db, [reserva], T0)
    expect(disponivel(ctx.db, 'empresa', 'empresa-1').restante).toBe(1)
  })

  it('comReservas consome a cota no sucesso e não devolve', async () => {
    const reserva: ReservaOrcamento = { dimensao: 'empresa', chave: 'empresa-2', n: 1 }
    await expect(comReservas(ctx.db, [reserva], T0, async () => 'feito')).resolves.toEqual({
      ok: true,
      valor: 'feito',
    })
    expect(estadoOrcamento(ctx.db, 'empresa', 'empresa-2')?.contagem).toBe(1)
  })

  it('comReservas não executa fn quando a reserva falha', async () => {
    const reserva: ReservaOrcamento = { dimensao: 'empresa', chave: 'empresa-3', n: 1 }
    expect((await comReservas(ctx.db, [reserva], T0, async () => 'primeiro')).ok).toBe(true)

    let executou = false
    const segunda = await comReservas(ctx.db, [reserva], T0, async () => {
      executou = true
      return 'segundo'
    })
    expect(segunda).toEqual({ ok: false, retryAt: mais(T0, UMA_HORA_MS), motivo: 'limite' })
    expect(executou).toBe(false)
  })

  it('comReservas mantém a reserva consumida quando fn lança', async () => {
    const reserva: ReservaOrcamento = { dimensao: 'certificado', chave: 'cert-9', n: 1 }
    await expect(
      comReservas(ctx.db, [reserva], T0, async () => {
        throw new Error('falha externa')
      }),
    ).rejects.toThrow('falha externa')
    // A cota não volta sozinha: quem chamou decide entre devolver ou bloquear.
    expect(estadoOrcamento(ctx.db, 'certificado', 'cert-9')?.contagem).toBe(1)
  })
})

describe('lease durável com fencing (fundação do governador)', () => {
  const dimensao = 'certificado' as const
  const chave = 'cert-lease-1'
  const ttlMs = 60_000

  it('aquisição é exclusiva e o segundo dono é negado', () => {
    const primeira = adquirir(ctx.db, { dimensao, chave, dono: 'lane-a', agoraIso: T0, ttlMs })
    if (!primeira.ok) throw new Error('primeiro lease deveria ser concedido')
    expect(primeira.token).toBe(1)

    expect(adquirir(ctx.db, { dimensao, chave, dono: 'lane-b', agoraIso: T0, ttlMs })).toEqual({
      ok: false,
      motivo: 'ocupado',
      dono: 'lane-a',
      expiresEm: primeira.expiresEm,
    })
  })

  it('expira por TTL e o fencing token sempre cresce', () => {
    const tokens: number[] = []
    for (let rodada = 0; rodada < 4; rodada++) {
      const agoraIso = mais(T0, rodada * (ttlMs + 1_000))
      const resultado = adquirir(ctx.db, {
        dimensao,
        chave,
        dono: `lane-${rodada}`,
        agoraIso,
        ttlMs,
      })
      if (!resultado.ok) throw new Error(`lease deveria estar livre na rodada ${rodada}`)
      tokens.push(resultado.token)
    }
    // Monotônico mesmo após expirar e trocar de dono: token nunca é reutilizado.
    expect(tokens).toEqual([1, 2, 3, 4])
  })

  it('validar respeita TTL e token vigente', () => {
    const adquirido = adquirir(ctx.db, { dimensao, chave, dono: 'lane-a', agoraIso: T0, ttlMs })
    if (!adquirido.ok) throw new Error('lease deveria ser concedido')

    expect(
      validar(ctx.db, { dimensao, chave, dono: 'lane-a', token: adquirido.token, agoraIso: T0 }),
    ).toBe(true)
    expect(
      validar(ctx.db, {
        dimensao,
        chave,
        dono: 'lane-a',
        token: adquirido.token,
        agoraIso: mais(T0, ttlMs + 1),
      }),
    ).toBe(false)
  })

  it('renovação exige dono e token vigentes', () => {
    const adquirido = adquirir(ctx.db, { dimensao, chave, dono: 'lane-a', agoraIso: T0, ttlMs })
    if (!adquirido.ok) throw new Error('lease deveria ser concedido')

    expect(
      renovar(ctx.db, {
        dimensao,
        chave,
        dono: 'lane-a',
        token: adquirido.token + 1,
        agoraIso: T0,
        ttlMs,
      }),
    ).toBe(false)
    expect(
      renovar(ctx.db, {
        dimensao,
        chave,
        dono: 'lane-b',
        token: adquirido.token,
        agoraIso: T0,
        ttlMs,
      }),
    ).toBe(false)
    expect(
      renovar(ctx.db, {
        dimensao,
        chave,
        dono: 'lane-a',
        token: adquirido.token,
        agoraIso: T0,
        ttlMs,
      }),
    ).toBe(true)
  })

  it('liberação exige dono e token', () => {
    const adquirido = adquirir(ctx.db, { dimensao, chave, dono: 'lane-a', agoraIso: T0, ttlMs })
    if (!adquirido.ok) throw new Error('lease deveria ser concedido')

    liberar(ctx.db, { dimensao, chave, dono: 'lane-b', token: adquirido.token })
    expect(estadoLease(ctx.db, dimensao, chave)).not.toBeNull()

    liberar(ctx.db, { dimensao, chave, dono: 'lane-a', token: adquirido.token + 1 })
    expect(estadoLease(ctx.db, dimensao, chave)).not.toBeNull()

    liberar(ctx.db, { dimensao, chave, dono: 'lane-a', token: adquirido.token })
    expect(estadoLease(ctx.db, dimensao, chave)).toBeNull()
  })
})
