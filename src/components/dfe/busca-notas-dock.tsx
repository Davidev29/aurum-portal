'use client'

import * as React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  FileText,
  KeyRound,
  Loader2,
  Receipt,
  RefreshCw,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useBuscaNotasStore, type BuscaPasso } from '@/lib/busca-notas-store'

/**
 * "Toast fixo" da busca de novas notas: um único painel persistente (nunca
 * uma pilha de toasts) com as empresas e a quantidade de notas novas por
 * modelo, loadings elegantes e feedback tátil a cada atualização.
 *
 * Montado no AppShell: continua visível mesmo se o usuário sair da Central,
 * porque o fluxo roda no módulo (`busca-notas.ts`) e o estado vive no store.
 */

function PassoIcon({ passo }: { passo: BuscaPasso }) {
  if (passo.status === 'rodando') {
    return <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
  }
  if (passo.status === 'ok') {
    return (
      <CheckCircle2 className="pv-anim-check-pop h-3 w-3 text-[var(--pv-success)]" aria-hidden />
    )
  }
  if (passo.status === 'erro') {
    return <AlertCircle className="h-3 w-3 text-[var(--pv-danger)]" aria-hidden />
  }
  return <span className="h-1.5 w-1.5 rounded-full bg-[var(--pv-faint)]" aria-hidden />
}

function modeloIcone(modelo: string): React.ReactNode {
  if (modelo === 'nfse') return <Receipt className="h-3 w-3" aria-hidden />
  if (modelo === 'saidaNfe' || modelo === 'saidaNfce' || modelo === 'saida')
    return <KeyRound className="h-3 w-3" aria-hidden />
  return <FileText className="h-3 w-3" aria-hidden />
}

const MODELO_LABEL: Record<string, string> = {
  nfe: 'NF-e',
  cte: 'CT-e',
  nfse: 'NFS-e',
  saidaNfe: 'Saída',
  saidaNfce: 'Saída',
  saida: 'Saída',
}

