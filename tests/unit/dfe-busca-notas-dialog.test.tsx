// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/queries', () => ({
  useClients: () => ({
    data: [
      { id: 'company-a', name: 'ALPHA LTDA', document: '11222333000181', uf: 'CE' },
      { id: 'company-b', name: 'BETA LTDA', document: '12345678000195', uf: 'SP' },
    ],
  }),
  useSettings: () => ({ data: { nfseModuleEnabled: true } }),
}))

import { DfeBuscaNotasDialog } from '../../src/components/dfe/dfe-busca-notas-dialog'

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  Element.prototype.scrollIntoView = vi.fn()
  // Radix usa Pointer Events que o jsdom não implementa por completo.
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(cleanup)

describe('DfeBuscaNotasDialog — empresa, documentos e período', () => {
  it('envia a empresa escolhida, os modelos marcados e o período', () => {
    const onConfirm = vi.fn()
    render(
      <DfeBuscaNotasDialog
        open
        initialCompanyId="company-a"
        onOpenChange={() => {}}
        onConfirm={onConfirm}
      />,
    )

    // Empresa herdada da página.
    expect(screen.getByText(/ALPHA LTDA/)).toBeTruthy()

    // Desmarca CT-e e as duas saídas (NF-e de entrada e NFS-e continuam marcados).
    fireEvent.click(screen.getByRole('checkbox', { name: /Distribuição CT-e/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /SIGA · NF-e/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /SIGA · NFC-e/ }))

    // Escolhe período e informa as competências.
    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2025-01' } })
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-06' } })

    fireEvent.click(screen.getByRole('button', { name: /Baixar notas/ }))

    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith({
      companyId: 'company-a',
      modelos: ['nfe', 'nfse'],
      periodo: { from: '2025-01', to: '2026-06' },
    })
  })

  it('empresa de outra UF desabilita a saída SIGA', () => {
    render(
      <DfeBuscaNotasDialog
        open
        initialCompanyId="company-b"
        onOpenChange={() => {}}
        onConfirm={() => {}}
      />,
    )
    const saidaNfe = screen.getByRole('checkbox', { name: /SIGA · NF-e/ }) as HTMLInputElement
    const saidaNfce = screen.getByRole('checkbox', { name: /SIGA · NFC-e/ }) as HTMLInputElement
    expect(saidaNfe.disabled).toBe(true)
    expect(saidaNfce.disabled).toBe(true)
    expect(screen.getAllByText(/Indisponível: a empresa selecionada não é do Ceará/).length).toBe(2)
  })

  it('valida período invertido e modelo vazio sem disparar a busca', () => {
    const onConfirm = vi.fn()
    render(<DfeBuscaNotasDialog open onOpenChange={() => {}} onConfirm={onConfirm} />)

    fireEvent.click(screen.getByRole('button', { name: /Período/ }))
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-06' } })
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-01' } })
    fireEvent.click(screen.getByRole('button', { name: /Baixar notas/ }))
    expect(screen.getByRole('alert').textContent).toMatch(/não pode ser maior/)
    expect(onConfirm).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-01' } })
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-06' } })
    for (const label of [
      /Distribuição DF-e/,
      /Distribuição CT-e/,
      /NFS-e/,
      /SIGA · NF-e/,
      /SIGA · NFC-e/,
    ]) {
      fireEvent.click(screen.getByRole('checkbox', { name: label }))
    }
    fireEvent.click(screen.getByRole('button', { name: /Baixar notas/ }))
    expect(screen.getByRole('alert').textContent).toMatch(/pelo menos um tipo/)
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
