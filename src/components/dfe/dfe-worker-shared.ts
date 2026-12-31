'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { useDfeWorkerRunSweep } from '@/lib/dfe-queries'

/** Relógio curto (HH:MM) de um ISO do worker; travessão quando ausente. */
export function formatWorkerClock(iso: string | null | undefined): string {
  return iso
    ? new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : '—'
}

/** Countdown curto do worker: MM:SS (ou H:MM:SS acima de uma hora). */
export function formatWorkerCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(seconds).padStart(2, '0')
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`
}

/** "Agora" reativo em ticks de 1s (countdown vivo sem polling de dados). */
export function useSecondTick(enabled = true): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!enabled) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [enabled])
  return now
}

/**
 * Ação "Verificar integridade agora" compartilhada entre a barra do worker e o
 * popup do Bot no header: mesma mutação, mesmos toasts, mesmo fallback de
 * contagem para quando o status ainda não chegou.
 */
export function useDfeSweepAction(fallbackVerifiedCount = 0) {
  const sweepMutation = useDfeWorkerRunSweep()

  const handleRunSweep = React.useCallback(async () => {
    const toastId = 'dfe-worker-sweep'
    toast.loading('Verificando integridade do acervo DF-e…', {
      id: toastId,
      description: 'Conferindo hashes SHA-256 dos XMLs no disco e pendências de ciência.',
    })
    try {
      const res = await sweepMutation.mutateAsync()
      const verified = res.verifiedXmlCount || fallbackVerifiedCount
      const repaired = res.repairedCount ?? 0
      const nfseRec = (
        res as { nfseFilesRecovered?: { xml: number; pdf: number; restantes: number } }
      ).nfseFilesRecovered
      const nfseTexto =
        nfseRec && (nfseRec.xml > 0 || nfseRec.pdf > 0 || nfseRec.restantes > 0)
          ? ` · NFS-e: ${nfseRec.xml} XML e ${nfseRec.pdf} PDF recuperado(s)${
              nfseRec.restantes > 0 ? ` (${nfseRec.restantes} pendente(s))` : ''
            }`
          : ''
      toast.success('Integridade do acervo confirmada', {
        id: toastId,
        description:
          res.message ||
          `${verified} XML(s) íntegro(s) no disco · ${repaired} autorreparo(s)${nfseTexto} · Proteção anti-656 ativa.`,
        duration: 5500,
      })
    } catch (err) {
      toast.error('Falha na varredura do Worker Bot', {
        id: toastId,
        description: (err as Error)?.message ?? 'Tente novamente em instantes.',
      })
    }
  }, [sweepMutation, fallbackVerifiedCount])

  return { sweepMutation, handleRunSweep }
}
