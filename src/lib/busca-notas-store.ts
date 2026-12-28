'use client'

import { create } from 'zustand'
import type { DfeSigaRunNowResult } from './dfe-api'

/**
 * Estado do "toast fixo" da busca de novas notas.
 *
 * O fluxo (orquestrador em `busca-notas.ts`) roda no módulo, fora do ciclo de
 * vida da tela: sair da Central não cancela nem perde o acompanhamento. O dock
 * (`busca-notas-dock.tsx`) lê este store e é montado no AppShell, então
 * permanece visível em qualquer rota.
 */

/** Passos exibidos no dock (a saída é um passo só: NF-e/NFC-e via SIGA). */
export type BuscaPassoId = 'nfe' | 'cte' | 'nfse' | 'saida'
export type BuscaPassoStatus = 'pendente' | 'rodando' | 'ok' | 'erro'

export interface BuscaPasso {
  id: BuscaPassoId
  label: string
  status: BuscaPassoStatus
  notas: number
  mensagem?: string
}

/**
 * Escolhas do modal. `nfe`/`cte` são ENTRADA pela distribuição; `saidaNfe` e
 * `saidaNfce` são as EMITIDAS coletadas no SIGA (modelos 55 e 65).
 */
export type BuscaModelo = 'nfe' | 'cte' | 'nfse' | 'saidaNfe' | 'saidaNfce'

export interface BuscaEmpresa {
  companyId: string
  nome: string
  cnpj: string
  notas: Record<BuscaModelo, number>
  erro?: string
  atualizadoEm: number
}

export interface BuscaNotasProgresso {
  companyId?: string
  nome?: string
  cnpj?: string
  modelo?: BuscaModelo
  notas?: number
  erro?: string
  mensagem?: string
}

export interface BuscaNotasState {
  visivel: boolean
  executando: boolean
  iniciadoEm: number | null
  finalizadoEm: number | null
  /** Escopo legível da execução ("todas as empresas" ou o nome da empresa). */
  escopo: string | null
  passos: BuscaPasso[]
  ordem: string[]
  empresas: Record<string, BuscaEmpresa>
  totalNotas: number
  erros: number
  /** Último resultado da coleta de saída no SIGA (chaves descobertas). */
  sigaResultado: DfeSigaRunNowResult | null
  /** Modal de visualização completa das chaves descobertas no SIGA. */
  sigaModalAberto: boolean
  registrarSigaResultado: (resultado: DfeSigaRunNowResult | null) => void
  abrirSigaModal: () => void
  fecharSigaModal: () => void
  iniciar: (
    passos: Array<{ id: BuscaPassoId; label: string }>,
    opcoes?: { escopo?: string | null },
  ) => void
  iniciarPasso: (id: BuscaPassoId) => void
  /** Atualiza o passo em andamento sem concluí-lo (contadores ao vivo). */
  atualizarPasso: (id: BuscaPassoId, input: { notas?: number; mensagem?: string }) => void
  concluirPasso: (
    id: BuscaPassoId,
    input: { notas?: number; ok?: boolean; mensagem?: string },
  ) => void
  registrar: (progresso: BuscaNotasProgresso) => void
  finalizar: () => void
  limpar: () => void
}

const ZERO_MODELOS: Record<BuscaModelo, number> = {
  nfe: 0,
  cte: 0,
  nfse: 0,
  saidaNfe: 0,
  saidaNfce: 0,
}

/**
 * `registrar` é chamado a cada evento de progresso (muitos por segundo em
 * lotes grandes): aplicar cada um de imediato re-renderizava o dock fixo sem
 * parar. Os progressos são coalescidos por empresa numa microtask e
 * aplicados num único `set` — mesmo estado final (notas = máximo por modelo,
 * erro contado uma vez por empresa, ordem de primeira aparição).
 */
interface PendingProgresso {
  nome?: string
  cnpj?: string
  erro?: string
  notasPorModelo: Partial<Record<BuscaModelo, number>>
}

const pendingPorEmpresa = new Map<string, PendingProgresso>()
let flushAgendado = false

