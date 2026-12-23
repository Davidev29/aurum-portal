// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { useAutonomia } = vi.hoisted(() => ({ useAutonomia: vi.fn() }))

vi.mock('@/lib/dfe-queries', () => ({
  useDfeOrquestradorAutonomia: (enabled: boolean) => useAutonomia(enabled),
}))

import { DfeAutonomiaPanel } from '@/components/dfe/dfe-autonomia-panel'

const EM = '2026-12-20T12:00:00.000Z'

function kpi(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    titulo: `KPI ${id}`,
    estado: 'medido',
    valor: 0,
    unidade: 'contagem',
    meta: '0',
    fonte: 'teste',
    motivo: null,
    observacao: null,
    evidencia: ['evidência de teste'],
    amostras: null,
    ...over,
  }
}

const SNAPSHOT = {
  geradoEm: EM,
  modo: 'shadow',
  kpis: [
    kpi('K1', {
      titulo: 'Cobertura de XML',
      estado: 'nao-medido',
      valor: null,
      unidade: null,
      motivo: 'fonte ausente para K1',
    }),
    kpi('K2', {
      titulo: 'Notas saudáveis',
      estado: 'nao-medido',
      valor: null,
      unidade: null,
      motivo: 'fonte ausente para K2',
    }),
    kpi('K3', { titulo: 'Limbo', valor: 2, observacao: '2 casos em limbo' }),
    kpi('K4', { titulo: 'Duplicidade', valor: 0 }),
    kpi('K5', {
      titulo: 'Intervenções humanas',
      estado: 'nao-medido',
      valor: null,
      unidade: null,
      motivo: 'fonte ausente para K5',
    }),
    kpi('K6', {
      titulo: 'MTTR até o XML',
      valor: 1_800_000,
      unidade: 'milissegundos',
      observacao: 'p90 1h',
    }),
    kpi('K7', { titulo: 'Orçamento por dimensão', valor: 0 }),
    kpi('K8', { titulo: 'Bloqueios 429/403', valor: 0 }),
    kpi('K9', { titulo: 'Captcha resolvido', valor: 0 }),
    kpi('K10', {
      titulo: 'Autonomia',
      estado: 'nao-medido',
      valor: null,
      unidade: null,
      motivo: 'soak ausente',
    }),
  ],
  mttr: {
    estado: 'medido',
    janelaDias: 30,
    amostras: 2,
    p50Ms: 1_800_000,
    p90Ms: 3_600_000,
    porClasse: [{ classe: 'THROTTLE', amostras: 2, p50Ms: 1_800_000, p90Ms: 3_600_000 }],
  },
  censo: {
    abertos: 1,
    porClasse: [{ classe: 'DESCONHECIDO', total: 1 }],
    itens: [
      {
        fingerprint: 'abcdef0123456789',
        classe: 'DESCONHECIDO',
        lane: 'svrs',
        httpStatus: 500,
        cstat: null,
        ocorrencias: 3,
        primeiraEm: EM,
        ultimaEm: EM,
      },
    ],
  },
  estacionamento: {
    total: 1,
    porEstado: [{ estado: 'estacionado', total: 1 }],
    porMotivo: [{ motivo: 'falha:CAPTCHA', total: 1 }],
  },
  fila: {
    totalCasos: 3,
    ativos: 1,
    devidosAgora: 1,
    limbo: 1,
    terminaisSemEvidencia: 1,
    proximoEm: EM,
    porEstado: [
      { estado: 'novo', total: 1 },
      { estado: 'resolvido', total: 2 },
    ],
  },
  janela: {
    servico: 'svrs-download-xml',
    janelaInicio: EM,
    usadas: 7,
    limite: 10,
    restantes: 3,
    bloqueadoAte: null,
    ultimoErro: null,
    reconciliacao: {
      estado: 'medido',
      dimensao: 'svrs',
      chave: 'ip:203.0.113.7',
      orcamentoContagem: 7,
      portalUsadas: 7,
      divergencia: 0,
      janelaAlinhada: true,
    },
  },
  orcamentos: [
    {
      dimensao: 'svrs',
      chave: 'ip:203.0.113.7',
      contagem: 7,
      limite: 10,
      restantes: 3,
      janelaInicio: EM,
      bloqueadoAte: null,
      atualizadoEm: EM,
    },
  ],
  duplicidade: { totalExcedente: 0, grupos: [] },
}

