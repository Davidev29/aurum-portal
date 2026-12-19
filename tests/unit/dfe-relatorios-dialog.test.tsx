// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }))

vi.mock('@/lib/queries', () => ({
  useClients: () => ({
    data: [{ id: 'empresa-1', name: 'ALPHA LTDA', document: '11222333000181' }],
  }),
}))

vi.mock('@/lib/dfe-queries', () => ({
  useDfeRelatorioOpcoes: () => ({
    data: {
      company: { id: 'empresa-1', name: 'ALPHA LTDA', document: '11222333000181', uf: 'CE' },
      periodo: {
        fromDate: '2026-12-01',
        toDate: '2026-12-31',
        dates: [],
        label: '01/12/2026 a 31/12/2026',
      },
      direcao: { entrada: 1, saida: 1, semDirecao: 0, todas: 2 },
      modelos: [
        {
          modelo: '55',
          label: 'NF-e',
          sigla: 'DANFE',
          nome: 'Nota Fiscal Eletrônica',
          documentos: 2,
          entrada: 1,
          saida: 1,
          semDirecao: 0,
          semXml: 1,
          valorCentavos: 30000,
        },
        {
          modelo: '65',
          label: 'NFC-e',
          sigla: 'DANFE NFC-e',
          nome: 'Nota Fiscal de Consumidor Eletrônica',
          documentos: 0,
          entrada: 0,
          saida: 0,
          semDirecao: 0,
          semXml: 0,
          valorCentavos: 0,
        },
      ],
      total: 2,
      semXml: 1,
      valorCentavos: 30000,
      dataMin: '2026-12-02',
      dataMax: '2026-12-10',
      estimativaPaginas: 6,
    },
    isFetching: false,
  }),
  useGerarRelatorioDfe: () => ({ mutate, isPending: false, error: null, reset: vi.fn() }),
}))

vi.mock('@/lib/api', () => ({ errorMessage: (error: unknown) => String(error) }))

import { DfeRelatoriosDialog } from '@/components/dfe/dfe-relatorios-dialog'

beforeEach(() => {
  mutate.mockReset()
  ;(URL as unknown as { createObjectURL?: () => string }).createObjectURL = vi.fn(
    () => 'blob:relatorio',
  )
  ;(URL as unknown as { revokeObjectURL?: () => void }).revokeObjectURL = vi.fn()
})

afterEach(cleanup)

function renderDialog() {
  return render(
    <DfeRelatoriosDialog open onOpenChange={() => undefined} initialCompanyId="empresa-1" />,
  )
}

describe('DfeRelatoriosDialog', () => {
  it('lista os modelos do acervo com contagem e desabilita os vazios', () => {
    renderDialog()
    expect(screen.getByText('Relatório de operações fiscais')).toBeTruthy()
    const nfe = screen.getByRole('button', { name: /NF-e/ })
    const nfce = screen.getByRole('button', { name: /NFC-e/ })
    expect(nfe.getAttribute('aria-pressed')).toBe('true')
    expect(nfce).toHaveProperty('disabled', true)
  })

  it('mostra o resumo vivo e envia o filtro escolhido ao gerar', () => {
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Entradas' }))
    fireEvent.click(screen.getByRole('button', { name: /Gerar relatório/ }))

    expect(mutate).toHaveBeenCalledTimes(1)
    const [input] = mutate.mock.calls[0] as [Record<string, unknown>]
    expect(input.companyId).toBe('empresa-1')
    expect(input.direcao).toBe('ENTRADA')
    // Nenhum modelo desmarcado = todos (semântica do backend).
    expect(input.modelos).toBeNull()
    expect(input.incluirSemXml).toBe(true)
    expect(input.incluirCanceladas).toBe(true)
    expect(input.detalharOperacoes).toBe(true)
    expect(input.incluirGraficos).toBe(true)
    expect(String(input.fromDate)).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('troca para o estado pronto com prévia e ação de salvar', () => {
    mutate.mockImplementation((_input, opts?: { onSuccess?: (data: unknown) => void }) => {
      opts?.onSuccess?.({
        pdfBase64: Buffer.from('PDF de teste').toString('base64'),
        filename: 'Relatorio-Documentos-Fiscais-ALPHA-2026-12.pdf',
        pageCount: 6,
        documentos: 2,
        emitidas: 1,
        recebidas: 1,
        semXml: 1,
        truncado: false,
        omitidos: 0,
        valorCentavos: 30000,
        porModelo: [],
        geradoEm: '2026-12-19T10:00:00.000Z',
        periodoLabel: '01/12/2026 a 31/12/2026',
        direcaoLabel: 'Entradas e saídas',
        modelosLabel: 'Todos os modelos',
      })
    })
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /Gerar relatório/ }))

    expect(screen.getByText('Relatório pronto')).toBeTruthy()
    expect(screen.getByText('6 página(s)')).toBeTruthy()
    expect(screen.getByText('1 sem XML (chave)')).toBeTruthy()
    expect(screen.getByText('Recebidas 1')).toBeTruthy()
    expect(screen.getByText('Emitidas 1')).toBeTruthy()
    expect(screen.getByTitle('Prévia do relatório de operações fiscais')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Salvar PDF/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Gerar outro/ }))
    expect(screen.getByText('Relatório de operações fiscais')).toBeTruthy()
  })
})
