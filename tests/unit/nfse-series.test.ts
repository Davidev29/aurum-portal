import { describe, expect, it } from 'vitest'
import {
  FAIXAS_SERIE_DPS,
  SERIE_PADRAO_API,
  erroSerieForaDaFaixa,
  faixaDeSerie,
  formatarSerie,
  isSerieApi,
} from '@shared/nfse-series'
import { validateNDps, validateSerie } from '../../electron/main/nfse/domain/numbering-policy'

/**
 * Faixas oficiais de série da DPS — Anexo I v1.01 + FAQ v1.3 tema 18.
 * Fora da faixa do canal → rejeição E0010 no portal.
 */
describe('nfse-series — faixas oficiais por canal', () => {
  it('tem as 4 faixas oficiais sem sobreposição', () => {
    expect(FAIXAS_SERIE_DPS.map((f) => f.canal)).toEqual(['api', 'movel', 'web', 'transcricao'])
    expect(FAIXAS_SERIE_DPS[0]).toMatchObject({ inicio: 1, fim: 49999 })
    expect(FAIXAS_SERIE_DPS[1]).toMatchObject({ inicio: 50000, fim: 69999 })
    expect(FAIXAS_SERIE_DPS[2]).toMatchObject({ inicio: 70000, fim: 79999 })
    expect(FAIXAS_SERIE_DPS[3]).toMatchObject({ inicio: 80000, fim: 89999 })
    expect(SERIE_PADRAO_API).toBe('00001')
  })

  it('classifica cada faixa no canal certo', () => {
    expect(faixaDeSerie('00001')?.canal).toBe('api')
    expect(faixaDeSerie('49999')?.canal).toBe('api')
    expect(faixaDeSerie('50000')?.canal).toBe('movel')
    expect(faixaDeSerie('69999')?.canal).toBe('movel')
    expect(faixaDeSerie('70000')?.canal).toBe('web')
    expect(faixaDeSerie('79999')?.canal).toBe('web')
    expect(faixaDeSerie('80000')?.canal).toBe('transcricao')
    expect(faixaDeSerie('89999')?.canal).toBe('transcricao')
    expect(faixaDeSerie('90000')).toBeNull()
    expect(faixaDeSerie('00000')).toBeNull()
  })

  it('isSerieApi só aceita a faixa 00001–49999', () => {
    expect(isSerieApi('00001')).toBe(true)
    expect(isSerieApi('12345')).toBe(true)
    expect(isSerieApi('49999')).toBe(true)
    expect(isSerieApi('50000')).toBe(false)
    expect(isSerieApi('70000')).toBe(false)
    expect(isSerieApi('80000')).toBe(false)
    expect(isSerieApi('90000')).toBe(false)
    expect(isSerieApi('abc')).toBe(false)
  })

  it('mensagem de erro cita E0010 e orienta a faixa da API', () => {
    const msg = erroSerieForaDaFaixa('70000')
    expect(msg).toMatch(/E0010/)
    expect(msg).toMatch(/00001–49999/)
    expect(msg).toMatch(/web/i)
    expect(erroSerieForaDaFaixa('90000')).toMatch(/E0010/)
  })

  it('formatarSerie normaliza para 5 dígitos', () => {
    expect(formatarSerie('1')).toBe('00001')
    expect(formatarSerie('  123 ')).toBe('00123')
    expect(formatarSerie(49999)).toBe('49999')
  })
})

describe('numbering-policy — validateSerie fail-closed na faixa API', () => {
  it('aceita a faixa da API', () => {
    expect(() => validateSerie('00001')).not.toThrow()
    expect(() => validateSerie('49999')).not.toThrow()
  })

  it.each([
    ['50000', 'vel'],
    ['70000', 'eb'],
    ['80000', 'ranscri'],
    ['90000', '89999'],
    ['00000', '89999'],
  ])('rejeita %s com mensagem E0010', (serie) => {
    expect(() => validateSerie(serie)).toThrow(/E0010/)
  })

  it('rejeita formato inválido', () => {
    expect(() => validateSerie('abc')).toThrow(/5 digitos/)
    expect(() => validateSerie('1234')).toThrow(/5 digitos/)
    expect(() => validateSerie('123456')).toThrow(/5 digitos/)
  })

  it('nDPS segue sem faixa (só formato e unicidade)', () => {
    expect(() => validateNDps(1)).not.toThrow()
    expect(() => validateNDps(0)).toThrow()
  })
})
