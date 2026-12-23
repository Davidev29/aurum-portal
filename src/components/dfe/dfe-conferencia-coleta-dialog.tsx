'use client'

import * as React from 'react'
import { Ban, CheckCircle2, Loader2, Pause, Play } from 'lucide-react'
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
import { percentualDaColeta, type PercentualColeta } from '@/lib/dfe-percentual'
import { DfeColetaBarra, DfeColetaCandidatoLegenda, statusEmColeta } from './dfe-coleta-status'

/**
 * Central de conferência da coleta: mostra, por nota, a fase REAL vinda das
 * filas (DF-e/SVRS, portal e consulta de situação) e um resumo honesto.
 *
 * A barra de cada nota usa estado persistido: 100% só com o XML arquivado no
 * acervo do cliente. Uma nota recém-concluída permanece na janela por um
 * minuto para o 100% ser visto antes de sair da lista.
 */

export interface DfeConferenciaLinha {
  chaveAcesso: string
  modelo: string | null
  empresa: string
  direcao?: string | null
  status: string
  arquivado: boolean
}

type Bucket = 'andamento' | 'espera' | 'falhas' | 'resolvidas'
type Filtro = 'todas' | Bucket

/** Tempo que uma nota concluída fica visível na conferência. */
const RECENTE_MS = 60_000

const ROTULO_BUCKET: Record<Bucket, string> = {
  andamento: 'Em andamento',
  espera: 'Aguardando',
  falhas: 'Falhas',
  resolvidas: 'Resolvidas',
}

function bucketDoPercentual(percentual: PercentualColeta): Bucket {
  if (percentual.pct === 100) return 'resolvidas'
  if (percentual.tom === 'falha') return 'falhas'
  if (percentual.tom === 'espera' || percentual.tom === 'neutro') return 'espera'
  return 'andamento'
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
  const anterioresRef = React.useRef(new Map<string, string>())
  const [recentes, setRecentes] = React.useState<Map<string, number>>(() => new Map())

  // Reset ao reabrir: sempre ao vivo, sem herdar pausa/filtro antigos.
  React.useEffect(() => {
    if (open) {
      setPausado(false)
      setFiltro('todas')
      return
    }
    anterioresRef.current.clear()
    setRecentes(new Map())
  }, [open])

  // Nota que termina (COLETANDO → COMPLETO) fica um minuto na conferência:
  // sem isso ela sairia da lista exatamente quando a barra chega a 100%.
  React.useEffect(() => {
    if (!open) return
    const agora = Date.now()
    const concluidas: string[] = []
    for (const linha of linhas) {
      const antes = anterioresRef.current.get(linha.chaveAcesso)
      if (antes !== undefined && antes !== 'COMPLETO' && linha.status === 'COMPLETO') {
        concluidas.push(linha.chaveAcesso)
      }
      anterioresRef.current.set(linha.chaveAcesso, linha.status)
    }
    if (concluidas.length === 0) return
    setRecentes((prev) => {
      const proximo = new Map(prev)
      for (const chave of concluidas) if (!proximo.has(chave)) proximo.set(chave, agora)
      return proximo
    })
  }, [open, linhas])

  // Expira a janela mesmo sem novas linhas.
  React.useEffect(() => {
    if (!open || recentes.size === 0) return
    const timer = setInterval(() => {
      const agora = Date.now()
      setRecentes((prev) => {
        const proximo = new Map(prev)
        let mudou = false
        for (const [chave, em] of proximo) {
          if (agora - em > RECENTE_MS) {
            proximo.delete(chave)
            mudou = true
          }
        }
        return mudou ? proximo : prev
      })
    }, 5_000)
    return () => clearInterval(timer)
  }, [open, recentes.size])

  const relevantes = React.useMemo(
    () => linhas.filter((l) => statusEmColeta(l.status) || recentes.has(l.chaveAcesso)),
    [linhas, recentes],
  )
  const chaves = React.useMemo(() => relevantes.map((l) => l.chaveAcesso), [relevantes])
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
      relevantes.map((l) => {
        const p = mapa.get(l.chaveAcesso) ?? null
        const percentual = percentualDaColeta({
          status: l.status,
          fase: p?.fase ?? null,
          arquivado: l.arquivado,
        })
        return { ...l, progresso: p, percentual, bucket: bucketDoPercentual(percentual) }
      }),
    [relevantes, mapa],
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
              <li key={i.chaveAcesso} className="min-w-0 space-y-1.5 py-2.5">
                <div className="flex min-w-0 items-center gap-x-3 gap-y-1">
                  <code
                    className="shrink-0 font-mono text-[11px] font-semibold text-[var(--pv-text)]"
                    title={i.chaveAcesso}
                  >
                    {mascararChave(i.chaveAcesso)}
                  </code>
                  <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">
                    {modeloLabel(i.modelo)}
                  </Badge>
                  {i.direcao && i.direcao !== 'INDETERMINADA' && (
                    <span className="shrink-0 text-[10px] uppercase tracking-wide text-[var(--pv-faint)]">
                      {i.direcao}
                    </span>
                  )}
                  <span
                    className="min-w-0 flex-1 truncate text-[11px] text-[var(--pv-muted)]"
                    title={i.empresa}
                  >
                    {i.empresa}
                  </span>
                  {i.bucket === 'resolvidas' && (
                    <CheckCircle2
                      aria-label="Nota arquivada"
                      className="h-3 w-3 shrink-0 text-[var(--pv-success)]"
                    />
                  )}
                  {i.bucket === 'falhas' && (
                    <Ban
                      aria-label="Falha na coleta"
                      className="h-3 w-3 shrink-0 text-[var(--pv-warning,#b45309)]"
                    />
                  )}
                </div>
                <DfeColetaBarra
                  status={i.status}
                  progresso={i.progresso ?? undefined}
                  arquivado={i.arquivado}
                />
                {i.progresso?.detalhe && (
                  <p
                    className="truncate text-[10.5px] text-[var(--pv-faint)]"
                    title={i.progresso.detalhe}
                  >
                    {i.progresso.detalhe}
                  </p>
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
