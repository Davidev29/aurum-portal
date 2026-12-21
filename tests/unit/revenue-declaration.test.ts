import { describe, expect, it } from 'vitest'
import {
  detectRetificadora,
  extractPaRevenue,
  parseCompetenceToken,
  parseCurrencyCentavos,
  parseRevenueBlocks,
} from '../../shared/revenue-declaration'

/** Centavos → "1.234,56" (independente de ICU/locale). */
function brl(cents: number): string {
  const reais = Math.trunc(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const centavos = String(cents % 100).padStart(2, '0')
  return `${reais},${centavos}`
}

/** Sequência contínua de competências AAAA-MM. */
function monthSequence(startYear: number, startMonth: number, count: number): string[] {
  const out: string[] = []
  for (let index = 0; index < count; index++) {
    const total = startMonth - 1 + index
    const year = startYear + Math.floor(total / 12)
    const month = (total % 12) + 1
    out.push(`${year}-${String(month).padStart(2, '0')}`)
  }
  return out
}

/** AAAA-MM → MM/AAAA (como aparece nas declarações). */
function competenceToBr(competence: string): string {
  const [year = '', month = ''] = competence.split('-')
  return `${month}/${year}`
}

describe('parseCurrencyCentavos (moeda pt-BR)', () => {
  it('converte formatos com separador de milhar e vírgula decimal', () => {
    expect(parseCurrencyCentavos('R$ 1.234,56')).toBe(123456)
    expect(parseCurrencyCentavos('1234,5')).toBe(123450)
    expect(parseCurrencyCentavos('1.234')).toBe(123400)
    expect(parseCurrencyCentavos('1.234,5')).toBe(123450)
    expect(parseCurrencyCentavos('0')).toBe(0)
  })

  it('recusa vazio, texto, negativos e mais de 2 casas decimais', () => {
    expect(parseCurrencyCentavos('')).toBeNull()
    expect(parseCurrencyCentavos('   ')).toBeNull()
    expect(parseCurrencyCentavos('abc')).toBeNull()
    expect(parseCurrencyCentavos('-1.234,56')).toBeNull()
    expect(parseCurrencyCentavos('1.234,567')).toBeNull()
    expect(parseCurrencyCentavos('1,234')).toBeNull()
  })

  it('não confunde CNPJ nem competência com valor', () => {
    expect(parseCurrencyCentavos('11.222.333/0001-81')).toBeNull()
    expect(parseCurrencyCentavos('11222333000181')).toBeNull()
    expect(parseCurrencyCentavos('01/2026')).toBeNull()
    expect(parseCurrencyCentavos('2026-01')).toBeNull()
  })
})

describe('parseCompetenceToken (competência)', () => {
  it('aceita os formatos numéricos e o mês abreviado pt-BR', () => {
    expect(parseCompetenceToken('01/2026')).toBe('2026-01')
    expect(parseCompetenceToken('2026-01')).toBe('2026-01')
    expect(parseCompetenceToken('01.2026')).toBe('2026-01')
    expect(parseCompetenceToken('01-2026')).toBe('2026-01')
    expect(parseCompetenceToken('JAN/2026')).toBe('2026-01')
    expect(parseCompetenceToken('jan 2026')).toBe('2026-01')
    expect(parseCompetenceToken('fev.2026')).toBe('2026-02')
  })

  it('recusa mês fora de 1..12, ano fora da faixa e lixo', () => {
    expect(parseCompetenceToken('13/2026')).toBeNull()
    expect(parseCompetenceToken('2026-13')).toBeNull()
    expect(parseCompetenceToken('1899-01')).toBeNull()
    expect(parseCompetenceToken('')).toBeNull()
    expect(parseCompetenceToken('11.222.333/0001-81')).toBeNull()
  })
})

describe('parseRevenueBlocks', () => {
  it('lê 24 meses contínuos do PGDAS sem diagnóstico espúrio', () => {
    const competences = monthSequence(2024, 1, 24)
    const values = competences.map((_, index) => (index + 1) * 10_000)
    const lines = [
      'RECEITA BRUTA',
      ...competences.map(
        (competence, index) => `${competenceToBr(competence)} ${brl(values[index] ?? 0)}`,
      ),
    ]

    const result = parseRevenueBlocks(lines)

    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0]?.months).toHaveLength(24)
    expect(result.months).toHaveLength(24)
    expect(result.diagnostics).toEqual([])
    expect(result.maxMonth).toEqual({ competence: '2025-12', valueCentavos: 240_000 })
    expect(result.minMonth).toEqual({ competence: '2024-01', valueCentavos: 10_000 })
    expect(result.blocks[0]?.maxMonth).toEqual(result.maxMonth)
    expect(result.blocks[0]?.minMonth).toEqual(result.minMonth)
  })

  it('lê bloco de um mês (ECF) e vários meses na mesma linha', () => {
    const single = parseRevenueBlocks(['Receita total: 03/2025 5.000,00'])
    expect(single.blocks).toHaveLength(1)
    expect(single.months).toEqual([{ competence: '2025-03', valueCentavos: 500_000 }])
    expect(single.maxMonth).toEqual({ competence: '2025-03', valueCentavos: 500_000 })
    expect(single.minMonth).toBeNull()

    const many = parseRevenueBlocks([
      'Faturamento 01/2025 1.000,00 02/2025 2.000,00 03/2025 3.000,00',
    ])
    expect(many.months).toEqual([
      { competence: '2025-01', valueCentavos: 100_000 },
      { competence: '2025-02', valueCentavos: 200_000 },
      { competence: '2025-03', valueCentavos: 300_000 },
    ])
  })

  it('aceita valor antes da competência quando não há valor depois', () => {
    const result = parseRevenueBlocks(['Receita bruta', '1.000,00 01/2025'])
    expect(result.months).toEqual([{ competence: '2025-01', valueCentavos: 100_000 }])
  })

  it('mantém o maior valor do mês duplicado e diagnostica', () => {
    const result = parseRevenueBlocks(['Receita bruta', '01/2025 1.000,00', '01/2025 2.500,00'])

    expect(result.blocks[0]?.months).toEqual([{ competence: '2025-01', valueCentavos: 250_000 }])
    expect(result.diagnostics).toContain('mes-duplicado:2025-01')
    expect(result.diagnostics).not.toContain('competencia-em-blocos-diferentes:2025-01')
  })

  it('consolida entre blocos pelo maior valor e diagnostica a repetição', () => {
    const result = parseRevenueBlocks([
      'Receita bruta',
      '01/2025 1.000,00',
      'Faturamento',
      '01/2025 1.500,00',
    ])

    expect(result.blocks).toHaveLength(2)
    expect(result.months).toEqual([{ competence: '2025-01', valueCentavos: 150_000 }])
    expect(result.diagnostics).toContain('competencia-em-blocos-diferentes:2025-01')
  })

  it('soma mercado interno e externo da mesma competência (PGDAS)', () => {
    const result = parseRevenueBlocks([
      '2.2. Receitas Brutas Anteriores (R$)',
      '2.2.1 Mercado Interno',
      '11/2025 0,00 12/2025 25.930,00',
      '2.2.2 Mercado Externo',
      '11/2025 0,00 12/2025 5.000,00',
      '2.3. Folha de Salários Anteriores (R$)',
      '11/2025 1.000,00 12/2025 2.000,00',
    ])

    expect(result.months).toEqual([
      { competence: '2025-11', valueCentavos: 0 },
      { competence: '2025-12', valueCentavos: 3_093_000 },
    ])
    expect(result.diagnostics).toContain('soma-mercado-interno-externo:2025-12')
    // Folha de salários não é faturamento.
    expect(result.months).toHaveLength(2)
  })

  it('detecta retificadora e a competência declarada', () => {
    const result = parseRevenueBlocks([
      'Declaração retificadora',
      'Competência: 03/2025',
      'Receita bruta',
      '03/2025 1.000,00',
    ])

    expect(result.retificadora).toBe(true)
    expect(result.declaredCompetence).toBe('2025-03')
    expect(detectRetificadora('RETIFICAÇÃO de PGDAS')).toBe(true)
    expect(detectRetificadora('declaração original')).toBe(false)
  })

  it('ignora tributos/encerramento e não deixa CNPJ virar valor', () => {
    const result = parseRevenueBlocks([
      'Receita bruta',
      '01/2025 1.000,00',
      'Imposto devido 200,00',
      '02/2025 2.000,00',
      'Declaração encerrada',
      '03/2025 3.000,00',
    ])
    expect(result.months).toEqual([{ competence: '2025-01', valueCentavos: 100_000 }])

    const withCnpj = parseRevenueBlocks(['Receita bruta', '01/2025 11.222.333/0001-81'])
    expect(withCnpj.months).toEqual([])
    expect(withCnpj.blocks).toEqual([])
    expect(withCnpj.diagnostics).toContain('linha-sem-valor:2')
  })

  it('diagnostica competência inválida sem inventar mês', () => {
    const result = parseRevenueBlocks(['Receita bruta', '13/2025 1.000,00'])

    expect(result.months).toEqual([])
    expect(result.diagnostics).toContain('competencia-invalida:13/2025')
    expect(result.diagnostics).toContain('linha-sem-competencia:2')
  })

  it('desempata max pela competência mais recente e min pela mais antiga', () => {
    const result = parseRevenueBlocks(['Receita bruta', '01/2025 1.000,00', '02/2025 1.000,00'])

    expect(result.maxMonth).toEqual({ competence: '2025-02', valueCentavos: 100_000 })
    expect(result.minMonth).toEqual({ competence: '2025-01', valueCentavos: 100_000 })
  })

  it('aceita ponto decimal da extração e separador de milhar misto', () => {
    expect(parseCurrencyCentavos('76.229.38')).toBe(7_622_938)
    expect(parseCurrencyCentavos('1,284.81')).toBe(128_481)
    expect(parseCurrencyCentavos('R$ 9.419.42')).toBe(941_942)
    expect(parseCurrencyCentavos('1.234.567')).toBe(123_456_700)
  })

  it('lê o faturamento do PA quando o mês da declaração não está no bloco', () => {
    const lines = [
      'Período de Apuração: 11/2026',
      'Receita Bruta do PA (RPA) - Competência 76.229.38',
      'Receita Bruta acumulada nos meses anteriores do PA (R$12) 978.226,42',
    ]
    expect(extractPaRevenue(lines, '2026-11')).toMatchObject({
      competence: '2026-11',
      valueCentavos: 7_622_938,
    })
    expect(extractPaRevenue(lines, '2026-11')?.label).toContain('Receita Bruta do PA')
  })

  it('soma mercado interno + externo no total do PA', () => {
    const lines = [
      'Total de Receitas Brutas (R$)',
      'Mercado Interno 76.229,35 Mercado Externo 1.000,00 Total 77.229,35',
    ]
    expect(extractPaRevenue(lines, '2026-11')?.valueCentavos).toBe(7_722_935)
  })

  it('usa a linha Receita do demonstrativo de cálculo', () => {
    const lines = [
      'Período de Apuração: 11/2026',
      'Receita : R$ 76.229.38 - Alíquota Nominal: 16.00% - Alíquota Efetiva: 12.35667%',
    ]
    expect(extractPaRevenue(lines, '2026-11')?.valueCentavos).toBe(7_622_938)
  })

  it('respeita o limite de 240 meses por bloco', () => {
    const competences = monthSequence(2000, 1, 250)
    const lines = [
      'Receita bruta',
      ...competences.map((competence) => `${competenceToBr(competence)} 1.000,00`),
    ]

    const result = parseRevenueBlocks(lines)

    expect(result.blocks[0]?.months).toHaveLength(240)
    expect(result.diagnostics).toContain('limite-de-meses-por-bloco')
  })
})
