// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useBuscaNotasStore } from '../../src/lib/busca-notas-store'
import { BuscaNotasDock } from '../../src/components/dfe/busca-notas-dock'

function seed() {
  useBuscaNotasStore.setState({
    visivel: true,
    executando: false,
    passos: [{ id: 'nfe', label: 'NF-e (55)', status: 'ok', notas: 4 }],
    ordem: ['company-1'],
    empresas: {
      'company-1': {
        companyId: 'company-1',
        nome: 'ALPHA LTDA',
        cnpj: '11222333000181',
        notas: { nfe: 4, cte: 0, nfse: 0, saidaNfe: 0, saidaNfce: 0 },
        atualizadoEm: 1,
      },
    },
    totalNotas: 4,
    erros: 0,
  })
}

afterEach(() => {
  cleanup()
  useBuscaNotasStore.setState({
    visivel: false,
    executando: false,
    passos: [],
    ordem: [],
    empresas: {},
    totalNotas: 0,
    erros: 0,
  })
})

describe('BuscaNotasDock', () => {
  it('começa resumido e expande/recolhe as empresas consultadas', () => {
    seed()
    render(<BuscaNotasDock />)

    const toggle = screen.getByRole('button', { name: 'Expandir empresas consultadas' })
    const lista = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(lista.getAttribute('aria-hidden')).toBe('true')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(lista.getAttribute('aria-hidden')).toBe('false')
    expect(screen.getByText('ALPHA LTDA')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Recolher empresas consultadas' }))
    expect(lista.getAttribute('aria-hidden')).toBe('true')
  })
})
