import { describe, expect, it } from 'vitest'
import {
  detectarTransicoes,
  ROTULO_FASE,
  rotuloFase,
  type LinhaObservada,
} from '../../src/lib/dfe-transicoes'

const AGORA = Date.parse('2026-12-22T12:00:00.000Z')
const CHAVE = '35261112345678000199550030000012341000012340'

function linha(patch: Partial<LinhaObservada> = {}): LinhaObservada {
  return {
    id: 'a',
    chaveAcesso: CHAVE,
    status: 'COLETANDO',
    fase: 'na-fila',
    identificacao: 'NF-e 1234',
    ...patch,
  }
}

function mapa(...linhas: LinhaObservada[]): Map<string, LinhaObservada> {
  return new Map(linhas.map((item) => [item.id, item]))
}

describe('detectarTransicoes', () => {
  it('primeira observação não gera transição', () => {
    const { proximo, transicoes } = detectarTransicoes(new Map(), [linha()], AGORA)
    expect(transicoes).toEqual([])
    expect(proximo.get('a')?.fase).toBe('na-fila')
  })

  it('sair da fila para consulta e download é avanço', () => {
    const consulta = detectarTransicoes(mapa(linha()), [linha({ fase: 'consultando' })], AGORA)
    expect(consulta.transicoes).toEqual([
      expect.objectContaining({ tipo: 'avancou', de: 'Na fila', para: 'Consultando SEFAZ' }),
    ])
    const download = detectarTransicoes(
      mapa(linha({ fase: 'consultando' })),
      [linha({ fase: 'baixando' })],
      AGORA,
    )
    expect(download.transicoes[0]?.tipo).toBe('avancou')
  })

  it('chegar em XML recebido é uma baixada, inclusive pelo status COMPLETO', () => {
    const porFase = detectarTransicoes(
      mapa(linha({ fase: 'baixando' })),
      [linha({ fase: 'concluido' })],
      AGORA,
    )
    expect(porFase.transicoes[0]).toMatchObject({ tipo: 'baixada', para: 'XML recebido' })

    const porStatus = detectarTransicoes(
      mapa(linha({ fase: null, status: 'COLETANDO' })),
      [linha({ fase: null, status: 'COMPLETO' })],
      AGORA,
    )
    expect(porStatus.transicoes[0]).toMatchObject({
      tipo: 'baixada',
      identificacao: 'NF-e 1234',
    })
  })

  it('estacionar e retomar são distinguidos de avanço', () => {
    const parou = detectarTransicoes(
      mapa(linha({ fase: 'baixando' })),
      [linha({ fase: 'bloqueado' })],
      AGORA,
    )
    expect(parou.transicoes[0]?.tipo).toBe('estacionou')
    const voltou = detectarTransicoes(
      mapa(linha({ fase: 'bloqueado' })),
      [linha({ fase: 'consultando' })],
      AGORA,
    )
    expect(voltou.transicoes[0]?.tipo).toBe('retomou')
  })

  it('sem mudança não gera transição e linha removida sai do mapa', () => {
    const igual = detectarTransicoes(mapa(linha()), [linha()], AGORA)
    expect(igual.transicoes).toEqual([])
    const vazia = detectarTransicoes(mapa(linha(), linha({ id: 'b' })), [linha()], AGORA)
    expect(vazia.proximo.has('b')).toBe(false)
  })
})

describe('rótulos de fase', () => {
  it('têm uma entrada por fase conhecida', () => {
    expect(Object.keys(ROTULO_FASE).sort()).toEqual(
      [
        'aguardando',
        'baixando',
        'bloqueado',
        'concluido',
        'consultando',
        'erro',
        'na-fila',
        'sem-acesso',
      ].sort(),
    )
    expect(rotuloFase('baixando')).toBe('Baixando XML')
    expect(rotuloFase(null)).toBeNull()
  })
})
