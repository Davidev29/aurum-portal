'use client'

import * as React from 'react'
import { AlertTriangle, Ban, CheckCircle2, Clock3, Loader2 } from 'lucide-react'
import type { DfeColetaCandidato, DfeColetaProgresso } from '@/lib/dfe-api'
import { ROTULO_FASE } from '@/lib/dfe-transicoes'
import { percentualDaColeta, type TomPercentual } from '@/lib/dfe-percentual'

/**
 * Status de coleta de UMA nota, reativo à fila real (DF-e/SVRS, portal CE e
 * consulta de situação). O spinner só gira quando há trabalho acontecendo;
 * bloqueio/erro/conclusão têm ícone e rótulo próprios, com o motivo no title.
 */

const ROTULO = ROTULO_FASE

const TERMINAL = new Set<DfeColetaProgresso['fase']>(['concluido', 'sem-acesso', 'erro'])

const COR_BARRA: Record<TomPercentual, string> = {
  andamento: 'bg-[var(--pv-accent)]',
  espera: 'bg-[var(--pv-warning)]',
  sucesso: 'bg-[var(--pv-success)]',
  falha: 'bg-[var(--pv-danger)]',
  neutro: 'bg-[var(--pv-muted)]',
}

function horaCurta(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return null
  const hoje = new Date()
  const mesmoDia =
    d.getFullYear() === hoje.getFullYear() &&
    d.getMonth() === hoje.getMonth() &&
    d.getDate() === hoje.getDate()
  return mesmoDia
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      })
}

/** Status que ainda podem receber XML (a UI acompanha enquanto existirem). */
export function statusEmColeta(status: string | null | undefined): boolean {
  return status === 'COLETANDO' || status === 'RESUMO' || status === 'AGUARDANDO_CIENCIA'
}

export function DfeColetaStatus({
  status,
  progresso,
  arquivado = false,
  consultandoEmpresa = false,
}: {
  status: string
  progresso?: DfeColetaProgresso
  /** XML completo já está no acervo do cliente. */
  arquivado?: boolean
  /** Empresa do documento está com sincronização ativa no momento. */
  consultandoEmpresa?: boolean
}) {
  if (statusEmColeta(status)) {
    const fase: DfeColetaProgresso['fase'] =
      progresso?.fase ??
      (consultandoEmpresa ? 'consultando' : status === 'COLETANDO' ? 'na-fila' : 'aguardando')
    // O arquivo pode ter chegado antes de o documento ser atualizado. Enquanto
    // a linha ainda está em coleta, isso NÃO é um check verde final: é um
    // vínculo em andamento (e, se travar, o usuário vê que travou ali).
    const finalizando = fase === 'concluido' && statusEmColeta(status)
    const terminal = !finalizando && TERMINAL.has(fase)
    const girando = finalizando || fase === 'consultando' || fase === 'baixando'
    const Icone = finalizando
      ? Loader2
      : fase === 'erro'
        ? AlertTriangle
        : fase === 'sem-acesso'
          ? Ban
          : fase === 'concluido'
            ? CheckCircle2
            : fase === 'bloqueado' || fase === 'aguardando' || fase === 'na-fila'
              ? Clock3
              : Loader2
    const cor = finalizando
      ? 'text-[var(--pv-accent)]'
      : fase === 'erro'
        ? 'text-[var(--pv-danger)]'
        : fase === 'sem-acesso'
          ? 'text-[var(--pv-warning,#b45309)]'
          : fase === 'concluido'
            ? 'text-[var(--pv-success)]'
            : fase === 'bloqueado' || fase === 'aguardando'
              ? 'text-[var(--pv-muted)]'
              : 'text-[var(--pv-accent)]'
    const rotulo = finalizando ? 'Finalizando vínculo' : ROTULO[fase]
    const retoma = horaCurta(progresso?.proximaEm)
    const detalhe = progresso?.detalhe
    const titulo = [rotulo, detalhe, retoma ? `retoma ${retoma}` : null].filter(Boolean).join(' · ')
    // Barra miniatura com o percentual REAL: só cresce com evidência e nunca
    // inventa um número quando a causa é falha sem informação.
    const alvo = percentualDaColeta({ status, fase, arquivado })
    return (
      <span
        className="inline-flex min-w-0 items-center gap-1.5"
        title={titulo}
        data-coleta-fase={finalizando ? 'finalizando' : fase}
        data-coleta-pct={alvo.pct ?? undefined}
      >
        <Icone
          aria-hidden
          className={`h-3 w-3 shrink-0 ${cor} ${girando ? 'animate-spin motion-reduce:animate-none' : ''}`}
        />
        <span className="truncate font-medium text-[var(--pv-muted)]">{rotulo}</span>
        {!terminal && !finalizando && alvo.pct !== null && (
          <span
            aria-hidden
            className="h-0.5 w-10 shrink-0 overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
          >
            <span
              className={`block h-full rounded-full ${COR_BARRA[alvo.tom]}`}
              style={{ width: `${alvo.pct}%` }}
            />
          </span>
        )}
        {retoma && <span className="shrink-0 text-[10px] text-[var(--pv-faint)]">· {retoma}</span>}
      </span>
    )
  }
  if (status === 'COMPLETO') {
    return (
      <span className="inline-flex items-center gap-1 text-[var(--pv-success)]">
        <CheckCircle2 aria-hidden className="h-3 w-3" />
        Completo
      </span>
    )
  }
  if (status === 'CANCELADO' || status === 'DENEGADO') {
    return (
      <span className="inline-flex items-center gap-1 text-[var(--pv-danger)]">
        <Ban aria-hidden className="h-3 w-3" />
        {status === 'CANCELADO' ? 'Cancelado' : 'Denegado'}
      </span>
    )
  }
  return <span className="truncate">{status}</span>
}

