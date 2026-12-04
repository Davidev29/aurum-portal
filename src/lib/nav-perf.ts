/**
 * Instrumentação de navegação (dev-only).
 *
 * Permite mapear com precisão onde os ~3s da troca de menu são gastos:
 * clique → chunk/compile → commit React → 1º paint → fim da animação de entrada.
 *
 * Em produção (NODE_ENV !== 'development') todas as funções são no-op, para
 * não adicionar overhead nem poluir o Performance Timeline.
 */

export interface NavTimeline {
  clickMs: number
  commitMs: number
  reflowMs: number
  paintMs: number
  totalMs: number
  renderMs: number
  prefetchHit: boolean
}

const isDev = process.env.NODE_ENV !== 'production'

export function navMark(name: string) {
  if (!isDev) return
  try {
    performance.mark(name)
  } catch {
    /* ignore */
  }
}

export function navMeasure(name: string, start: string, end: string): number | null {
  if (!isDev) return null
  try {
    const m = performance.measure(name, start, end)
    return m.duration
  } catch {
    return null
  }
}

export function navClear() {
  if (!isDev) return
  try {
    performance.clearMarks()
    performance.clearMeasures()
  } catch {
    /* ignore */
  }
}

/**
 * Função pura: dado um conjunto de marks/measures coletados, reconstrói a
 * timeline da navegação. Testável em ambiente node (sem jsdom).
 */
export function buildNavTimeline(marks: Record<string, number>): NavTimeline | null {
  const click = marks['ab.nav.click']
  const commit = marks['ab.nav.commit']
  const reflowStart = marks['ab.nav.reflow.start']
  const reflowEnd = marks['ab.nav.reflow.end']
  const paint = marks['ab.nav.paint']
  if (
    typeof click !== 'number' ||
    typeof commit !== 'number' ||
    typeof paint !== 'number'
  ) {
    return null
  }
  const reflowMs =
    typeof reflowStart === 'number' && typeof reflowEnd === 'number'
      ? Math.max(0, reflowEnd - reflowStart)
      : 0
  return {
    clickMs: click,
    commitMs: commit,
    reflowMs,
    paintMs: paint,
    totalMs: Math.max(0, paint - click),
    renderMs: Math.max(0, paint - commit),
    prefetchHit: marks['ab.nav.prefetchHit'] === 1,
  }
}

export function attachNavClickTracker() {
  if (!isDev || typeof document === 'undefined') return () => {}
  const handler = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null
    const anchor = target?.closest?.('a[href^="/"]') as HTMLAnchorElement | null
    if (!anchor) return
    navClear()
    navMark('ab.nav.click')
  }
  document.addEventListener('click', handler, { capture: true, passive: true })
  return () => document.removeEventListener('click', handler, { capture: true })
}