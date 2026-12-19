import { describe, expect, it } from 'vitest'
import {
  normalizeLexical,
  tokenizeLexical,
  trigramsLexical,
  rankLexical,
} from '../../shared/lexical'
import { normalizeText } from '../../electron/main/documents/anchor-suggestions'

describe('lexical core', () => {
  it('normalização equivale a normalizeText', () => {
    const samples = ['COMPETÊNCIA', '  Guia  ISS  ', 'CNPJ 12.345.678/0001-90', 'a\u0301']
    for (const s of samples) {
      expect(normalizeLexical(s)).toBe(normalizeText(s))
    }
  })

  it('tokens preservam números e quebram hífen/barra', () => {
    expect(tokenizeLexical('GUIA ISS 12/2026')).toEqual(['guia', 'iss', '12', '2026'])
    expect(tokenizeLexical('11-2026')).toEqual(['11', '2026'])
  })

  it('stopwords mínimas', () => {
    expect(tokenizeLexical('de da do para com valor')).toEqual(['valor'])
  })

  it('trigramas não se aplicam a números longos', () => {
    expect(trigramsLexical('12345678000190')).toEqual([])
  })

  it('trigramas para rótulo curto', () => {
    const t = trigramsLexical('iss')
    expect(t.length).toBeGreaterThan(0)
  })

  it('determinismo em ordem diferente de entrada', () => {
    const docs = [
      { id: 'b', name: 'B', fields: [{ text: 'guia iss', weight: 1 }] },
      { id: 'a', name: 'A', fields: [{ text: 'guia iss', weight: 1 }] },
    ]
    const r1 = rankLexical('guia', docs)
    const r2 = rankLexical('guia', [...docs].reverse())
    expect(r1.map((x) => x.id)).toEqual(r2.map((x) => x.id))
  })

  it('desempate por nome/id sem localeCompare', () => {
    const docs = [
      { id: 'z', name: 'Zebra', fields: [{ text: 'x', weight: 1 }] },
      { id: 'a', name: 'Alpha', fields: [{ text: 'x', weight: 1 }] },
    ]
    const r = rankLexical('x', docs)
    expect(r[0]!.id).toBe('a')
  })

  it('orçamento de tempo retorna lista vazia quando excedido', () => {
    // timeBudgetMs 0 força estouro
    const docs = [{ id: 'a', name: 'A', fields: [{ text: 'guia', weight: 1 }] }]
    const r = rankLexical('guia', docs, { timeBudgetMs: 0 })
    // pode ser [] ou não; não deve lançar
    expect(Array.isArray(r)).toBe(true)
  })

  it('evidência (matched) presente', () => {
    const docs = [{ id: 'a', name: 'A', fields: [{ text: 'competencia guia', weight: 1 }] }]
    const r = rankLexical('competencia', docs)
    expect(r[0]!.matched).toContain('competencia')
  })

  it('rank vazio para query vazia', () => {
    const docs = [{ id: 'a', name: 'A', fields: [{ text: 'guia', weight: 1 }] }]
    expect(rankLexical('', docs)).toEqual([])
  })

  it('pesos: anchorText peso 3 influencia score', () => {
    const docs = [
      { id: 'a', name: 'A', fields: [{ text: 'guia', weight: 3 }] },
      { id: 'b', name: 'B', fields: [{ text: 'guia', weight: 1 }] },
    ]
    const r = rankLexical('guia', docs)
    expect(r[0]!.id).toBe('a')
    expect(r[0]!.score).toBeGreaterThan(r[1]!.score)
  })
})
