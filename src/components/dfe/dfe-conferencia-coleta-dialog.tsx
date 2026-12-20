'use client'

import * as React from 'react'
import { Ban, CheckCircle2, Clock3, Loader2, Pause, Play } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useDfeColetaCandidato, useDfeColetaProgresso } from '@/lib/dfe-queries'
import { useDfeChaveCounts } from '@/lib/dfe-recovery-queries'
import type { DfeColetaProgresso } from '@/lib/dfe-api'
import { DfeColetaCandidatoLegenda, DfeColetaStatus } from './dfe-coleta-status'

/**
 * Central de conferência da coleta: mostra, por nota, a fase REAL vinda das
 * filas (DF-e/SVRS, portal e consulta de situação) e um resumo honesto.
 *
 * Porcentagem só quando o denominador é real (notas desta janela). Nunca
 * inventa progresso de bytes: a SEFAZ não informa o tamanho antes de entregar.
 */

export interface DfeConferenciaLinha {
  chaveAcesso: string
  modelo: string | null
  empresa: string
  direcao?: string | null
}

type Bucket = 'andamento' | 'espera' | 'falhas' | 'resolvidas'
type Filtro = 'todas' | Bucket

const ROTULO_BUCKET: Record<Bucket, string> = {
  andamento: 'Em andamento',
  espera: 'Aguardando',
  falhas: 'Falhas',
  resolvidas: 'Resolvidas',
}

function bucketDe(progresso: DfeColetaProgresso | null): Bucket {
  const fase = progresso?.fase
  if (!fase) return 'espera'
  if (fase === 'na-fila' || fase === 'consultando' || fase === 'baixando') return 'andamento'
  if (fase === 'aguardando' || fase === 'bloqueado') return 'espera'
  if (fase === 'erro' || fase === 'sem-acesso') return 'falhas'
  return 'resolvidas'
}

function mascararChave(chave: string): string {
  return chave.length === 44 ? `${chave.slice(0, 6)}…${chave.slice(-4)}` : chave
}

function modeloLabel(modelo: string | null): string {
  if (modelo === '65') return 'NFC-e'
  if (modelo === '57') return 'CT-e'
  if (modelo === '67') return 'CT-e OS'
  if (modelo === '58') return 'MDF-e'
  return 'NF-e'
}

