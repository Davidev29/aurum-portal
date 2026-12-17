'use client'

import * as React from 'react'
import { CalendarRange, Download, Info, Loader2, RefreshCw } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DfeCombobox } from './dfe-combobox'
import { useClients, useSettings } from '@/lib/queries'
import type { BuscaModelo } from '@/lib/busca-notas-store'
import type { BuscaNotasOpcoes } from '@/lib/busca-notas'

/**
 * Opções da busca de notas: empresa (uma ou todas), modelos e período.
 *
 * O período é repassado a quem aceita filtro na consulta (ADN/NFS-e). A
 * distribuição da SEFAZ para NF-e/CT-e de ENTRADA é sequencial por NSU: não
 * existe consulta por período, então a tela explica isso em vez de prometer o
 * que a SEFAZ não entrega (recuperação histórica é o "Recuperar notas").
 */

interface ModeloOpcao {
  id: BuscaModelo
  label: string
  hint: string
}

/**
 * Escolhas separadas por direção: ENTRADA (distribuição DF-e), NFS-e no meio
 * e SAÍDA (emitidas, coletadas no SIGA). Cada grupo é independente.
 */
const GRUPOS_MODELOS: Array<{ titulo: string; descricao?: string; modelos: ModeloOpcao[] }> = [
  {
    titulo: 'Entrada',
    descricao: 'Notas recebidas pela empresa.',
    modelos: [
      {
        id: 'nfe',
        label: 'NF-e',
        hint: 'Distribuição DF-e · NF-e (55) e NFC-e (65) de entrada',
      },
      {
        id: 'cte',
        label: 'CT-e',
        hint: 'Distribuição CT-e · CT-e (57) e CT-e OS (67) de entrada',
      },
    ],
  },
  {
    titulo: 'NFS-e',
    descricao: 'ADN Contribuintes.',
    modelos: [{ id: 'nfse', label: 'NFS-e', hint: 'Notas tomadas e prestadas' }],
  },
  {
    titulo: 'Saída',
    descricao: 'Notas emitidas pela empresa no SIGA/SEFAZ-CE (só empresas com UF=CE).',
    modelos: [
      { id: 'saidaNfe', label: 'NF-e', hint: 'SIGA · NF-e (55) emitidas' },
      { id: 'saidaNfce', label: 'NFC-e', hint: 'SIGA · NFC-e (65) emitidas' },
    ],
  },
]

const MODELOS_TODOS = GRUPOS_MODELOS.flatMap((grupo) => grupo.modelos)

function competenciaAtual(): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date())
    if (/^\d{4}-\d{2}$/.test(fmt)) return fmt
  } catch {
    /* fallback abaixo */
  }
  return new Date().toISOString().slice(0, 7)
}

function addMonths(competencia: string, delta: number): string {
  const m = competencia.match(/^(\d{4})-(\d{2})$/)
  if (!m) return competencia
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export interface DfeBuscaNotasDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Empresa já selecionada na Central; o diálogo abre nela. */
  initialCompanyId?: string
  /** Execução em andamento: impede disparar uma segunda. */
  running?: boolean
  onConfirm: (opcoes: BuscaNotasOpcoes) => void
}

