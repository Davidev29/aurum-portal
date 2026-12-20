import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DfeDocumentItem } from '../../src/lib/dfe-api'

const CHAVE = '3526011122233300018155001000000123100000123'

const doc: DfeDocumentItem = {
  id: 'doc-1',
  companyId: 'company-1',
  chaveAcesso: CHAVE,
  modelo: '55',
  tipo: 'NF-e',
  nsu: '000000000000123',
  status: 'COMPLETO',
  emitenteCnpj: '11222333000181',
  emitenteNome: 'EMPRESA EMITENTE LTDA',
  destinatarioCnpj: '98765432000188',
  destinatarioNome: 'CLIENTE DESTINATARIO LTDA',
  tomadorCnpj: null,
  tomadorNome: null,
  cfop: '5102',
  numero: '123',
  numeroNota: '123',
  serie: '1',
  companyName: 'EMPRESA EMITENTE LTDA',
  companyCnpj: '11222333000181',
  valorTotal: '100.00',
  dataEmissao: '2026-12-01T10:00:00.000Z',
  xmlPath: null,
  xmlHash: null,
  rawResumoJson: null,
}

// O backend paginado resolve para um envelope ({items,total,baseTotal,...}),
// nunca para um array. Regressão: a tabela lia o envelope como lista e
// renderizava sempre vazia, embora as contagens dissessem o contrário.
const pageEnvelope = {
  items: [doc],
  total: 1,
  totalValueCents: 10_000,
  entradaCount: 0,
  saidaCount: 1,
  baseTotal: 1,
  page: 1,
  pageSize: 15,
  totalPages: 1,
}

vi.mock('../../src/lib/queries', () => ({
  useClients: () => ({ data: [] }),
}))

vi.mock('../../src/lib/dfe-queries', () => ({
  useDfeDocumentsPage: () => ({
    data: pageEnvelope,
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useDfePartyOptions: () => ({ data: undefined }),
  useDfeColetaProgresso: () => ({ data: [] }),
  useDfeColetaCandidato: () => ({ data: null }),
  useDfeDocumentPdf: () => ({ data: undefined }),
  useDfeDocumentXml: () => ({ data: undefined }),
  useDfeDocumentEvents: () => ({ data: undefined }),
}))

vi.mock('../../src/lib/dfe-recovery-queries', () => ({
  useDfeChaveCounts: () => ({ data: undefined }),
}))

import { DfeDocumentsTable, getIsoDateOffset } from '../../src/components/dfe/dfe-documents-table'

describe('DfeDocumentsTable — envelope paginado', () => {
  it('preset Hoje usa o dia fiscal de America/Sao_Paulo, não o fuso da máquina', () => {
    const anterior = process.env.TZ
    try {
      process.env.TZ = 'Pacific/Honolulu'
      const fiscal = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Sao_Paulo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date())
      expect(getIsoDateOffset(0)).toBe(fiscal)
      expect(getIsoDateOffset(-1)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(getIsoDateOffset(-1) < getIsoDateOffset(0)).toBe(true)
    } finally {
      if (anterior === undefined) delete process.env.TZ
      else process.env.TZ = anterior
    }
  })

  it('exibe os itens de data.items (não trata o envelope como array)', () => {
    const html = renderToStaticMarkup(<DfeDocumentsTable companyId="all" enabled />)
    expect(html).toContain(CHAVE)
    expect(html).toContain('CLIENTE DESTINATARIO LTDA')
    expect(html).not.toContain('Nenhum documento fiscal localizado')
    expect(html).not.toContain('Nenhum documento corresponde aos filtros')
  })
})