export function BuscaNotasDock() {
  // Resumo por padrão; a lista de empresas só abre a pedido.
  const [expandido, setExpandido] = React.useState(false)
  const listaId = React.useId()
  const visivel = useBuscaNotasStore((s) => s.visivel)
  const executando = useBuscaNotasStore((s) => s.executando)
  const escopo = useBuscaNotasStore((s) => s.escopo)
  const passos = useBuscaNotasStore((s) => s.passos)
  const totalNotas = useBuscaNotasStore((s) => s.totalNotas)
  const erros = useBuscaNotasStore((s) => s.erros)
  const empresas = useBuscaNotasStore((s) => s.empresas)
  const ordem = useBuscaNotasStore((s) => s.ordem)
  const limpar = useBuscaNotasStore((s) => s.limpar)
  const sigaResultado = useBuscaNotasStore((s) => s.sigaResultado)
  const abrirSigaModal = useBuscaNotasStore((s) => s.abrirSigaModal)

  const derivados = React.useMemo(() => {
    const passoRodando = passos.find((p) => p.status === 'rodando')
    const concluidos = passos.filter((p) => p.status === 'ok' || p.status === 'erro').length
    const progresso = passos.length > 0 ? Math.round((concluidos / passos.length) * 100) : 0
    return { passoRodando, progresso }
  }, [passos])
  const { passoRodando, progresso } = derivados

  // Mantém o painel recolhido fora do ar enquanto nada foi iniciado.
  if (!visivel) return null

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label="Busca de novas notas"
      className="pv-anim-slide-up fixed bottom-3 right-3 z-[var(--pv-z-toast)] flex w-[min(340px,calc(100vw-20px))] flex-col overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border-strong)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow-float)]"
    >
      {/* Cabeçalho: identidade + total + fechar */}
      <header className="flex items-center gap-2 border-b border-[var(--pv-border-subtle)] bg-[var(--pv-panel-2)]/70 px-3 py-2">
        <span
          className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${
            executando
              ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
              : 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)] text-[var(--pv-success)]'
          }`}
        >
          {executando ? (
            <RefreshCw className="h-3 w-3 animate-spin" aria-hidden />
          ) : (
            <CheckCircle2 className="pv-anim-check-pop h-3 w-3" aria-hidden />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold tracking-tight text-[var(--pv-text)]">
            {executando ? 'Buscando novas notas' : 'Busca concluída'}
          </p>
          <p className="truncate text-[10px] text-[var(--pv-muted)]">
            {executando
              ? `${passoRodando?.label ?? 'Preparando…'} · ${escopo ?? 'todas as empresas'}`
              : `${ordem.length} empresa(s) · ${totalNotas} nota(s) nova(s)${erros > 0 ? ` · ${erros} alerta(s)` : ''}`}
          </p>
        </div>
        <span
          key={totalNotas}
          className="pv-anim-check-pop pv-num shrink-0 rounded-full bg-[var(--pv-accent-solid)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--pv-on-accent)]"
        >
          {totalNotas}
        </span>
        {sigaResultado ? (
          <Button
            size="sm"
            variant="outline"
            aria-label="Ver chaves descobertas no SIGA"
            title="Ver chaves descobertas no SIGA"
            onClick={() => abrirSigaModal()}
            className="h-6 gap-1 px-2 text-[9.5px]"
          >
            <KeyRound className="h-3 w-3" aria-hidden />
            Ver chaves
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={ordem.length === 0}
          aria-expanded={expandido}
          aria-controls={listaId}
          aria-label={expandido ? 'Recolher empresas consultadas' : 'Expandir empresas consultadas'}
          title={expandido ? 'Recolher empresas consultadas' : 'Expandir empresas consultadas'}
          onClick={() => setExpandido((atual) => !atual)}
        >
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform duration-300 ease-[var(--pv-ease-out-expo)] ${
              expandido ? 'rotate-180' : ''
            }`}
            aria-hidden
          />
        </Button>
        {!executando ? (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={limpar}
            title="Fechar"
            aria-label="Fechar busca de novas notas"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </Button>
        ) : null}
      </header>

      {/* Passos + barra de progresso */}
      <div className="space-y-1 border-b border-[var(--pv-border-subtle)] px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {passos.map((passo) => (
            <span
              key={passo.id}
              data-passo={passo.id}
              data-status={passo.status}
              title={passo.mensagem}
              className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-semibold transition-colors ${
                passo.status === 'rodando'
                  ? 'border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]'
                  : passo.status === 'ok'
                    ? 'border-[var(--pv-success-border)] bg-[var(--pv-success-soft)]/60 text-[var(--pv-success)]'
                    : passo.status === 'erro'
                      ? 'border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)]/60 text-[var(--pv-danger)]'
                      : 'border-[var(--pv-border-subtle)] text-[var(--pv-faint)]'
              }`}
            >
              <PassoIcon passo={passo} />
              {passo.label}
              {passo.notas > 0 ? (
                <strong key={passo.notas} className="pv-anim-check-pop tabular-nums">
                  {passo.notas}
                </strong>
              ) : null}
            </span>
          ))}
        </div>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progresso}
          aria-label="Progresso da busca de novas notas"
          className="pv-step-liquid h-1 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${
              executando ? 'bg-[var(--pv-accent-solid)]' : 'bg-[var(--pv-success-solid)]'
            }`}
            style={{ width: `${Math.max(progresso, executando ? 6 : 0)}%` }}
          />
          {executando ? <span className="pv-step-wave" aria-hidden /> : null}
        </div>
      </div>

      {/* Empresas + notas novas por modelo: detalhe opcional, animado por altura. */}
      <div
        id={listaId}
        aria-hidden={!expandido}
        className={`grid transition-[grid-template-rows,opacity] duration-300 ease-[var(--pv-ease-out-expo)] ${
          expandido ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          {ordem.length > 0 ? (
            <ul className="pv-scroll max-h-36 divide-y divide-[var(--pv-border-subtle)] overflow-y-auto">
              {ordem.map((companyId) => {
                const empresa = empresas[companyId]
                if (!empresa) return null
                const modelos = (
                  Object.entries(empresa.notas) as Array<[keyof typeof empresa.notas, number]>
                ).filter(([, qtd]) => qtd > 0)
                return (
                  <li key={companyId} className="flex items-center gap-2 px-3 py-1">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        empresa.erro
                          ? 'bg-[var(--pv-danger)]'
                          : modelos.length > 0
                            ? 'bg-[var(--pv-success)]'
                            : 'animate-pulse bg-[var(--pv-accent-solid)]'
                      }`}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium text-[var(--pv-text)]">
                      {empresa.nome}
                    </span>
                    {modelos.map(([modelo, qtd]) => (
                      <span
                        key={`${modelo}-${qtd}`}
                        className="pv-anim-check-pop inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--pv-panel-2)] px-1.5 py-0.5 text-[9.5px] font-semibold tabular-nums text-[var(--pv-muted)]"
                        title={MODELO_LABEL[modelo] ?? modelo}
                      >
                        {modeloIcone(modelo)}
                        {qtd}
                      </span>
                    ))}
                    {empresa.erro ? (
                      <span
                        className="max-w-[110px] shrink-0 truncate text-[9.5px] text-[var(--pv-danger)]"
                        title={empresa.erro}
                      >
                        {empresa.erro}
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : executando ? (
            <div className="flex items-center gap-2 px-3 py-2 text-[10.5px] text-[var(--pv-muted)]">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
              Montando a lista de empresas…
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  )
}
