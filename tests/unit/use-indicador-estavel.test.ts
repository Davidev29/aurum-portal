// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useIndicadorEstavel } from '../../src/hooks/use-indicador-estavel'

afterEach(() => {
  vi.useRealTimers()
})

function montar(inicial: boolean) {
  return renderHook(
    ({ ativo }: { ativo: boolean }) => useIndicadorEstavel(ativo, { delayMs: 250, minMs: 900 }),
    { initialProps: { ativo: inicial } },
  )
}

describe('useIndicadorEstavel', () => {
  it('não pisca em rajada curta: some antes do atraso, nada aparece', () => {
    vi.useFakeTimers()
    const { result, rerender } = montar(false)
    rerender({ ativo: true })
    act(() => vi.advanceTimersByTime(200))
    expect(result.current).toBe(false)
    rerender({ ativo: false })
    act(() => vi.advanceTimersByTime(1_000))
    expect(result.current).toBe(false)
  })

  it('aparece depois do atraso e permanece pelo tempo mínimo', () => {
    vi.useFakeTimers()
    const { result, rerender } = montar(false)
    rerender({ ativo: true })
    act(() => vi.advanceTimersByTime(250))
    expect(result.current).toBe(true)

    rerender({ ativo: false })
    act(() => vi.advanceTimersByTime(500))
    expect(result.current).toBe(true)

    act(() => vi.advanceTimersByTime(500))
    expect(result.current).toBe(false)
  })
})
