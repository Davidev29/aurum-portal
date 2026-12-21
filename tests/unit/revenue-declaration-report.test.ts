import { describe, expect, it } from 'vitest'
import { DEFAULT_OFFICE_PROFILE } from '../../shared/settings'
import { DEFAULT_LETTERHEAD } from '../../shared/letterhead'
import { generateRevenueDeclaration } from '../../src/lib/pdf/revenue-declaration'
import type { Client } from '../../shared/types'

const CLIENT: Client = {
  id: 'c1',
  type: 'PJ',
  name: 'Acme Comercio Ltda',
  document: '11222333000181',
  email: null,
  phone: null,
  uf: 'CE',
  cep: null,
  logradouro: null,
  numero: null,
  complemento: null,
  bairro: null,
  municipio: 'Fortaleza',
  codigoMunicipioIbge: null,
  notes: null,
  honorariosCents: null,
  tags: [],
  status: 'active',
  consentAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

describe('declaração de faturamento em PDF', () => {
  it('gera o documento com tabela do período e bloco de assinaturas', async () => {
    const result = await generateRevenueDeclaration({
      client: CLIENT,
      periodMonths: ['2026-01', '2026-02'],
      periodLabel: '01.2026 a 02.2026',
      months: [
        {
          competence: '2026-01',
          source: 'pgdas',
          sourceLabel: 'PGDAS-D',
          valueCentavos: 100_000,
          previousValueCentavos: null,
          deltaCentavos: 100_000,
          retificadora: false,
          documentFileId: null,
          updatedAt: '2026-02-01T10:00:00.000Z',
        },
      ],
      settings: {
        office: {
          ...DEFAULT_OFFICE_PROFILE,
          legalName: 'Escritorio Contabil Ltda',
          city: 'Fortaleza',
          state: 'CE',
          accountantName: 'Maria Contadora',
          accountantCrc: 'CE-012345/O',
        },
        letterhead: DEFAULT_LETTERHEAD,
      },
      generatedAt: new Date(Date.UTC(2026, 11, 21, 12)),
    })
    expect(result.bytes.length).toBeGreaterThan(1_000)
    expect(result.pageCount).toBeGreaterThanOrEqual(1)
    expect(result.trackingCode).toMatch(/^PV-\d{6}-[A-Z2-9]{8}-\d{2}$/)
  })
})
