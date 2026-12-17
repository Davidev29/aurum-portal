// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/lib/queries', () => ({
  useClients: () => ({
    data: [{ id: 'company-a', name: 'ALPHA LTDA', document: '11222333000181' }],
  }),
}))

vi.mock('../../src/lib/dfe-recovery-queries', () => {
  const mutation = () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false })
  return {
    useDfeChaves: () => ({
      data: [
        {
          id: 'job-1',
          companyId: 'company-a',
          cnpj: '11222333000181',
          chaveAcesso: '35261112345678000199550030000012341000012340',
          status: 'pendente',
          origem: 'lote',
          attempts: 0,
          nextRetryAt: null,
          lastError: null,
          cstat: null,
          documentId: null,
          createdAt: '2026-12-10T12:00:00.000Z',
          updatedAt: '2026-12-10T12:00:00.000Z',
        },
      ],
    }),
    useDfeChaveCounts: () => ({
      data: {
        pendentes: 1,
        processando: 0,
        baixados: 0,
        portal: 0,
        naoEncontrados: 0,
        erros: 0,
        cancelados: 0,
        total: 1,
      },
    }),
    useDfeChavesEnqueue: mutation,
    useDfeChavesRunNow: mutation,
    useDfeChaveRetry: mutation,
    useDfeChaveCancel: mutation,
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

describe('DfeRecoveryDialog — recuperação por chave (portal SEFAZ-CE)', () => {
  it('mostra a fila por chave e não exibe mais as seções do DT-e', () => {
    render(<DfeRecoveryDialog open onOpenChange={() => {}} />)

    expect(screen.getByText('Por chave de acesso')).toBeTruthy()
    expect(screen.getByText(/3526/)).toBeTruthy()
    expect(screen.getByText('Na fila')).toBeTruthy()
    expect(screen.getByText('1 na fila')).toBeTruthy()

    // O caminho SIGET/DT-e foi removido da tela.
    expect(screen.queryByText(/Notas emitidas solicitadas/)).toBeNull()
    expect(screen.queryByText(/Por período \(competências\)/)).toBeNull()
    expect(screen.queryByText(/Portal DT-e/)).toBeNull()
  })
})
