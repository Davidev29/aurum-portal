/**
 * Throttle com cauda (trailing): executa no máximo uma vez por janela.
 *
 * Diferente de um debounce, eventos contínuos NÃO adiam a execução para
 * sempre: durante uma rajada (ex.: progresso de sincronização a cada 250 ms)
 * a tarefa roda a cada `delayMs`, e o último evento da rajada sempre encontra
 * uma janela nova para rodar. Foi a correção do bug em que a invalidação do
 * cache DF-e era resetada a cada evento e nunca acontecia enquanto baixava.
 */
export interface ThrottledTask {
  /** Pede uma execução; no máximo uma por janela. */
  schedule: () => void
  /** Cancela a janela pendente (a tarefa não roda depois). */
  cancel: () => void
}

export function createThrottledTask(run: () => void, delayMs: number): ThrottledTask {
  let timer: ReturnType<typeof setTimeout> | null = null

  const schedule = (): void => {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      run()
    }, delayMs)
    // Em Node (testes/main) o timer não segura o processo; no browser é no-op.
    ;(timer as { unref?: () => void }).unref?.()
  }

  const cancel = (): void => {
    if (!timer) return
    clearTimeout(timer)
    timer = null
  }

  return { schedule, cancel }
}