function aplicarPendentes(): void {
  flushAgendado = false
  if (pendingPorEmpresa.size === 0) return
  const pendentes = [...pendingPorEmpresa.entries()]
  pendingPorEmpresa.clear()
  useBuscaNotasStore.setState((state) => {
    let empresas = state.empresas
    let ordem = state.ordem
    let totalNotas = state.totalNotas
    let erros = state.erros
    for (const [companyId, pendente] of pendentes) {
      const atual = empresas[companyId]
      const notas = { ...(atual?.notas ?? ZERO_MODELOS) }
      for (const [modelo, valor] of Object.entries(pendente.notasPorModelo)) {
        if (typeof valor === 'number') {
          const m = modelo as BuscaModelo
          notas[m] = Math.max(notas[m], valor)
        }
      }
      const empresa: BuscaEmpresa = {
        companyId,
        nome: pendente.nome ?? atual?.nome ?? companyId,
        cnpj: pendente.cnpj ?? atual?.cnpj ?? '',
        notas,
        erro: pendente.erro ?? atual?.erro,
        atualizadoEm: Date.now(),
      }
      const somaEmpresa = Object.values(notas).reduce((acc, n) => acc + n, 0)
      const anterior = atual ? Object.values(atual.notas).reduce((acc, n) => acc + n, 0) : 0
      empresas = { ...empresas, [companyId]: empresa }
      if (!atual) ordem = [companyId, ...ordem]
      totalNotas += Math.max(0, somaEmpresa - anterior)
      if (pendente.erro && !atual?.erro) erros += 1
    }
    return { empresas, ordem, totalNotas, erros }
  })
}

function agendarFlush(): void {
  if (flushAgendado) return
  flushAgendado = true
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(aplicarPendentes)
  } else {
    void Promise.resolve().then(aplicarPendentes)
  }
}

function descartarPendentes(): void {
  pendingPorEmpresa.clear()
  flushAgendado = false
}

export const useBuscaNotasStore = create<BuscaNotasState>((set) => ({
  visivel: false,
  executando: false,
  iniciadoEm: null,
  finalizadoEm: null,
  escopo: null,
  passos: [],
  ordem: [],
  empresas: {},
  totalNotas: 0,
  erros: 0,
  sigaResultado: null,
  sigaModalAberto: false,

  registrarSigaResultado: (resultado) => set({ sigaResultado: resultado }),

  abrirSigaModal: () => set({ sigaModalAberto: true }),

  fecharSigaModal: () => set({ sigaModalAberto: false }),

  iniciar: (passos, opcoes) => {
    descartarPendentes()
    set({
      visivel: true,
      executando: true,
      iniciadoEm: Date.now(),
      finalizadoEm: null,
      escopo: opcoes?.escopo ?? null,
      passos: passos.map((p) => ({ ...p, status: 'pendente', notas: 0 })),
      ordem: [],
      empresas: {},
      totalNotas: 0,
      erros: 0,
      sigaResultado: null,
      sigaModalAberto: false,
    })
  },

  iniciarPasso: (id) =>
    set((state) => ({
      passos: state.passos.map((p) =>
        p.id === id ? { ...p, status: 'rodando', mensagem: undefined } : p,
      ),
    })),

  atualizarPasso: (id, input) =>
    set((state) => ({
      passos: state.passos.map((p) =>
        p.id === id
          ? {
              ...p,
              notas: input.notas ?? p.notas,
              mensagem: input.mensagem ?? p.mensagem,
            }
          : p,
      ),
    })),

  concluirPasso: (id, input) =>
    set((state) => ({
      passos: state.passos.map((p) =>
        p.id === id
          ? {
              ...p,
              status: input.ok === false ? 'erro' : 'ok',
              notas: input.notas ?? p.notas,
              mensagem: input.mensagem,
            }
          : p,
      ),
      erros: state.erros + (input.ok === false ? 1 : 0),
    })),

  registrar: (progresso) => {
    const companyId = progresso.companyId
    if (!companyId) return
    const pendente = pendingPorEmpresa.get(companyId) ?? { notasPorModelo: {} }
    if (progresso.modelo && typeof progresso.notas === 'number') {
      pendente.notasPorModelo[progresso.modelo] = Math.max(
        pendente.notasPorModelo[progresso.modelo] ?? 0,
        progresso.notas,
      )
    }
    if (progresso.nome !== undefined) pendente.nome = progresso.nome
    if (progresso.cnpj !== undefined) pendente.cnpj = progresso.cnpj
    if (progresso.erro !== undefined) pendente.erro = progresso.erro
    pendingPorEmpresa.set(companyId, pendente)
    agendarFlush()
  },

  finalizar: () => {
    // Últimos progressos ainda coalescidos entram antes do fechamento.
    aplicarPendentes()
    set((state) => ({
      executando: false,
      finalizadoEm: Date.now(),
      passos: state.passos.map((p) => (p.status === 'rodando' ? { ...p, status: 'ok' } : p)),
    }))
  },

  limpar: () => {
    descartarPendentes()
    set({
      visivel: false,
      escopo: null,
      empresas: {},
      ordem: [],
      passos: [],
      totalNotas: 0,
      erros: 0,
      sigaResultado: null,
      sigaModalAberto: false,
    })
  },
}))

/** Empresas na ordem em que apareceram no dock (mais recentes primeiro). */
export function empresasDaBusca(state: BuscaNotasState): BuscaEmpresa[] {
  return state.ordem.map((id) => state.empresas[id]).filter((e): e is BuscaEmpresa => Boolean(e))
}
