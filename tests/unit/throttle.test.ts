import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createThrottledTask } from '../../src/lib/throttle'

/**
 * Regressão do bug de reatividade da Central: a invalidação do cache DF-e era
 * um debounce resetado a cada evento de progresso; durante a coleta contínua
 * ela nunca rodava e os contadores só atualizavam ao sair/voltar da tela.
 */
describe('createThrottledTask', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('executa no máximo uma vez por janela durante uma rajada contínua', () => {
    const run = vi.fn()
    const task = createThrottledTask(run, 750)

    // Rajada: um evento a cada 100 ms por 1 s.
    for (let i = 0; i < 10; i += 1) {
      task.schedule()
      vi.advanceTimersByTime(100)
    }
    expect(run).toHaveBeenCalledTimes(1)

    // Novos eventos depois da execução abrem uma nova janela.
    task.schedule()
    vi.advanceTimersByTime(750)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('o último evento da rajada sempre roda (cauda garantida)', () => {
    const run = vi.fn()
    const task = createThrottledTask(run, 750)
    task.schedule()
    vi.advanceTimersByTime(700)
    task.schedule() // dentro da janela: coalescido, não adiado
    vi.advanceTimersByTime(50)
    expect(run).toHaveBeenCalledTimes(1)
    task.schedule() // depois da janela: agenda a próxima
    vi.advanceTimersByTime(750)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('cancel impede a execução pendente', () => {
    const run = vi.fn()
    const task = createThrottledTask(run, 750)
    task.schedule()
    task.cancel()
    vi.advanceTimersByTime(2000)
    expect(run).not.toHaveBeenCalled()
  })
})
