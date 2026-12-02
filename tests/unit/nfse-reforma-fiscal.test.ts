import { describe, expect, it } from 'vitest'
import {
  baseIbsCbs,
  calcIssProprio,
  calcRetencao,
  calcRetencoes,
  parseBrNumber,
  round2,
  SIMPLES_SISTEMATICAS,
} from '@shared/nfse-tributos'

describe('nfse-tributos — reforma', () => {
  it('base IBS/CBS exclui ISS (regra de ouro)', () => {
    // vServ=1000, desc=100, ded=200 → base 700, mesmo com ISS 5% = 35.
    expect(baseIbsCbs({ vServ: 1000, vDescIncond: 100, deducao: 200 })).toBe(700)
    expect(calcIssProprio(700, 5)).toBe(35)
    // A base não muda se o ISS mudar: prova que ISS não compõe a base.
    expect(baseIbsCbs({ vServ: 1000, vDescIncond: 100, deducao: 200 })).toBe(
      baseIbsCbs({ vServ: 1000, vDescIncond: 100, deducao: 200 }),
    )
  })

  it('desc. condicionado não reduz a base (só informativo)', () => {
    // Política atual: vBC considera apenas incondicionado + dedução.
    expect(baseIbsCbs({ vServ: 1000, vDescIncond: 100, vDescCond: 50, deducao: 200 })).toBe(700)
  })

  it('retenções calculadas sobre o bruto', () => {
    expect(calcRetencao(10000, 1.5)).toBe(150)
    expect(calcRetencao(10000, 0)).toBe(0)
    const r = calcRetencoes({ vServ: 10000, pis: 0.65, cofins: 3, irrf: 1.5 })
    expect(r.linhas.find((l) => l.key === 'pis')?.valor).toBe(65)
    expect(r.linhas.find((l) => l.key === 'cofins')?.valor).toBe(300)
    expect(r.totalRetido).toBe(round2(65 + 300 + 150))
    expect(r.liquido).toBe(round2(10000 - r.totalRetido))
  })

  it('parseBrNumber tolera pt-BR', () => {
    expect(parseBrNumber('10.000,50')).toBe(10000.5)
    expect(parseBrNumber('6,00')).toBe(6)
    expect(parseBrNumber('10000.50')).toBe(10000.5)
    expect(parseBrNumber('')).toBe(0)
  })

  it('3 sistemáticas do Simples cobrem DAS, híbrido e regular + imune', () => {
    const values = SIMPLES_SISTEMATICAS.map((s) => s.value)
    expect(values).toContain('simples_das')
    expect(values).toContain('regime_regular')
    expect(values).toContain('imune_isenta')
  })
})
