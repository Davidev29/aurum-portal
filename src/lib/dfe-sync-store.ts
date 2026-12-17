'use client'

import { create } from 'zustand'

/**
 * Estado compartilhado do pipeline de sincronização SEFAZ (mTLS e-CNPJ).
 *
 * O painel de progresso saiu da página da Central para o popup do Bot no
 * header (decisão do dono, 09/dez/2026) e deixou de ser renderizado no popup
 * em 16/dez/2026: o bloco estourava a largura do menu e duplicava o feedback.
 * A sincronização continua disparada pelos botões da Central; o feedback de
 * progresso vive nos toasts e no BuscaNotasDock, e este store só alimenta o
 * humor/batimento do Bot (`running`) fora da Central.
 */
export type DfeCnpjSyncState =
  'waiting' | 'consulting' | 'saving' | 'completed' | 'throttled' | 'no_certificate' | 'error'

export interface DfeCnpjSyncTrackerItem {
  companyId: string
  companyName: string
  cnpj: string
  state: DfeCnpjSyncState
  cStat?: string
  qtdDocumentos: number
  qtdEventos: number
  statusDetail?: string
}

/**
 * Subconjunto de `DfeProgressEvent` que o painel consome. Declarado aqui para o
 * store não depender do renderer/API (permanece testável em Node puro).
 */
export interface DfeSyncProgressInput {
  stage?: string
  phase?: string
  companyId?: string
  currentCompanyId?: string
  companyName?: string
  currentCompanyName?: string
  cnpj?: string
  currentCnpj?: string
  locatedCount?: number
  savedCount?: number
  totalCompanies?: number
  currentCompanyIndex?: number
  processedCompanies?: number
  cStat?: string
  message?: string
}

export interface DfeSyncTotals {
  totalCompanies: number
  processedCompanies: number
  totalLocated: number
  totalSaved: number
}

interface DfeSyncState {
  visible: boolean
  running: boolean
  items: DfeCnpjSyncTrackerItem[]
  totals: DfeSyncTotals
  message: string | null
  /** Incrementa a cada início (o Bot não abre mais sozinho desde 16/dez/2026). */
  startSeq: number
  begin: (items: DfeCnpjSyncTrackerItem[], totals: DfeSyncTotals) => void
  applyProgress: (ev: DfeSyncProgressInput) => void
  finish: (input?: {
    items?: DfeCnpjSyncTrackerItem[]
    totals?: Partial<DfeSyncTotals>
    message?: string | null
  }) => void
  fail: (message: string) => void
  dismiss: () => void
  /** Agenda o recolhimento do painel (8–10 s depois de concluir). */
  scheduleDismiss: (delayMs?: number) => void
}

const ZERO_TOTALS: DfeSyncTotals = {
  totalCompanies: 0,
  processedCompanies: 0,
  totalLocated: 0,
  totalSaved: 0,
}

let dismissTimer: ReturnType<typeof setTimeout> | null = null

function cancelDismiss(): void {
  if (dismissTimer) {
    clearTimeout(dismissTimer)
    dismissTimer = null
  }
}

function normalizarCnpj(value: string | null | undefined): string {
  return (value ?? '').replace(/\D+/g, '')
}

export const useDfeSyncStore = create<DfeSyncState>((set, get) => ({
  visible: false,
  running: false,
  items: [],
  totals: ZERO_TOTALS,
  message: null,
  startSeq: 0,

  begin: (items, totals) => {
    cancelDismiss()
    set((state) => ({
      visible: true,
      running: true,
      items,
      totals,
      message: null,
      startSeq: state.startSeq + 1,
    }))
  },

  applyProgress: (ev) => {
    const stage = ev.stage ?? ev.phase
    const targetId = ev.companyId ?? ev.currentCompanyId
    const targetCnpj = normalizarCnpj(ev.cnpj ?? ev.currentCnpj)
    const targetName = ev.companyName ?? ev.currentCompanyName

    set((state) => {
      const totals: DfeSyncTotals = {
        totalCompanies: ev.totalCompanies ?? state.totals.totalCompanies,
        processedCompanies:
          typeof ev.processedCompanies === 'number'
            ? ev.processedCompanies
            : typeof ev.currentCompanyIndex === 'number'
              ? Math.max(0, ev.currentCompanyIndex - 1)
              : state.totals.processedCompanies,
        totalLocated: ev.locatedCount ?? state.totals.totalLocated,
        totalSaved: ev.savedCount ?? state.totals.totalSaved,
      }
      const message = ev.message ?? state.message

      if (!targetId && !targetCnpj) return { totals, message }

      const prev = state.items
      const matchIndex = prev.findIndex(
        (it) => (targetId && it.companyId === targetId) || (targetCnpj && it.cnpj === targetCnpj),
      )

      const nextList = prev.map((it, idx) => {
        if (idx === matchIndex) {
          const nextState =
            stage === 'throttled' || ev.cStat === '656'
              ? 'throttled'
              : stage === 'error'
                ? 'error'
                : stage === 'saving'
                  ? 'saving'
                  : stage === 'completed'
                    ? 'completed'
                    : 'consulting'
          return {
            ...it,
            companyName: targetName || it.companyName,
            cnpj: targetCnpj || it.cnpj,
            state: nextState as DfeCnpjSyncTrackerItem['state'],
            cStat: ev.cStat ?? it.cStat,
            qtdDocumentos:
              stage === 'saving'
                ? Math.max(it.qtdDocumentos, ev.savedCount ?? ev.locatedCount ?? 0)
                : it.qtdDocumentos,
            statusDetail: ev.message || it.statusDetail,
          }
        }
        // Quando o backend avança para a próxima empresa, marca a anterior que
        // estava "consulting"/"saving" como concluída.
        if (
          matchIndex >= 0 &&
          idx < matchIndex &&
          (it.state === 'consulting' || it.state === 'saving')
        ) {
          return {
            ...it,
            state: 'completed' as const,
            statusDetail:
              it.qtdDocumentos > 0
                ? `${it.qtdDocumentos} XML(s) salvo(s) no disco`
                : 'Sincronizado com a SEFAZ (acervo em dia)',
          }
        }
        return it
      })

      if (matchIndex === -1 && (targetId || targetCnpj)) {
        nextList.push({
          companyId: targetId || targetCnpj,
          companyName: targetName || `CNPJ ${targetCnpj}`,
          cnpj: targetCnpj,
          state: stage === 'throttled' ? 'throttled' : stage === 'saving' ? 'saving' : 'consulting',
          cStat: ev.cStat,
          qtdDocumentos: ev.savedCount ?? 0,
          qtdEventos: 0,
          statusDetail: ev.message,
        })
      }

      return { items: nextList, totals, message }
    })
  },

  finish: (input) => {
    set((state) => ({
      running: false,
      visible: true,
      items: input?.items ?? state.items,
      totals: input?.totals ? { ...state.totals, ...input.totals } : state.totals,
      message: input?.message !== undefined ? input.message : state.message,
    }))
  },

  fail: (message) => {
    set((state) => ({
      running: false,
      visible: true,
      message,
      items: state.items.map((it) =>
        it.state === 'consulting' || it.state === 'waiting'
          ? { ...it, state: 'error', statusDetail: message }
          : it,
      ),
    }))
  },

  dismiss: () => {
    cancelDismiss()
    set({ visible: false, running: false })
  },

  scheduleDismiss: (delayMs = 9000) => {
    cancelDismiss()
    dismissTimer = setTimeout(() => {
      dismissTimer = null
      // Só recolhe se nada novo começou nesse meio-tempo.
      if (!get().running) set({ visible: false })
    }, delayMs)
  },
}))
