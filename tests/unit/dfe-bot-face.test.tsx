// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DFE_BOT_IDLE_MOODS,
  DFE_BOT_MOODS,
  DfeBotFace,
  predictBotMood,
} from '../../src/components/dfe/dfe-bot-face'
import {
  formatWorkerClock,
  formatWorkerCountdown,
} from '../../src/components/dfe/dfe-worker-shared'

afterEach(cleanup)

describe('DfeBotFace', () => {
  it('renderiza cada humor com data-mood e boca própria', () => {
    const mouths = new Set<string>()
    for (const mood of DFE_BOT_MOODS) {
      const { container } = render(<DfeBotFace mood={mood} />)
      const svg = container.querySelector('svg')
      expect(svg?.getAttribute('data-mood')).toBe(mood)
      const mouth = svg?.querySelector('.pv-bot-mouth')?.getAttribute('d') ?? ''
      expect(mouth).toBeTruthy()
      mouths.add(mouth)
      cleanup()
    }
    expect(mouths.size).toBe(DFE_BOT_MOODS.length)
  })

  it('é decorativo sem title e acessível com title', () => {
    const { container, rerender } = render(<DfeBotFace mood="curious" />)
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')

    rerender(<DfeBotFace mood="curious" title="Bot DF-e curioso" />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('role')).toBe('img')
    expect(svg?.getAttribute('aria-label')).toBe('Bot DF-e curioso')
    expect(svg?.querySelector('title')?.textContent).toBe('Bot DF-e curioso')
  })
})

describe('predictBotMood', () => {
  it('prioriza o estado real do app sobre o ciclo ocioso', () => {
    expect(predictBotMood({ error: true, running: true })).toBe('concerned')
    expect(predictBotMood({ running: true, throttled: true })).toBe('working')
    expect(predictBotMood({ throttled: true, celebrating: true })).toBe('tired')
    expect(predictBotMood({ celebrating: true, pending: 3 })).toBe('excited')
    expect(predictBotMood({ pending: 2 })).toBe('curious')
  })

  it('no ócio só usa humores leves e respeita reduced motion', () => {
    expect(DFE_BOT_IDLE_MOODS).not.toContain('concerned')
    expect(DFE_BOT_IDLE_MOODS).not.toContain('tired')
    expect(predictBotMood({ idleIndex: 1 })).toBe(DFE_BOT_IDLE_MOODS[1])
    expect(predictBotMood({ reducedMotion: true, idleIndex: 2 })).toBe('calm')
  })
})

describe('telemetria do worker', () => {
  it('formata o countdown curto e o longo', () => {
    expect(formatWorkerCountdown(58_000)).toBe('00:58')
    expect(formatWorkerCountdown(3_600_000)).toBe('1:00:00')
    expect(formatWorkerCountdown(3_723_000)).toBe('1:02:03')
  })

  it('nunca mostra countdown negativo', () => {
    expect(formatWorkerCountdown(-5_000)).toBe('00:00')
  })

  it('formata o relógio da consulta e devolve travessão sem data', () => {
    expect(formatWorkerClock(null)).toBe('—')
    expect(formatWorkerClock('2026-12-09T15:04:00.000Z')).toMatch(/^\d{2}:\d{2}$/)
  })
})
