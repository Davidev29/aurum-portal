'use client'

import { create } from 'zustand'

/**
 * Estado do "toast fixo" da busca de novas notas.
 *
 * O fluxo (orquestrador em `busca-notas.ts`) roda no módulo, fora do ciclo de
 * vida da tela: sair da Central não cancela nem perde o acompanhamento. O dock
 * (`busca-notas-dock.tsx`) lê este store e é montado no AppShell, então
 * permanece visível em qualquer rota.
 */

export type BuscaPassoId = 'nfe' | 'cte' | 'nfse' | 'saida'
export type BuscaPassoStatus = 'pendente' | 'rodando' | 'ok' | 'erro'

export interface BuscaPasso {
  id: BuscaPassoId
  label: string
  status: BuscaPassoStatus
  notas: number
  mensagem?: string
}

export type BuscaModelo = 'nfe' | 'cte' | 'nfse' | 'saida'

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
  passos: BuscaPasso[]
  ordem: string[]
  empresas: Record<string, BuscaEmpresa>
  totalNotas: number
  erros: number
  iniciar: (passos: Array<{ id: BuscaPassoId; label: string }>) => void
  iniciarPasso: (id: BuscaPassoId) => void
  concluirPasso: (
    id: BuscaPassoId,
    input: { notas?: number; ok?: boolean; mensagem?: string },
  ) => void
  registrar: (progresso: BuscaNotasProgresso) => void
  finalizar: () => void
  limpar: () => void
}

const ZERO_MODELOS: Record<BuscaModelo, number> = { nfe: 0, cte: 0, nfse: 0, saida: 0 }

export const useBuscaNotasStore = create<BuscaNotasState>((set) => ({
  visivel: false,
  executando: false,
  iniciadoEm: null,
  finalizadoEm: null,
  passos: [],
  ordem: [],
  empresas: {},
  totalNotas: 0,
  erros: 0,

  iniciar: (passos) =>
    set({
      visivel: true,
      executando: true,
      iniciadoEm: Date.now(),
      finalizadoEm: null,
      passos: passos.map((p) => ({ ...p, status: 'pendente', notas: 0 })),
      ordem: [],
      empresas: {},
      totalNotas: 0,
      erros: 0,
    }),

  iniciarPasso: (id) =>
    set((state) => ({
      passos: state.passos.map((p) =>
        p.id === id ? { ...p, status: 'rodando', mensagem: undefined } : p,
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

  registrar: (progresso) =>
    set((state) => {
      const companyId = progresso.companyId
      if (!companyId) return state
      const atual = state.empresas[companyId]
      const notas = { ...(atual?.notas ?? ZERO_MODELOS) }
      if (progresso.modelo && typeof progresso.notas === 'number') {
        notas[progresso.modelo] = Math.max(notas[progresso.modelo], progresso.notas)
      }
      const empresa: BuscaEmpresa = {
        companyId,
        nome: progresso.nome ?? atual?.nome ?? companyId,
        cnpj: progresso.cnpj ?? atual?.cnpj ?? '',
        notas,
        erro: progresso.erro ?? atual?.erro,
        atualizadoEm: Date.now(),
      }
      const somaEmpresa = Object.values(notas).reduce((acc, n) => acc + n, 0)
      const anterior = atual ? Object.values(atual.notas).reduce((acc, n) => acc + n, 0) : 0
      return {
        empresas: { ...state.empresas, [companyId]: empresa },
        ordem: state.empresas[companyId] ? state.ordem : [companyId, ...state.ordem],
        totalNotas: state.totalNotas + Math.max(0, somaEmpresa - anterior),
        erros: state.erros + (progresso.erro && !atual?.erro ? 1 : 0),
      }
    }),

  finalizar: () =>
    set((state) => ({
      executando: false,
      finalizadoEm: Date.now(),
      passos: state.passos.map((p) => (p.status === 'rodando' ? { ...p, status: 'ok' } : p)),
    })),

  limpar: () =>
    set({
      visivel: false,
      empresas: {},
      ordem: [],
      passos: [],
      totalNotas: 0,
      erros: 0,
    }),
}))

/** Empresas na ordem em que apareceram no dock (mais recentes primeiro). */
export function empresasDaBusca(state: BuscaNotasState): BuscaEmpresa[] {
  return state.ordem.map((id) => state.empresas[id]).filter((e): e is BuscaEmpresa => Boolean(e))
}
