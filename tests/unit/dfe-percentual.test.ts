import { describe, expect, it } from 'vitest'
import { percentualDaColeta } from '../../src/lib/dfe-percentual'

describe('percentualDaColeta', () => {
  it('só chega a 100% com o XML arquivado no acervo do cliente', () => {
    expect(percentualDaColeta({ status: 'COMPLETO', arquivado: true })).toMatchObject({
      pct: 100,
      tom: 'sucesso',
      rotulo: 'Arquivada na pasta do cliente',
    })
    expect(percentualDaColeta({ status: 'COMPLETO', arquivado: false }).pct).toBe(90)
    expect(
      percentualDaColeta({ status: 'COMPLETO', arquivado: false, fase: 'concluido' }).pct,
    ).toBe(90)
    // Cancelada com XML obtido: a coleta cumpriu o objetivo.
    expect(percentualDaColeta({ status: 'CANCELADO', arquivado: true }).pct).toBe(100)
  })

  it('acompanha a fase real da fila, do menor para o maior', () => {
    expect(percentualDaColeta({ status: 'COLETANDO', fase: 'na-fila' }).pct).toBe(10)
    expect(percentualDaColeta({ status: 'COLETANDO', fase: 'consultando' }).pct).toBe(30)
    expect(percentualDaColeta({ status: 'COLETANDO', fase: 'baixando' }).pct).toBe(70)
    expect(percentualDaColeta({ status: 'COLETANDO', fase: 'concluido' }).pct).toBe(90)
  })

  it('nunca regride: o estado mais avançado vence', () => {
    expect(percentualDaColeta({ status: 'AGUARDANDO_CIENCIA', fase: 'na-fila' }).pct).toBe(45)
    expect(percentualDaColeta({ status: 'RESUMO', fase: 'consultando' }).pct).toBe(45)
    expect(percentualDaColeta({ status: 'RESUMO', fase: 'baixando' }).pct).toBe(70)
  })

  it('falha e encerramento sem XML são indeterminados, não zero mentiroso', () => {
    expect(percentualDaColeta({ status: 'COLETANDO', fase: 'erro' })).toMatchObject({
      pct: null,
      tom: 'falha',
    })
    expect(percentualDaColeta({ status: 'DENEGADO' })).toMatchObject({ pct: null, tom: 'falha' })
    expect(percentualDaColeta({ status: 'CANCELADO' }).rotulo).toBe('Encerrada sem XML')
  })

  it('sem informação não inventa número', () => {
    expect(percentualDaColeta({ status: 'DESCONHECIDO' })).toMatchObject({
      pct: null,
      tom: 'neutro',
    })
  })
})
