'use client'

import * as React from 'react'

const FLIP_TRANSITION_MS = 500
const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

/**
 * Anima a reordenação das linhas (FLIP) quando `dep` muda.
 *
 * As linhas da tabela devem carregar `data-flip-id={id}` (id estável da
 * linha). Após a reordenação no DOM, cada linha que mudou de posição recebe
 * `transform: translateY(delta)` por um frame e, no frame seguinte, o
 * transform volta a 0 — o navegador transiciona de `delta` para `0`,
 * produzindo o movimento contínuo da reordenação.
 */
export function useFlipRows(dep: unknown) {
  const topsRef = React.useRef(new Map<string, number>())
  const prevDepRef = React.useRef(dep)
  const rafRef = React.useRef<number | null>(null)

  React.useLayoutEffect(() => {
    if (prevDepRef.current === dep) return
    prevDepRef.current = dep
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-flip-id]'))
    if (rows.length === 0) return

    const newTops = new Map<string, number>()
    for (const el of rows) {
      const id = el.getAttribute('data-flip-id')
      if (id == null) continue
      newTops.set(id, el.offsetTop)
    }

    const moving: HTMLElement[] = []
    for (const el of rows) {
      const id = el.getAttribute('data-flip-id')
      if (id == null) continue
      const oldTop = topsRef.current.get(id)
      if (oldTop === undefined) {
        topsRef.current.set(id, newTops.get(id)!)
        continue
      }
      const newTop = newTops.get(id)!
      const delta = oldTop - newTop
      if (Math.abs(delta) > 0.5) {
        el.style.transition = 'none'
        el.style.transform = `translateY(${delta}px)`
        moving.push(el)
      }
      topsRef.current.set(id, newTop)
    }
    for (const id of Array.from(topsRef.current.keys())) {
      if (!newTops.has(id)) topsRef.current.delete(id)
    }

    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null
      for (const el of moving) {
        el.style.transition = `transform ${FLIP_TRANSITION_MS}ms ${FLIP_EASING}`
        el.style.transform = 'translateY(0px)'
      }
    })
  }, [dep])
}
