import { describe, it, expect } from 'vitest'
import { buildNavTimeline } from '@/lib/nav-perf'

describe('buildNavTimeline', () => {
  it('retorna null quando marks essenciais ausentes', () => {
    expect(buildNavTimeline({})).toBeNull()
    expect(buildNavTimeline({ 'ab.nav.click': 10 })).toBeNull()
    expect(buildNavTimeline({ 'ab.nav.click': 10, 'ab.nav.commit': 20 })).toBeNull()
  })

  it('calcula totalMs e renderMs corretamente', () => {
    const t = buildNavTimeline({
      'ab.nav.click': 100,
      'ab.nav.commit': 120,
      'ab.nav.paint': 320,
    })
    expect(t).not.toBeNull()
    expect(t!.totalMs).toBe(220)
    expect(t!.renderMs).toBe(200)
  })

  it('calcula reflowMs quando ambos marks presentes', () => {
    const t = buildNavTimeline({
      'ab.nav.click': 100,
      'ab.nav.commit': 120,
      'ab.nav.reflow.start': 125,
      'ab.nav.reflow.end': 140,
      'ab.nav.paint': 320,
    })
    expect(t!.reflowMs).toBe(15)
  })

  it('reflowMs = 0 quando reflow ausente', () => {
    const t = buildNavTimeline({
      'ab.nav.click': 100,
      'ab.nav.commit': 120,
      'ab.nav.paint': 320,
    })
    expect(t!.reflowMs).toBe(0)
  })

  it('não retorna NaN em marks fora de ordem', () => {
    const t = buildNavTimeline({
      'ab.nav.click': 500,
      'ab.nav.commit': 100,
      'ab.nav.paint': 200,
    })
    expect(t).not.toBeNull()
    expect(Number.isFinite(t!.totalMs)).toBe(true)
    expect(t!.totalMs).toBe(0) // paint < click → clamp 0
  })

  it('prefetchHit true quando mark === 1', () => {
    const t = buildNavTimeline({
      'ab.nav.click': 100,
      'ab.nav.commit': 120,
      'ab.nav.paint': 320,
      'ab.nav.prefetchHit': 1,
    })
    expect(t!.prefetchHit).toBe(true)
  })
})