function renderPanel(open = true) {
  return render(<DfeAutonomiaPanel open={open} onOpenChange={() => undefined} />)
}

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  Element.prototype.scrollIntoView = vi.fn()
})

beforeEach(() => {
  useAutonomia.mockReset()
  useAutonomia.mockReturnValue({ data: SNAPSHOT, isLoading: false, error: null, isFetching: false })
})

afterEach(cleanup)

describe('DfeAutonomiaPanel', () => {
  it('só habilita a consulta enquanto o painel está aberto', () => {
    const { rerender } = renderPanel(false)
    expect(useAutonomia).toHaveBeenLastCalledWith(false)
    rerender(<DfeAutonomiaPanel open onOpenChange={() => undefined} />)
    expect(useAutonomia).toHaveBeenLastCalledWith(true)
  })

  it('mostra KPI medido e KPI não medido com motivo, nunca zero falso', () => {
    renderPanel()
    const cardK1 = screen.getByText('K1 · Cobertura de XML').closest('.rounded-lg') as HTMLElement
    expect(within(cardK1).getByText('Não medido')).toBeTruthy()
    expect(within(cardK1).getByText('fonte ausente para K1')).toBeTruthy()

    const cardK3 = screen.getByText('K3 · Limbo').closest('.rounded-lg') as HTMLElement
    expect(within(cardK3).getByText('2')).toBeTruthy()
    expect(within(cardK3).getByText('medido')).toBeTruthy()
  })

  it('mostra censo aberto, estacionamento, fila e janela reconciliada', () => {
    renderPanel()
    expect(screen.getByText('Censo aberto · 1 fingerprint(s) sem triagem')).toBeTruthy()
    expect(screen.getByText('abcdef012345…')).toBeTruthy()
    expect(screen.getByText('falha:CAPTCHA')).toBeTruthy()
    expect(screen.getByText('Limbo')).toBeTruthy()
    const barra = screen.getByRole('progressbar')
    expect(barra.getAttribute('aria-valuenow')).toBe('7')
    expect(barra.getAttribute('aria-valuemax')).toBe('10')
    expect(screen.getByText(/Conciliação SVRS: orçamento 7 × portal 7/)).toBeTruthy()
    expect(screen.getByText('THROTTLE')).toBeTruthy()
    expect(screen.getByText('ip:203.0.113.7')).toBeTruthy()
  })

  it('avisa quando o KPI não foi medido por falta de amostra de MTTR', () => {
    useAutonomia.mockReturnValue({
      data: {
        ...SNAPSHOT,
        mttr: { estado: 'nao-medido', motivo: 'sem falha seguida de resolução' },
      },
      isLoading: false,
      error: null,
      isFetching: false,
    })
    renderPanel()
    expect(screen.getByText('sem falha seguida de resolução')).toBeTruthy()
  })

  it('mostra carregamento e erro sem inventar dados', () => {
    useAutonomia.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      isFetching: true,
    })
    const { rerender } = renderPanel()
    expect(screen.getByText('Lendo a autonomia da coleta…')).toBeTruthy()

    useAutonomia.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: new Error('canal indisponível'),
      isFetching: false,
    })
    rerender(<DfeAutonomiaPanel open onOpenChange={() => undefined} />)
    expect(screen.getByText(/Não foi possível ler o painel de autonomia/)).toBeTruthy()
    expect(screen.getByText(/canal indisponível/)).toBeTruthy()
  })
})
