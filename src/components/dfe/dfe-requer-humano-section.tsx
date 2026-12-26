'use client'

import * as React from 'react'
import { ExternalLink, Hand, Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { DfeRequerHumanoGrupo } from '@shared/contracts'
import {
  useDfeRequerHumano,
  useDfeabrirPortalCaptchaSvrs,
  useDfeRetomarRequerHumano,
} from '@/lib/dfe-queries'

/**
 * Captcha / requer-humano das filas do portal SEFAZ-CE e de chaves (SVRS),
 * UMA linha por empresa por fonte.
 *
 * O app NUNCA resolve captcha: o job sai da fila automática estacionado e só
 * volta por uma retomada explícita, confirmada e auditada. O humano pode
 * resolver o captcha no portal com o certificado da empresa ou importar o
 * XML manualmente na Central; depois retoma — se o portal exigir captcha de
 * novo, o job volta a estacionar em vez de girar em retry.
 */

type Alvo = { tipo: 'empresa'; grupo: DfeRequerHumanoGrupo } | { tipo: 'todas' } | null

export function DfeRequerHumanoSection({ enabled = true }: { enabled?: boolean }) {
  const fila = useDfeRequerHumano(enabled)
  const retomar = useDfeRetomarRequerHumano()
  const resolver = useDfeabrirPortalCaptchaSvrs()
  const [resolvendo, setResolvendo] = React.useState<string | null>(null)
  const [alvo, setAlvo] = React.useState<Alvo>(null)
  const dados = fila.data
  const grupos = dados?.grupos ?? []
  const total = dados?.total ?? 0

  const portais = [...new Set(grupos.map((grupo) => grupo.portal))]

  const resolverNoPortal = async (companyId: string, jobId?: string) => {
    setResolvendo(jobId ?? companyId)
    try {
      const resultado = await resolver.mutateAsync({ companyId, jobId })
      toast.info('Janela do portal aberta', {
        description: `Resolva o captcha na janela do portal. A nota volta à fila ao concluir (sessão ${resultado.sessionId.slice(0, 8)}…).`,
      })
    } catch (erro) {
      toast.error('Não foi possível abrir o portal', {
        description: erro instanceof Error ? erro.message : String(erro),
      })
    } finally {
      setResolvendo(null)
    }
  }

  const confirmar = async () => {
    if (!alvo) return
    try {
      const resultado = await retomar.mutateAsync({
        ...(alvo.tipo === 'empresa'
          ? { companyId: alvo.grupo.companyId, portal: alvo.grupo.portal }
          : {}),
        confirmado: true,
      })
      toast.success('Notas recolocadas na fila', {
        description: `${resultado.retomados} nota(s) reenfileirada(s), ${resultado.ignorados} ignorada(s). O captcha pode voltar: nada é resolvido automaticamente.`,
      })
      setAlvo(null)
    } catch (erro) {
      toast.error('Falha ao retomar', {
        description: erro instanceof Error ? erro.message : String(erro),
      })
    }
  }

  return (
    <section aria-label="Captcha e requer-humano" className="space-y-1">
      <div className="flex min-w-0 items-center gap-2">
        <h3 className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-[var(--pv-text)]">
          <Hand className="h-3.5 w-3.5" aria-hidden />
          Captcha / requer humano
        </h3>
        <span className="min-w-0 truncate text-[10.5px] text-[var(--pv-faint)]">
          {(portais.length > 0 ? portais : ['SEFAZ-CE', 'SVRS']).join(' · ')} · {total} nota(s) ·{' '}
          {grupos.length} empresa(s)
        </span>
        {fila.isFetching ? (
          <Loader2
            className="h-3 w-3 shrink-0 animate-spin text-[var(--pv-faint)]"
            aria-label="Atualizando"
          />
        ) : null}
        {total > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto h-6 shrink-0 px-2 text-[10.5px] text-[var(--pv-muted)]"
            onClick={() => setAlvo({ tipo: 'todas' })}
          >
            <RotateCcw className="h-3 w-3" aria-hidden />
            Recolocar todas
          </Button>
        ) : null}
      </div>
      <p className="text-[10.5px] leading-snug text-[var(--pv-muted)]">
        {total > 0
          ? 'O captcha não é resolvido pelo aplicativo. Estas notas saíram da fila automática e só voltam por retomada. Resolva o captcha no portal com o certificado da empresa ou importe o XML manualmente na Central e depois retome.'
          : 'Nenhuma nota aguardando intervenção.'}
      </p>
      {fila.isLoading ? (
        <p aria-busy="true" className="text-[11px] text-[var(--pv-muted)]">
          Lendo a fila…
        </p>
      ) : fila.error ? (
        <p className="text-[11px] text-[var(--pv-danger)]">
          Não foi possível ler a fila. {(fila.error as Error).message}
        </p>
      ) : grupos.length > 0 ? (
        <ul className="max-h-56 divide-y divide-[var(--pv-border)] overflow-y-auto">
          {grupos.map((item) => {
            const resumo =
              item.motivos.length > 1
                ? `${item.motivos[0]} · +${item.motivos.length - 1}`
                : (item.motivos[0] ?? 'sem motivo registrado')
            return (
              <li
                key={item.companyId}
                className="flex min-w-0 items-center gap-2 py-1.5 text-[11px]"
              >
                <span
                  className="min-w-0 flex-1 truncate font-medium text-[var(--pv-text)]"
                  title={item.companyName ?? item.companyId}
                >
                  {item.companyName ?? item.companyId}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--pv-muted)]">
                  {item.total} nota(s)
                </span>
                <span
                  className="hidden min-w-0 max-w-[38%] truncate text-[10.5px] text-[var(--pv-faint)] sm:inline"
                  title={item.motivos.join('\n')}
                >
                  {resumo}
                </span>
                <span className="hidden shrink-0 text-[10.5px] font-medium text-[var(--pv-muted)] md:inline">
                  {item.portal}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 shrink-0 px-2 text-[10.5px] text-[var(--pv-muted)]"
                  aria-label={`Resolver o captcha de ${item.companyName ?? item.companyId} no portal`}
                  disabled={
                    resolver.isPending && resolvendo !== null && resolvendo !== item.companyId
                  }
                  onClick={() => void resolverNoPortal(item.companyId)}
                >
                  {resolver.isPending && resolvendo === item.companyId ? (
                    <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                  ) : (
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  )}
                  Resolver no portal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-6 shrink-0 px-2 text-[10.5px] text-[var(--pv-accent)]"
                  aria-label={`Retomar as notas de ${item.companyName ?? item.companyId}`}
                  onClick={() => setAlvo({ tipo: 'empresa', grupo: item })}
                >
                  Retomar
                </Button>
              </li>
            )
          })}
        </ul>
      ) : null}

      <Dialog open={alvo !== null} onOpenChange={(aberto) => (!aberto ? setAlvo(null) : null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Recolocar na fila</DialogTitle>
            <DialogDescription>
              {alvo?.tipo === 'empresa' ? (
                <>
                  Isto reenfileira {alvo.grupo.total} nota(s) de{' '}
                  <strong>{alvo.grupo.companyName ?? alvo.grupo.companyId}</strong> (
                  {alvo.grupo.portal}
                  ). O captcha NÃO é resolvido automaticamente: se {alvo.grupo.portal} exigir de
                  novo, elas voltam para requer-humano.
                </>
              ) : (
                <>
                  Isto reenfileira {total} nota(s) de {grupos.length} empresa(s). O captcha NÃO é
                  resolvido automaticamente: se o portal exigir de novo, elas voltam para
                  requer-humano.
                </>
              )}{' '}
              A retomada fica registrada na auditoria.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setAlvo(null)}>
              Cancelar
            </Button>
            <Button type="button" disabled={retomar.isPending} onClick={() => void confirmar()}>
              {retomar.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              )}
              Recolocar na fila
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
