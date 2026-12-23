'use client'

import * as React from 'react'

export interface OpcoesIndicadorEstavel {
  /** Espera antes de mostrar: rajadas curtas não piscam o indicador. */
  delayMs?: number
  /** Tempo mínimo visível depois de mostrado: some sem piscar. */
  minMs?: number
}

/**
 * Indicador que não pisca: só aparece se a atividade durar mais que `delayMs`
 * e, uma vez visível, permanece por ao menos `minMs`. Resolve o "refresh"
 * tremendo em atualizações de fundo a cada poucos milissegundos.
 */
export function useIndicadorEstavel(ativo: boolean, opcoes: OpcoesIndicadorEstavel = {}): boolean {
  const { delayMs = 250, minMs = 900 } = opcoes
  const [visivel, setVisivel] = React.useState(false)
  const mostradoEmRef = React.useRef<number | null>(null)

  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    if (ativo) {
      if (!visivel) {
        timer = setTimeout(() => {
          mostradoEmRef.current = Date.now()
          setVisivel(true)
        }, delayMs)
      }
    } else if (visivel) {
      const decorrido = Date.now() - (mostradoEmRef.current ?? 0)
      timer = setTimeout(() => setVisivel(false), Math.max(0, minMs - decorrido))
    }
    return () => {
      if (timer) clearTimeout(timer)
    }
  }, [ativo, visivel, delayMs, minMs])

  return visivel
}