export function DfeBuscaNotasDialog({
  open,
  onOpenChange,
  initialCompanyId = '',
  running = false,
  onConfirm,
}: DfeBuscaNotasDialogProps) {
  const { data: clients } = useClients({ includePartners: true })
  const { data: settings } = useSettings()
  const nfseEnabled = settings?.nfseModuleEnabled !== false

  const [companyId, setCompanyId] = React.useState(initialCompanyId)
  const [modelos, setModelos] = React.useState<Set<BuscaModelo>>(
    () => new Set(MODELOS_TODOS.map((m) => m.id)),
  )
  const [periodoMode, setPeriodoMode] = React.useState<'tudo' | 'periodo'>('tudo')
  const [from, setFrom] = React.useState(() => addMonths(competenciaAtual(), -12))
  const [to, setTo] = React.useState(() => competenciaAtual())
  const [erro, setErro] = React.useState<string | null>(null)

  // Cada abertura parte do escopo atual da página e dos padrões (sem herdar
  // uma tentativa anterior que falhou).
  React.useEffect(() => {
    if (!open) return
    setCompanyId(initialCompanyId)
    setModelos(
      new Set(MODELOS_TODOS.filter((m) => m.id !== 'nfse' || nfseEnabled).map((m) => m.id)),
    )
    setPeriodoMode('tudo')
    setErro(null)
  }, [open, initialCompanyId, nfseEnabled])

  const empresaSelecionada = React.useMemo(
    () => (clients ?? []).find((client) => client.id === companyId) ?? null,
    [clients, companyId],
  )
  // O SIGA é da SEFAZ-CE: com empresa de outra UF (ou sem UF), a saída fica
  // desabilitada. Sem empresa escolhida o backend filtra por UF.
  const saidaHabilitada =
    !empresaSelecionada || (empresaSelecionada.uf ?? '').toUpperCase() === 'CE'

  React.useEffect(() => {
    if (saidaHabilitada) return
    setModelos((atual) => {
      if (!atual.has('saidaNfe') && !atual.has('saidaNfce')) return atual
      const next = new Set(atual)
      next.delete('saidaNfe')
      next.delete('saidaNfce')
      return next
    })
  }, [saidaHabilitada])

  const gruposVisiveis = React.useMemo(
    () =>
      GRUPOS_MODELOS.map((grupo) => ({
        ...grupo,
        modelos: grupo.modelos.filter((m) => m.id !== 'nfse' || nfseEnabled),
      })).filter((grupo) => grupo.modelos.length > 0),
    [nfseEnabled],
  )

  const toggleModelo = (id: BuscaModelo): void => {
    setModelos((atual) => {
      const next = new Set(atual)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selecionados = MODELOS_TODOS.filter((m) => modelos.has(m.id))
  const periodoAplicavel = selecionados.some(
    (m) => m.id === 'nfse' || m.id === 'saidaNfe' || m.id === 'saidaNfce',
  )
  const periodoIgnorado =
    periodoMode === 'periodo' && selecionados.some((m) => m.id === 'nfe' || m.id === 'cte')

  const handleConfirm = (): void => {
    if (selecionados.length === 0) {
      setErro('Escolha pelo menos um tipo de documento.')
      return
    }
    if (periodoMode === 'periodo') {
      if (!from || !to) {
        setErro('Informe as competências inicial e final do período.')
        return
      }
      if (from > to) {
        setErro('A competência inicial não pode ser maior que a final.')
        return
      }
    }
    onConfirm({
      companyId: companyId || null,
      modelos: selecionados.map((m) => m.id),
      periodo: periodoMode === 'periodo' ? { from, to } : null,
    })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="h-5 w-5 text-[var(--pv-accent)]" />
            Buscar novas notas
          </DialogTitle>
          <DialogDescription>
            Escolha de onde buscar: uma empresa ou todas, quais documentos e o período.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <section className="space-y-1.5">
            <span className="text-xs font-semibold text-[var(--pv-muted)]">Empresa</span>
            <DfeCombobox
              ariaLabel="Empresa da busca de notas"
              options={(clients ?? []).map((client) => ({
                id: client.id,
                name: client.name,
                document: client.document,
              }))}
              value={companyId}
              onChange={setCompanyId}
              allLabel="Todas as empresas"
              searchPlaceholder="Buscar empresa ou CNPJ…"
              hint={`${(clients ?? []).length} clientes cadastrados`}
              align="start"
            />
            <p className="text-[11px] text-[var(--pv-faint)]">
              {companyId
                ? 'A consulta roda somente para a empresa escolhida.'
                : 'Sem empresa escolhida, a consulta percorre todas as empresas ativas com CNPJ.'}
            </p>
          </section>

          <div className="space-y-3">
            {gruposVisiveis.map((grupo) => {
              const bloqueado = grupo.titulo === 'Saída' && !saidaHabilitada
              return (
                <fieldset key={grupo.titulo} className="space-y-1.5">
                  <legend className="text-xs font-semibold text-[var(--pv-muted)]">
                    {grupo.titulo}
                    {grupo.descricao ? (
                      <span className="ml-1 font-normal text-[var(--pv-faint)]">
                        · {grupo.descricao}
                      </span>
                    ) : null}
                  </legend>
                  <div className="grid gap-1.5">
                    {grupo.modelos.map((modelo) => {
                      const marcado = modelos.has(modelo.id) && !bloqueado
                      return (
                        <label
                          key={modelo.id}
                          className={`flex items-start gap-2.5 rounded-[var(--pv-radius-sm)] border px-3 py-2 transition-colors ${
                            bloqueado
                              ? 'cursor-not-allowed border-[var(--pv-border)] opacity-60'
                              : marcado
                                ? 'cursor-pointer border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)]/40'
                                : 'cursor-pointer border-[var(--pv-border)] hover:bg-[var(--pv-panel-2)]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={marcado}
                            disabled={bloqueado}
                            onChange={() => toggleModelo(modelo.id)}
                            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--pv-accent-solid)]"
                          />
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-[var(--pv-text)]">
                              {modelo.label}
                            </span>
                            <span className="block text-[11px] text-[var(--pv-muted)]">
                              {modelo.hint}
                              {bloqueado
                                ? ' Indisponível: a empresa selecionada não é do Ceará (UF≠CE).'
                                : ''}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </fieldset>
              )
            })}
          </div>

          <section className="space-y-1.5">
            <span className="text-xs font-semibold text-[var(--pv-muted)]">Período</span>
            <div className="flex flex-wrap items-end gap-2">
              <div
                role="group"
                aria-label="Modo do período"
                className="inline-flex overflow-hidden rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)]"
              >
                <button
                  type="button"
                  aria-pressed={periodoMode === 'tudo'}
                  onClick={() => setPeriodoMode('tudo')}
                  className={`px-3 py-1.5 text-xs font-semibold transition-colors ${
                    periodoMode === 'tudo'
                      ? 'bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)]'
                      : 'text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
                  }`}
                >
                  Tudo
                </button>
                <button
                  type="button"
                  aria-pressed={periodoMode === 'periodo'}
                  onClick={() => setPeriodoMode('periodo')}
                  className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold transition-colors ${
                    periodoMode === 'periodo'
                      ? 'bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)]'
                      : 'text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)]'
                  }`}
                >
                  <CalendarRange className="h-3.5 w-3.5" aria-hidden />
                  Período
                </button>
              </div>
              {periodoMode === 'periodo' ? (
                <>
                  <label className="flex flex-col gap-1 text-[11px] text-[var(--pv-muted)]">
                    De
                    <Input
                      type="month"
                      value={from}
                      onChange={(event) => setFrom(event.target.value)}
                      className="h-8 w-[130px] text-xs"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] text-[var(--pv-muted)]">
                    Até
                    <Input
                      type="month"
                      value={to}
                      onChange={(event) => setTo(event.target.value)}
                      className="h-8 w-[130px] text-xs"
                    />
                  </label>
                </>
              ) : null}
            </div>
            {periodoMode === 'periodo' ? (
              <p className="flex items-start gap-1.5 text-[11px] text-[var(--pv-faint)]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                {periodoAplicavel
                  ? 'O período filtra a NFS-e (ADN) e a exportação de saída no SIGA.'
                  : 'Nenhum tipo selecionado aceita filtro de período.'}
                {periodoIgnorado
                  ? ' NF-e/CT-e de entrada são consultadas por NSU (incremental) — o período não filtra a SEFAZ; para histórico use "Recuperar notas".'
                  : ''}
              </p>
            ) : (
              <p className="text-[11px] text-[var(--pv-faint)]">
                Tudo: consulta incremental a partir do último NSU salvo, drenando o que houver.
              </p>
            )}
          </section>

          {erro ? (
            <p role="alert" className="text-xs font-medium text-[var(--pv-danger)]">
              {erro}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={handleConfirm} disabled={running}>
            {running ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="h-4 w-4" />
            )}
            {running ? 'Buscando…' : 'Baixar notas'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
