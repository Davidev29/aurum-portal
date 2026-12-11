import type { ClientFoldersProgressEvent } from '@shared/client-folders'

/**
 * Correlaciona os eventos `files:foldersProgress` com a operação disparada por
 * este componente.
 *
 * O evento não carrega id de operação: outra semeadura (ex.: ao salvar um
 * cliente) pode emitir `client`/`done` no mesmo canal. A regra é só aceitar
 * eventos depois de um `start` da operação corrente e descartar desfechos de
 * operações que não foram iniciadas aqui.
 */
export interface SeedingProgressGate {
  /** Início de uma operação disparada por este componente. */
  begin(): void
  /** A ação já terminou; um `done`/`error` tardio ainda é aceito, mas um novo `start` não. */
  finish(): void
  /** Encerra a correlação (timer de exibição, desmontagem ou nova operação). */
  reset(): void
  /** true quando o evento pertence à operação corrente. */
  accept(event: Pick<ClientFoldersProgressEvent, 'phase'>): boolean
}

type GateState = 'idle' | 'awaiting' | 'running' | 'awaitingOutcome'

export function createSeedingProgressGate(): SeedingProgressGate {
  let state: GateState = 'idle'

  return {
    begin() {
      state = 'awaiting'
    },
    finish() {
      // Se o Main nunca emitiu `start`, não deixa um `start` de outra operação
      // ser confundido com o desta. Se já começou, aguarda o desfecho tardio.
      if (state === 'awaiting') state = 'idle'
      else if (state === 'running') state = 'awaitingOutcome'
    },
    reset() {
      state = 'idle'
    },
    accept({ phase }) {
      if (phase === 'start') {
        if (state !== 'awaiting') return false
        state = 'running'
        return true
      }
      if (phase === 'client') return state === 'running'
      // done | error: aceita uma única vez, inclusive quando chega depois de a
      // promessa da ação já ter resolvido (evento de IPC pode atrasar).
      if (state !== 'running' && state !== 'awaitingOutcome') return false
      state = 'idle'
      return true
    },
  }
}
