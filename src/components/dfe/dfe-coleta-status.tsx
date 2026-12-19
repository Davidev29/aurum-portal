'use client'

import * as React from 'react'
import { AlertTriangle, Ban, CheckCircle2, Clock3, Loader2 } from 'lucide-react'
import type { DfeColetaProgresso } from '@/lib/dfe-api'

/**
 * Status de coleta de UMA nota, reativo à fila real (DF-e/SVRS, portal CE e
 * consulta de situação). O spinner só gira quando há trabalho acontecendo;
 * bloqueio/erro/conclusão têm ícone e rótulo próprios, com o motivo no title.
 */

const ROTULO: Record<DfeColetaProgresso['fase'], string> = {
  'na-fila': 'Na fila',
  consultando: 'Consultando SEFAZ',
  baixando: 'Baixando XML',
  aguardando: 'Aguardando XML',
  bloqueado: 'Aguardando SEFAZ',
  concluido: 'XML recebido',
  'sem-acesso': 'Sem acesso automático',
  erro: 'Falhou',
}

const TERMINAL = new Set<DfeColetaProgresso['fase']>(['concluido', 'sem-acesso', 'erro'])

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
}: {
  status: string
  progresso?: DfeColetaProgresso
}) {
  if (statusEmColeta(status)) {
    const fase: DfeColetaProgresso['fase'] =
      progresso?.fase ?? (status === 'COLETANDO' ? 'na-fila' : 'aguardando')
    // O arquivo pode ter chegado antes de o documento ser atualizado. Enquanto
    // a linha ainda está em coleta, isso NÃO é um check verde final: é um
    // vínculo em andamento (e, se travar, o usuário vê que travou ali).
    const finalizando = fase === 'concluido' && statusEmColeta(status)
    const terminal = !finalizando && TERMINAL.has(fase)
    const girando =
      finalizando ||
      (!terminal && (fase === 'na-fila' || fase === 'consultando' || fase === 'baixando'))
    const Icone = finalizando
      ? Loader2
      : fase === 'erro'
        ? AlertTriangle
        : fase === 'sem-acesso'
          ? Ban
          : fase === 'concluido'
            ? CheckCircle2
            : fase === 'bloqueado' || fase === 'aguardando'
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
    return (
      <span
        className="inline-flex min-w-0 items-center gap-1.5"
        title={titulo}
        data-coleta-fase={finalizando ? 'finalizando' : fase}
      >
        <Icone
          aria-hidden
          className={`h-3 w-3 shrink-0 ${cor} ${girando ? 'animate-spin motion-reduce:animate-none' : ''}`}
        />
        <span className="truncate font-medium text-[var(--pv-muted)]">{rotulo}</span>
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
