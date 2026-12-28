// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fila: vi.fn(),
  retomar: vi.fn(),
}))

vi.mock('@/lib/dfe-queries', () => ({
  useDfeRequerHumano: () => mocks.fila(),
  useDfeRetomarRequerHumano: () => ({ mutateAsync: mocks.retomar, isPending: false }),
  useDfeabrirPortalCaptchaSvrs: () => ({ mutateAsync: mocks.retomar, isPending: false }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { DfeRequerHumanoSection } from '@/components/dfe/dfe-requer-humano-section'

const EM = '2026-12-22T12:00:00.000Z'

function fila() {
  return {
    data: {
      geradoEm: EM,
      total: 3,
      grupos: [
        {
          companyId: 'c1',
          companyName: 'ALFA',
          portal: 'SEFAZ-CE',
          motivos: ['captcha no portal'],
          total: 3,
          proximaVerificacao: EM,
        },
      ],
    },
    isLoading: false,
    error: null,
    isFetching: false,
  }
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

describe('DfeRequerHumanoSection', () => {
  it('mostra UMA linha por empresa com o total e a legenda, sem prometer resolução', () => {
    mocks.fila.mockReturnValue(fila())
    render(<DfeRequerHumanoSection />)
    expect(screen.getByText('ALFA')).toBeTruthy()
    expect(screen.getAllByText(/SEFAZ-CE/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText(/3 nota/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/1 empresa/)).toBeTruthy()
    expect(screen.getByText('captcha no portal')).toBeTruthy()
    expect(screen.getByText(/saíram da fila automática/)).toBeTruthy()
    expect(screen.getByText(/não é resolvido pelo aplicativo/)).toBeTruthy()
    // Nada é retomado só por abrir a seção.
    expect(mocks.retomar).not.toHaveBeenCalled()
  })

  it('retomada da empresa só acontece após confirmação explícita, sem pedir nome', async () => {
    mocks.fila.mockReturnValue(fila())
    mocks.retomar.mockResolvedValue({ retomados: 3, ignorados: 0 })
    render(<DfeRequerHumanoSection />)

    fireEvent.click(screen.getByRole('button', { name: /Retomar as notas de ALFA/ }))
    expect(screen.getByRole('heading', { name: 'Recolocar na fila' })).toBeTruthy()
    expect(screen.getByText(/NÃO é resolvido automaticamente/)).toBeTruthy()
    expect(screen.queryByLabelText(/Quem está retomando/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Recolocar na fila' }))

    await waitFor(() =>
      expect(mocks.retomar).toHaveBeenCalledWith({
        companyId: 'c1',
        portal: 'SEFAZ-CE',
        confirmado: true,
      }),
    )
  })

  it('o botão global recoloca todas as empresas na fila', async () => {
    mocks.fila.mockReturnValue(fila())
    mocks.retomar.mockResolvedValue({ retomados: 3, ignorados: 0 })
    render(<DfeRequerHumanoSection />)

    fireEvent.click(screen.getByRole('button', { name: /Recolocar todas/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Recolocar na fila' }))

    await waitFor(() => expect(mocks.retomar).toHaveBeenCalledWith({ confirmado: true }))
  })
})
