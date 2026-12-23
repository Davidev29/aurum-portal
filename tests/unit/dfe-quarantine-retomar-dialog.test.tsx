// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  retomar: vi.fn(),
}))

vi.mock('@/lib/dfe-queries', () => ({
  useDfeQuarantineRetomar: () => ({ mutateAsync: mocks.retomar, isPending: false }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { DfeQuarantineRetomarDialog } from '@/components/dfe/dfe-quarantine-retomar-dialog'
import type { DfeQuarantineItemView } from '@/lib/dfe-queries'

const ITEM: DfeQuarantineItemView = {
  id: 'q1',
  companyId: 'c1',
  companyName: 'ALFA',
  cnpjConsulta: '11222333000181',
  service: 'nfe',
  ambiente: 'producao',
  nsu: '42',
  chaveAcesso: '35261112345678000199550030000012341000012340',
  reasonCode: 'XML_INVALIDO',
  reasonMessage: 'XML rejeitado na validação',
  status: 'open',
  attemptCount: 2,
  createdAt: '2026-12-22T12:00:00.000Z',
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function preencherEConfirmar() {
  fireEvent.change(screen.getByLabelText('Quem está retomando'), {
    target: { value: 'ana' },
  })
  fireEvent.change(screen.getByLabelText('Motivo'), {
    target: { value: 'XML corrigido' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Retomar' }))
}

describe('DfeQuarantineRetomarDialog', () => {
  it('falha mantém a quarentena aberta e mostra o motivo', async () => {
    mocks.retomar.mockResolvedValue({
      ok: false,
      motivo: 'xml_ausente_no_disco',
      documentId: null,
      evento: false,
      quarentenaResolvida: false,
      status: 'open',
    })
    render(<DfeQuarantineRetomarDialog item={ITEM} open onOpenChange={() => {}} />)
    preencherEConfirmar()
    await waitFor(() =>
      expect(mocks.retomar).toHaveBeenCalledWith({
        id: 'q1',
        ator: 'ana',
        motivo: 'XML corrigido',
        confirmado: true,
      }),
    )
    expect(await screen.findByText(/A quarentena continua aberta/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retomar' })).toBeTruthy()
  })

  it('sucesso mostra a resolução e não deixa retomar de novo', async () => {
    mocks.retomar.mockResolvedValue({
      ok: true,
      motivo: null,
      documentId: 'doc-1',
      evento: false,
      quarentenaResolvida: true,
      status: 'resolved',
    })
    render(<DfeQuarantineRetomarDialog item={ITEM} open onOpenChange={() => {}} />)
    preencherEConfirmar()
    expect(await screen.findByText(/Quarentena resolvida/)).toBeTruthy()
    const botao = screen.getByRole('button', { name: 'Resolvida' }) as HTMLButtonElement
    expect(botao.disabled).toBe(true)
  })
})
