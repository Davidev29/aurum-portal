// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/queries', () => ({
  useClients: () => ({
    data: [
      { id: 'company-a', name: 'ALPHA LTDA', document: '11222333000181' },
      { id: 'company-b', name: 'BETA LTDA', document: '12345678000195' },
    ],
  }),
}))

vi.mock('../../src/lib/dfe-recovery-queries', () => {
  const rows = [
    {
      companyId: 'company-a',
      cnpj: '11222333000181',
      competencia: '2026-11',
      status: 'solicitado',
      requestedAt: '2026-12-10T02:00:00.000Z',
      downloadedAt: null,
      attempts: 1,
      nextRetryAt: null,
      lastError: null,
      lastStep: 'solicitar',
      lastOutcome: 'ok',
      docsCount: 0,
    },
    {
      companyId: 'company-b',
      cnpj: '12345678000195',
      competencia: '2026-10',
      status: 'erro',
      requestedAt: null,
      downloadedAt: null,
      attempts: 5,
      nextRetryAt: null,
      lastError: 'portal indisponível',
      lastStep: 'solicitar',
      lastOutcome: 'erro',
      docsCount: 0,
    },
  ]
  const mutation = () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false })
  return {
    useDfeChaves: () => ({ data: [] }),
    useDfeChaveCounts: () => ({ data: undefined }),
    useDfeChavesEnqueue: mutation,
    useDfeChavesRunNow: mutation,
    useDfeSaidasRunNow: mutation,
    useDfeRecuperarPeriodo: mutation,
    useDfeChaveRetry: mutation,
    useDfeChaveCancel: mutation,
    useDfeSaidaRetryCoverage: mutation,
    useDfeSaidaCoverage: (companyId?: string | null) => ({
      data: companyId ? rows.filter((row) => row.companyId === companyId) : rows,
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
      dataUpdatedAt: Date.parse('2026-12-10T12:00:00.000Z'),
    }),
  }
})

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { DfeRecoveryDialog } from '../../src/components/dfe/dfe-recovery-dialog'

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(cleanup)

describe('DfeRecoveryDialog — fila de emitidas por empresa', () => {
  it('lista todas as empresas por padrão, mostra prazo e filtra ao escolher uma', () => {
    render(<DfeRecoveryDialog open onOpenChange={() => {}} />)

    expect(screen.getByText('Notas emitidas solicitadas (NF-e de saída)')).toBeTruthy()
    expect(screen.getAllByText('ALPHA LTDA').length).toBeGreaterThan(0)
    expect(screen.getAllByText('BETA LTDA').length).toBeGreaterThan(0)
    expect(screen.getByText(/Conclusão estimada:/)).toBeTruthy()
    expect(screen.getByText('Intervenção manual')).toBeTruthy()

    // Ao escolher a empresa, o detalhe por competência aparece e a outra some.
    fireEvent.click(screen.getByRole('button', { name: /ALPHA LTDA/ }))
    expect(screen.getByText('2026-11')).toBeTruthy()
    expect(screen.queryByText('BETA LTDA')).toBeNull()
    expect(screen.getByText('Solicitado')).toBeTruthy()
  })
})