export function DfeConferenciaColetaDialog({
  open,
  onOpenChange,
  companyId,
  linhas,
  onAbrirRecuperacao,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  companyId?: string | null
  linhas: DfeConferenciaLinha[]
  onAbrirRecuperacao?: () => void
}) {
  const [pausado, setPausado] = React.useState(false)
  const [filtro, setFiltro] = React.useState<Filtro>('todas')

  // Reset ao reabrir: sempre ao vivo, sem herdar pausa/filtro antigos.
  React.useEffect(() => {
    if (open) {
      setPausado(false)
      setFiltro('todas')
    }
  }, [open])

  const chaves = React.useMemo(() => linhas.map((l) => l.chaveAcesso), [linhas])
  const { data: progresso, isLoading } = useDfeColetaProgresso(
    companyId,
    chaves,
    open && !pausado && chaves.length > 0,
  )
  const { data: counts } = useDfeChaveCounts(companyId, open, 2_500)
  const { data: candidato } = useDfeColetaCandidato(companyId, open && !pausado)

  const mapa = React.useMemo(
    () => new Map((progresso ?? []).map((p) => [p.chaveAcesso, p])),
    [progresso],
  )
  const itens = React.useMemo(
    () =>
      linhas.map((l) => {
        const p = mapa.get(l.chaveAcesso) ?? null
        return { ...l, progresso: p, bucket: bucketDe(p) }
      }),
    [linhas, mapa],
  )

  const porBucket = React.useMemo(() => {
    const out: Record<Bucket, number> = { andamento: 0, espera: 0, falhas: 0, resolvidas: 0 }
    for (const i of itens) out[i.bucket] += 1
    return out
  }, [itens])

  const total = itens.length
  // Denominador real = notas desta janela. Abaixo de 3 não vale barra.
  const pct = total >= 3 ? Math.round((porBucket.resolvidas / total) * 100) : null
  const visiveis = filtro === 'todas' ? itens : itens.filter((i) => i.bucket === filtro)
  const tudoParado = total > 0 && porBucket.espera + porBucket.falhas === total

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-hidden p-0">
        <DialogHeader className="border-b border-[var(--pv-border)] px-5 py-4">
          <DialogTitle>Central de conferência da coleta</DialogTitle>
          <DialogDescription>
            NF-e/NFC-e de entrada e saída · acompanhamento ao vivo das filas de coleta
          </DialogDescription>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
            <Badge variant={pausado ? 'secondary' : 'teal'}>
              {pausado ? 'Pausado' : 'Ao vivo · atualiza a cada 4 s'}
            </Badge>
            <span className="text-[var(--pv-muted)]">
              {companyId && companyId !== 'all' ? 'Empresa filtrada' : 'Todas as empresas'}
            </span>
          </div>
          <div className="mt-1.5">
            <DfeColetaCandidatoLegenda candidato={candidato} />
          </div>
        </DialogHeader>

        <div
          className="space-y-4 overflow-y-auto px-5 py-4"
          style={{ maxHeight: 'calc(92vh - 170px)' }}
        >
          <section aria-label="Resumo da coleta" className="space-y-2">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <p className="text-sm font-semibold text-[var(--pv-text)]">
                {pct === null
                  ? `${total} nota(s) na janela de conferência`
                  : `${porBucket.resolvidas} de ${total} notas saíram da fila`}
              </p>
              <span className="text-xs text-[var(--pv-muted)]">
                {porBucket.resolvidas} resolvida(s) · {porBucket.andamento} em andamento ·{' '}
                {porBucket.espera} aguardando · {porBucket.falhas} falha(s)
              </span>
            </div>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct ?? undefined}
              aria-valuetext={
                pct === null ? 'Coleta em andamento' : `${porBucket.resolvidas} de ${total} notas`
              }
              className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
            >
              {pct === null ? (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-[var(--pv-accent)] motion-reduce:animate-none" />
              ) : (
                <div
                  className="h-full rounded-full bg-[var(--pv-accent)] transition-[width] duration-500 motion-reduce:transition-none"
                  style={{ width: `${pct}%` }}
                />
              )}
            </div>
            {tudoParado && (
              <p className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-3 py-2 text-xs text-[var(--pv-muted)]">
                Todas as notas aguardam a SEFAZ ou uma nova tentativa. Nada a fazer agora: a fila
                retoma sozinha no horário indicado em cada nota.
              </p>
            )}
            {counts && (
              <p className="text-[11px] text-[var(--pv-muted)]">
                Histórico da fila de recuperação: na fila {counts.pendentes} · processando{' '}
                {counts.processando} · baixadas {counts.baixados} · portal {counts.portal} · não
                encontradas {counts.naoEncontrados} · erros {counts.erros}
              </p>
            )}
          </section>

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar por situação">
            {(['todas', 'andamento', 'espera', 'falhas', 'resolvidas'] as Filtro[]).map((f) => {
              const n = f === 'todas' ? total : porBucket[f as Bucket]
              return (
                <Button
                  key={f}
                  size="sm"
                  variant={filtro === f ? 'default' : 'secondary'}
                  aria-pressed={filtro === f}
                  onClick={() => setFiltro(f)}
                  className="h-7 px-2.5 text-xs"
                >
                  {f === 'todas' ? 'Todas' : ROTULO_BUCKET[f as Bucket]} ({n})
                </Button>
              )
            })}
          </div>

          <ul aria-busy={isLoading} className="divide-y divide-[var(--pv-border)]">
            {isLoading && itens.length === 0 && (
              <li className="flex items-center gap-2 py-6 text-xs text-[var(--pv-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                Lendo o progresso da coleta…
              </li>
            )}
            {!isLoading && visiveis.length === 0 && (
              <li className="py-6 text-xs text-[var(--pv-muted)]">
                Nenhuma coleta nesta janela. A fila está vazia ou os documentos já foram concluídos.
              </li>
            )}
            {visiveis.map((i) => (
              <li
                key={i.chaveAcesso}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5"
              >
                <code
                  className="font-mono text-[11px] font-semibold text-[var(--pv-text)]"
                  title={i.chaveAcesso}
                >
                  {mascararChave(i.chaveAcesso)}
                </code>
                <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                  {modeloLabel(i.modelo)}
                </Badge>
                {i.direcao && i.direcao !== 'INDETERMINADA' && (
                  <span className="text-[10px] uppercase tracking-wide text-[var(--pv-faint)]">
                    {i.direcao}
                  </span>
                )}
                <span className="truncate text-[11px] text-[var(--pv-muted)]">{i.empresa}</span>
                <span className="ml-auto flex items-center gap-2">
                  <DfeColetaStatus status="COLETANDO" progresso={i.progresso ?? undefined} />
                  {!i.progresso && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--pv-faint)]">
                      <Clock3 className="h-3 w-3" />
                      sem informação ainda
                    </span>
                  )}
                  {i.bucket === 'resolvidas' && (
                    <CheckCircle2 className="h-3 w-3 text-[var(--pv-success)]" />
                  )}
                  {i.bucket === 'falhas' && (
                    <Ban className="h-3 w-3 text-[var(--pv-warning,#b45309)]" />
                  )}
                </span>
                {i.progresso?.detalhe && (
                  <span className="w-full truncate text-[10.5px] text-[var(--pv-faint)]">
                    {i.progresso.detalhe}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--pv-border)] px-5 py-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setPausado((p) => !p)}
            className="h-8 text-xs"
          >
            {pausado ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {pausado ? 'Retomar atualização' : 'Pausar atualização'}
          </Button>
          <div className="flex items-center gap-2">
            {onAbrirRecuperacao && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  onOpenChange(false)
                  onAbrirRecuperacao()
                }}
                className="h-8 text-xs"
              >
                Abrir recuperação
              </Button>
            )}
            <Button size="sm" onClick={() => onOpenChange(false)} className="h-8 text-xs">
              Fechar
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