const MODELO: Record<string, string> = {
  '55': 'NF-e',
  '65': 'NFC-e',
  '57': 'CT-e',
  '58': 'MDF-e',
  '67': 'CT-e OS',
}

function mascararChave(chave: string): string {
  return chave.length === 44 ? `${chave.slice(0, 6)}…${chave.slice(-4)}` : chave
}

/**
 * Legenda da nota candidata do momento: qual documento a fila de chaves está
 * processando agora (ou vai pegar em seguida) e em que ponto da fila ele está.
 * Sem candidato não renderiza nada — nunca inventa progresso.
 */
export function DfeColetaCandidatoLegenda({
  candidato,
}: {
  candidato?: DfeColetaCandidato | null
}) {
  if (!candidato) return null
  const modelo = MODELO[candidato.modelo] ?? `Modelo ${candidato.modelo}`
  const nota = [modelo, candidato.numero].filter(Boolean).join(' ')
  const rotulo = ROTULO[candidato.fase]
  const retoma = horaCurta(candidato.proximaEm)
  const titulo = [
    mascararChave(candidato.chaveAcesso),
    candidato.empresa,
    rotulo,
    candidato.detalhe,
    retoma ? `retoma ${retoma}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const Icone =
    candidato.fase === 'erro'
      ? AlertTriangle
      : candidato.fase === 'sem-acesso'
        ? Ban
        : candidato.fase === 'bloqueado' || candidato.fase === 'aguardando'
          ? Clock3
          : Loader2
  const cor =
    candidato.fase === 'erro'
      ? 'text-[var(--pv-danger)]'
      : candidato.fase === 'sem-acesso'
        ? 'text-[var(--pv-warning,#b45309)]'
        : candidato.fase === 'bloqueado' || candidato.fase === 'aguardando'
          ? 'text-[var(--pv-muted)]'
          : 'text-[var(--pv-accent)]'
  return (
    <span
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-[11px] text-[var(--pv-muted)]"
      title={titulo}
      data-coleta-candidato={candidato.fase}
    >
      <Icone
        aria-hidden
        className={`h-3 w-3 shrink-0 ${cor} ${candidato.executando ? 'animate-spin motion-reduce:animate-none' : ''}`}
      />
      <span className="shrink-0 font-semibold text-[var(--pv-text)]">
        {candidato.executando ? 'Agora' : 'Próxima'}:
      </span>
      <span className="shrink-0">{nota}</span>
      <span className="min-w-0 truncate" title={candidato.empresa}>
        {candidato.empresa}
      </span>
      <span className="shrink-0">· {rotulo}</span>
      <span className="shrink-0">
        · {candidato.posicao}/{candidato.naFila} na fila
      </span>
      {candidato.tentativas > 0 && (
        <span className="shrink-0">· tentativa {candidato.tentativas}</span>
      )}
      {retoma && <span className="shrink-0">· retoma {retoma}</span>}
    </span>
  )
}

/**
 * Barra de progresso real de UMA nota: percentual derivado de estado
 * persistido (nunca de tempo), com rótulo e tom. `pct` nulo aparece como
 * indeterminado, não como zero.
 */
export function DfeColetaBarra({
  status,
  progresso,
  arquivado = false,
  className,
}: {
  status: string
  progresso?: DfeColetaProgresso
  arquivado?: boolean
  className?: string
}) {
  const alvo = percentualDaColeta({ status, fase: progresso?.fase ?? null, arquivado })
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={alvo.pct ?? undefined}
      aria-valuetext={`${alvo.rotulo}${alvo.pct === null ? '' : ` (${alvo.pct}%)`}`}
      className={`flex min-w-0 flex-1 items-center gap-2 ${className ?? ''}`}
    >
      <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--pv-panel-2)]">
        {alvo.pct === null ? (
          <span className={`block h-full w-1/3 rounded-full opacity-60 ${COR_BARRA[alvo.tom]}`} />
        ) : (
          <span
            className={`block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none ${COR_BARRA[alvo.tom]}`}
            style={{ width: `${alvo.pct}%` }}
          />
        )}
      </span>
      <span className="w-9 shrink-0 text-right text-[10px] font-semibold tabular-nums text-[var(--pv-muted)]">
        {alvo.pct === null ? '—' : `${alvo.pct}%`}
      </span>
      <span
        className="min-w-0 max-w-[45%] truncate text-[10.5px] text-[var(--pv-muted)]"
        title={alvo.rotulo}
      >
        {alvo.rotulo}
      </span>
    </div>
  )
}
