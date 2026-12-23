// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  controles: vi.fn(),
  pausar: vi.fn(),
  retomar: vi.fn(),
  modo: vi.fn(),
}))

vi.mock('@/lib/dfe-queries', () => ({
  useDfeOrquestradorControles: () => mocks.controles(),
  useDfeOrquestradorPausar: () => ({ mutateAsync: mocks.pausar, isPending: false }),
  useDfeOrquestradorRetomar: () => ({ mutateAsync: mocks.retomar, isPending: false }),
  useDfeOrquestradorDefinirModoEmpresa: () => ({ mutateAsync: mocks.modo, isPending: false }),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { DfeRuntimeControls } from '@/components/dfe/dfe-runtime-controls'

const EM = '2026-12-22T12:00:00.000Z'

function controles(over: Record<string, unknown> = {}) {
  return {
    data: {
      modoAmbiente: 'shadow',
      modoEfetivo: 'on',
      pausaGlobal: null,
      atualizadoEm: EM,
      empresas: [
        {
          companyId: 'c1',
          nome: 'ALFA',
          modoConfigurado: 'on',
          modoEfetivo: 'on',
          pausa: null,
          pausada: false,
        },
        {
          companyId: 'c2',
          nome: 'BETA',
          modoConfigurado: null,
          modoEfetivo: 'shadow',
          pausa: { motivo: 'investigação', ator: 'bia', em: EM },
          pausada: true,
        },
      ],
      ...over,
    },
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

describe('DfeRuntimeControls', () => {
  it('mostra o modo efetivo e as empresas com pausa/modo fixado', () => {
    mocks.controles.mockReturnValue(controles())
    render(<DfeRuntimeControls />)
    expect(screen.getByText('Em operação')).toBeTruthy()
    expect(screen.getByText(/Modo efetivo: Ativo/)).toBeTruthy()
    expect(screen.getAllByText(/BETA/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/pausada/).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Pausar tudo/i })).toBeTruthy()
  })

  it('pausa global exige ator e motivo antes de chamar o canal', async () => {
    mocks.controles.mockReturnValue(controles())
    mocks.pausar.mockResolvedValue(controles().data)
    render(<DfeRuntimeControls />)

    fireEvent.click(screen.getByRole('button', { name: /Pausar tudo/i }))
    expect(screen.getByText('Pausar o orquestrador inteiro')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Quem está agindo'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('Motivo'), {
      target: { value: 'manutenção do portal' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() =>
      expect(mocks.pausar).toHaveBeenCalledWith({
        escopo: 'global',
        companyId: undefined,
        motivo: 'manutenção do portal',
        ator: 'ana',
      }),
    )
  })

  it('com pausa global vigente o botão vira retomada e não pede motivo', async () => {
    mocks.controles.mockReturnValue(
      controles({ pausaGlobal: { motivo: 'parada', ator: 'ana', em: EM }, modoEfetivo: 'off' }),
    )
    mocks.retomar.mockResolvedValue(controles().data)
    render(<DfeRuntimeControls />)

    expect(screen.getByText(/Pausa global por/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Retomar tudo/i }))
    expect(screen.queryByLabelText('Motivo')).toBeNull()
    fireEvent.change(screen.getByLabelText('Quem está agindo'), { target: { value: 'bia' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() =>
      expect(mocks.retomar).toHaveBeenCalledWith(
        expect.objectContaining({ escopo: 'global', ator: 'bia' }),
      ),
    )
  })

  it('modo por empresa envia o override escolhido', async () => {
    mocks.controles.mockReturnValue(controles())
    mocks.modo.mockResolvedValue(controles().data)
    render(<DfeRuntimeControls />)

    fireEvent.change(screen.getByLabelText('Empresa para pausar ou fixar o modo'), {
      target: { value: 'c2' },
    })
    fireEvent.change(screen.getByLabelText('Modo da empresa selecionada'), {
      target: { value: 'on' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar modo' }))
    fireEvent.change(screen.getByLabelText('Quem está agindo'), { target: { value: 'ana' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'piloto' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() =>
      expect(mocks.modo).toHaveBeenCalledWith(
        expect.objectContaining({ companyId: 'c2', modo: 'on', ator: 'ana', motivo: 'piloto' }),
      ),
    )
  })
})
