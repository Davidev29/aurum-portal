'use client'

import * as React from 'react'
import {
  AlertTriangle,
  CalendarDays,
  Check,
  ChevronLeft,
  FileText,
  FileWarning,
  Loader2,
  Plus,
  X,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { DfeCombobox } from './dfe-combobox'
import { useClients } from '@/lib/queries'
import { useDfeRelatorioOpcoes, useGerarRelatorioDfe } from '@/lib/dfe-queries'
import { errorMessage } from '@/lib/api'
import type {
  DfeRelatorioFiltroInput,
  DfeRelatorioModeloOpcao,
  DfeRelatorioResultadoView,
} from '@/lib/dfe-api'

/**
 * Relatórios customizados da Central de documentos fiscais.
 *
 * O operador escolhe empresa, período (mês, intervalo, dias específicos),
 * modelos, direção e o que incluir; o main monta o PDF (capa + sumário +
 * seção por modelo + documentos oficiais ou ficha com a chave) e devolve o
 * arquivo pronto. O modal é o único lugar com efeito: nada é gravado sem o
 * clique em "Gerar relatório".
 */

interface DfeRelatoriosDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Empresa já escolhida na Central (opcional). */
  initialCompanyId?: string
}

type PeriodoModo = 'preset' | 'intervalo' | 'dias'
type Preset = 'mes-atual' | 'mes-anterior' | '90d' | 'ano'
type DirecaoFiltro = 'ALL' | 'ENTRADA' | 'SAIDA'

const PRESETS: Array<{ id: Preset; label: string }> = [
  { id: 'mes-atual', label: 'Este mês' },
  { id: 'mes-anterior', label: 'Mês passado' },
  { id: '90d', label: 'Últimos 90 dias' },
  { id: 'ano', label: 'Este ano' },
]

function ymd(date: Date): string {
  const ano = date.getFullYear()
  const mes = String(date.getMonth() + 1).padStart(2, '0')
  const dia = String(date.getDate()).padStart(2, '0')
  return `${ano}-${mes}-${dia}`
}

function intervaloDoPreset(preset: Preset): { fromDate: string; toDate: string } {
  const hoje = new Date()
  if (preset === 'mes-atual') {
    return {
      fromDate: ymd(new Date(hoje.getFullYear(), hoje.getMonth(), 1)),
      toDate: ymd(new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0)),
    }
  }
  if (preset === 'mes-anterior') {
    return {
      fromDate: ymd(new Date(hoje.getFullYear(), hoje.getMonth() - 1, 1)),
      toDate: ymd(new Date(hoje.getFullYear(), hoje.getMonth(), 0)),
    }
  }
  if (preset === '90d') {
    const inicio = new Date(hoje)
    inicio.setDate(inicio.getDate() - 89)
    return { fromDate: ymd(inicio), toDate: ymd(hoje) }
  }
  return { fromDate: ymd(new Date(hoje.getFullYear(), 0, 1)), toDate: ymd(hoje) }
}

function formatMoeda(centavos: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
    (centavos ?? 0) / 100,
  )
}

function formatDia(ymdValue: string): string {
  const [ano, mes, dia] = ymdValue.split('-')
  return dia && mes && ano ? `${dia}/${mes}/${ano}` : ymdValue
}

function baixarBase64(base64: string, filename: string): void {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}

/** Controle segmentado acessível (um valor por vez). */
function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T
  onChange: (value: T) => void
  options: Array<{ id: T; label: string }>
  ariaLabel: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-1"
    >
      {options.map((option) => {
        const active = option.id === value
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.id)}
            className={
              active
                ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-on-accent)]'
                : 'pv-pressable rounded-full px-3 py-1.5 text-xs font-semibold text-[var(--pv-muted)] hover:bg-[var(--pv-panel)] hover:text-[var(--pv-text)]'
            }
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

function FieldLabel({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return (
    <label
      htmlFor={htmlFor}
      className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-muted)]"
    >
      {children}
    </label>
  )
}

function ModeloChip({
  opcao,
  selected,
  onToggle,
}: {
  opcao: DfeRelatorioModeloOpcao
  selected: boolean
  onToggle: () => void
}) {
  const vazio = opcao.documentos === 0
  const disabled = vazio && !selected
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onToggle}
      title={
        vazio
          ? `${opcao.label}: nenhum documento no período/direção escolhidos`
          : `${opcao.label}: ${opcao.documentos} documento(s) · ${opcao.semXml} sem XML`
      }
      className={
        selected
          ? 'pv-pressable inline-flex items-center gap-1.5 rounded-full border border-[var(--pv-accent-solid)] bg-[var(--pv-accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-on-accent)]'
          : 'pv-pressable inline-flex items-center gap-1.5 rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)] disabled:cursor-not-allowed disabled:opacity-40'
      }
    >
      {selected ? <Check className="h-3 w-3" aria-hidden /> : null}
      {opcao.label}
      <span
        className={`rounded-full px-1.5 text-[10px] tabular-nums ${
          selected ? 'bg-black/25' : 'bg-[var(--pv-panel-2)] text-[var(--pv-muted)]'
        }`}
      >
        {opcao.documentos}
      </span>
    </button>
  )
}

function OpcaoToggle({
  titulo,
  descricao,
  checked,
  onCheckedChange,
  id,
}: {
  titulo: string
  descricao: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  id: string
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2.5">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-xs font-semibold text-[var(--pv-text)]">
          {titulo}
        </label>
        <p className="mt-0.5 text-[11px] leading-snug text-[var(--pv-muted)]">{descricao}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  )
}

export function DfeRelatoriosDialog({
  open,
  onOpenChange,
  initialCompanyId,
}: DfeRelatoriosDialogProps) {
  const { data: clients } = useClients({ includePartners: true })
  const [companyId, setCompanyId] = React.useState(initialCompanyId ?? '')
  const [periodoModo, setPeriodoModo] = React.useState<PeriodoModo>('preset')
  const [preset, setPreset] = React.useState<Preset>('mes-atual')
  const [presetRange, setPresetRange] = React.useState(() => intervaloDoPreset('mes-atual'))
  const [fromDate, setFromDate] = React.useState(() => intervaloDoPreset('mes-atual').fromDate)
  const [toDate, setToDate] = React.useState(() => intervaloDoPreset('mes-atual').toDate)
  const [dates, setDates] = React.useState<string[]>([])
  const [novoDia, setNovoDia] = React.useState('')
  const [modelos, setModelos] = React.useState<string[]>([])
  const [direcao, setDirecao] = React.useState<DirecaoFiltro>('ALL')
  const [incluirSemXml, setIncluirSemXml] = React.useState(true)
  const [incluirCanceladas, setIncluirCanceladas] = React.useState(true)
  const [detalharOperacoes, setDetalharOperacoes] = React.useState(true)
  const [incluirGraficos, setIncluirGraficos] = React.useState(true)
  const [ordem, setOrdem] = React.useState<'asc' | 'desc'>('asc')
  const [resultado, setResultado] = React.useState<DfeRelatorioResultadoView | null>(null)
  const resultadoRef = React.useRef<HTMLDivElement | null>(null)

  const periodo = React.useMemo(() => {
    if (periodoModo === 'dias') return { dates }
    if (periodoModo === 'intervalo') return { fromDate, toDate }
    return presetRange
  }, [periodoModo, dates, fromDate, toDate, presetRange])

  const periodoValido = periodoModo !== 'dias' || dates.length > 0

  const filtroOpcoes = React.useMemo<DfeRelatorioFiltroInput | null>(
    () =>
      companyId && periodoValido
        ? {
            companyId,
            ...periodo,
            direcao,
          }
        : null,
    [companyId, periodo, periodoValido, direcao],
  )

  const { data: opcoes, isFetching: carregandoOpcoes } = useDfeRelatorioOpcoes(filtroOpcoes, open)
  const gerar = useGerarRelatorioDfe()

  const modelosDisponiveis = React.useMemo(() => opcoes?.modelos ?? [], [opcoes])
  const modelosSelecionados =
    modelos.length > 0
      ? modelos
      : modelosDisponiveis.filter((m) => m.documentos > 0).map((m) => m.modelo)
  const podeGerar =
    Boolean(companyId) && periodoValido && (opcoes?.total ?? 0) > 0 && !gerar.isPending

  const toggleModelo = React.useCallback(
    (modelo: string) => {
      setModelos((atual) => {
        const base =
          atual.length > 0
            ? atual
            : modelosDisponiveis.filter((m) => m.documentos > 0).map((m) => m.modelo)
        const next = base.includes(modelo) ? base.filter((m) => m !== modelo) : [...base, modelo]
        // Sem modelo marcado não há relatório: mantém a seleção anterior.
        if (next.length === 0) return atual
        // Todos os modelos com documento marcados = "todos" (null no backend).
        const positivos = modelosDisponiveis.filter((m) => m.documentos > 0).length
        return next.length === positivos ? [] : next
      })
    },
    [modelosDisponiveis],
  )

  const selecionarPreset = (id: Preset): void => {
    setPreset(id)
    setPeriodoModo('preset')
    setPresetRange(intervaloDoPreset(id))
  }

  const adicionarDia = (): void => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(novoDia)) return
    setDates((atual) => (atual.includes(novoDia) ? atual : [...atual, novoDia].sort()))
    setNovoDia('')
  }

  const gerarRelatorio = (): void => {
    if (!companyId) return
    const input: DfeRelatorioFiltroInput = {
      companyId,
      ...periodo,
      modelos: modelos.length > 0 ? modelos : null,
      direcao,
      incluirSemXml,
      incluirCanceladas,
      detalharOperacoes,
      incluirGraficos,
      ordem,
    }
    gerar.mutate(input, {
      onSuccess: (data) => {
        setResultado(data)
        window.setTimeout(() => resultadoRef.current?.focus(), 40)
      },
    })
  }

  const fechar = (abrir: boolean): void => {
    if (!abrir && gerar.isPending) return
    onOpenChange(abrir)
  }

  const resetar = (): void => {
    setResultado(null)
    gerar.reset()
  }

  // Prévia do PDF em object URL (mesmo padrão do diálogo de prévia das notas).
  const pdfUrl = React.useMemo(() => {
    if (!resultado?.pdfBase64) return null
    const bytes = Uint8Array.from(atob(resultado.pdfBase64), (ch) => ch.charCodeAt(0))
    return URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }))
  }, [resultado])
  React.useEffect(() => {
    if (!pdfUrl) return
    return () => URL.revokeObjectURL(pdfUrl)
  }, [pdfUrl])

  return (
    <Dialog open={open} onOpenChange={fechar}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--pv-accent-solid)] text-[var(--pv-on-accent)]">
              <FileText className="h-5 w-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <DialogTitle>
                {resultado ? 'Relatório pronto' : 'Relatório de operações fiscais'}
              </DialogTitle>
              <DialogDescription>
                {resultado
                  ? 'Confira a prévia e salve o PDF. Nada foi gravado no acervo.'
                  : 'Estruture as operações do acervo por empresa, período, modelos e direção: quantidades emitidas e recebidas, valores, evolução mensal e contrapartes. Documentos sem XML entram pela chave de acesso.'}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {resultado ? (
          <div
            ref={resultadoRef}
            tabIndex={-1}
            className="flex min-w-0 flex-col gap-4 outline-none"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="success" className="gap-1">
                <Check className="h-3 w-3" aria-hidden />
                {resultado.documentos} operação(ões)
              </Badge>
              <Badge variant="secondary">{resultado.pageCount} página(s)</Badge>
              <Badge variant="info">Recebidas {resultado.recebidas}</Badge>
              <Badge variant="outline">Emitidas {resultado.emitidas}</Badge>
              {resultado.semXml > 0 ? (
                <Badge variant="warning" className="gap-1">
                  <FileWarning className="h-3 w-3" aria-hidden />
                  {resultado.semXml} sem XML (chave)
                </Badge>
              ) : null}
              <Badge variant="outline">{formatMoeda(resultado.valorCentavos)}</Badge>
            </div>

            {resultado.truncado ? (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--pv-warning)]/40 bg-[var(--pv-warning)]/10 px-3 py-2 text-xs text-[var(--pv-text)]">
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pv-warning)]"
                  aria-hidden
                />
                <span>
                  O detalhamento atingiu o limite e {resultado.omitidos} operação(ões) ficaram fora
                  da lista. As contagens e os valores continuam completos.
                </span>
              </div>
            ) : null}

            <div className="overflow-hidden rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel)]">
              {pdfUrl ? (
                <iframe
                  src={`${pdfUrl}#toolbar=0&navpanes=0`}
                  title="Prévia do relatório de operações fiscais"
                  className="h-[420px] w-full border-0 bg-white"
                />
              ) : (
                <div className="flex h-[420px] items-center justify-center text-xs text-[var(--pv-muted)]">
                  Prévia indisponível.
                </div>
              )}
            </div>

            <div className="text-[11px] text-[var(--pv-muted)]">
              {resultado.filename} · {resultado.periodoLabel} · {resultado.direcaoLabel}
            </div>

            <div className="-mx-6 -mb-6 flex flex-col-reverse gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
              <Button variant="ghost" onClick={resetar}>
                <ChevronLeft className="h-4 w-4" aria-hidden />
                Gerar outro
              </Button>
              <Button onClick={() => baixarBase64(resultado.pdfBase64, resultado.filename)}>
                <FileText className="h-4 w-4" aria-hidden />
                Salvar PDF
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 flex-col gap-4">
              {/* Empresa */}
              <div className="flex flex-col gap-1.5">
                <FieldLabel>Empresa</FieldLabel>
                <DfeCombobox
                  ariaLabel="Empresa do relatório"
                  options={(clients ?? []).map((client) => ({
                    id: client.id,
                    name: client.name,
                    document: client.document,
                  }))}
                  value={companyId}
                  onChange={(id) => setCompanyId(id ?? '')}
                  allLabel="Selecionar empresa"
                  searchPlaceholder="Buscar empresa ou CNPJ…"
                  hint={`${(clients ?? []).length} clientes cadastrados`}
                  align="start"
                />
              </div>

              {/* Período */}
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel>Período</FieldLabel>
                  {opcoes?.periodo ? (
                    <span className="text-[11px] text-[var(--pv-muted)]">
                      {opcoes.periodo.label}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {PRESETS.map((item) => {
                    const active = periodoModo === 'preset' && preset === item.id
                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => selecionarPreset(item.id)}
                        className={
                          active
                            ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-on-accent)]'
                            : 'pv-pressable rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]'
                        }
                      >
                        {item.label}
                      </button>
                    )
                  })}
                  <span aria-hidden className="mx-1 h-4 w-px bg-[var(--pv-border)]" />
                  <button
                    type="button"
                    aria-pressed={periodoModo === 'intervalo'}
                    onClick={() => setPeriodoModo('intervalo')}
                    className={
                      periodoModo === 'intervalo'
                        ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-on-accent)]'
                        : 'pv-pressable rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]'
                    }
                  >
                    <CalendarDays className="mr-1 inline h-3 w-3" aria-hidden />
                    Personalizado
                  </button>
                  <button
                    type="button"
                    aria-pressed={periodoModo === 'dias'}
                    onClick={() => setPeriodoModo('dias')}
                    className={
                      periodoModo === 'dias'
                        ? 'pv-pressable rounded-full bg-[var(--pv-accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-on-accent)]'
                        : 'pv-pressable rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-1.5 text-xs font-semibold text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)]'
                    }
                  >
                    Dias específicos
                  </button>
                </div>

                {periodoModo === 'intervalo' ? (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="dfe-relatorio-de">De</FieldLabel>
                      <Input
                        id="dfe-relatorio-de"
                        type="date"
                        value={fromDate}
                        max={toDate || undefined}
                        onChange={(event) => setFromDate(event.target.value)}
                        className="h-9 w-40"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel htmlFor="dfe-relatorio-ate">Até</FieldLabel>
                      <Input
                        id="dfe-relatorio-ate"
                        type="date"
                        value={toDate}
                        min={fromDate || undefined}
                        onChange={(event) => setToDate(event.target.value)}
                        className="h-9 w-40"
                      />
                    </div>
                  </div>
                ) : null}

                {periodoModo === 'dias' ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="flex flex-col gap-1">
                        <FieldLabel htmlFor="dfe-relatorio-dia">Dia</FieldLabel>
                        <Input
                          id="dfe-relatorio-dia"
                          type="date"
                          value={novoDia}
                          onChange={(event) => setNovoDia(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              adicionarDia()
                            }
                          }}
                          className="h-9 w-40"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!novoDia}
                        onClick={adicionarDia}
                      >
                        <Plus className="h-4 w-4" aria-hidden />
                        Adicionar dia
                      </Button>
                    </div>
                    {dates.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {dates.map((dia) => (
                          <span
                            key={dia}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--pv-border)] bg-[var(--pv-panel)] px-2.5 py-1 text-[11px] font-semibold"
                          >
                            {formatDia(dia)}
                            <button
                              type="button"
                              aria-label={`Remover ${formatDia(dia)}`}
                              onClick={() => setDates((atual) => atual.filter((d) => d !== dia))}
                              className="rounded-full p-0.5 text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)]"
                            >
                              <X className="h-3 w-3" aria-hidden />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--pv-muted)]">
                        Adicione ao menos um dia para montar o relatório.
                      </p>
                    )}
                    <p className="text-[11px] text-[var(--pv-muted)]">
                      NFS-e entra pela competência (mês): notas do mês de cada dia escolhido são
                      incluídas.
                    </p>
                  </div>
                ) : null}
              </div>

              {/* Modelos */}
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <FieldLabel>Modelos</FieldLabel>
                  <div className="flex items-center gap-2 text-[11px] text-[var(--pv-muted)]">
                    {carregandoOpcoes && !opcoes ? (
                      <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                    ) : null}
                    {modelos.length === 0
                      ? 'Todos os modelos com documentos'
                      : `${modelos.length} modelo(s) marcado(s)`}
                    {modelos.length > 0 ? (
                      <button
                        type="button"
                        onClick={() => setModelos([])}
                        className="font-semibold text-[var(--pv-accent)] underline-offset-2 hover:underline"
                      >
                        Marcar todos
                      </button>
                    ) : null}
                  </div>
                </div>
                <div
                  role="group"
                  aria-label="Modelos de documento do relatório"
                  className="flex flex-wrap gap-1.5"
                >
                  {!opcoes ? (
                    <span className="text-[11px] text-[var(--pv-muted)]">
                      {companyId
                        ? 'Carregando modelos…'
                        : 'Escolha uma empresa para ver os modelos disponíveis.'}
                    </span>
                  ) : (
                    modelosDisponiveis.map((opcao) => (
                      <ModeloChip
                        key={opcao.modelo}
                        opcao={opcao}
                        selected={modelosSelecionados.includes(opcao.modelo)}
                        onToggle={() => toggleModelo(opcao.modelo)}
                      />
                    ))
                  )}
                </div>
              </div>

              {/* Direção */}
              <div className="flex flex-col gap-1.5">
                <FieldLabel>Direção</FieldLabel>
                <Segmented<DirecaoFiltro>
                  ariaLabel="Direção dos documentos"
                  value={direcao}
                  onChange={setDirecao}
                  options={[
                    { id: 'ALL', label: 'Todas' },
                    { id: 'ENTRADA', label: 'Entradas' },
                    { id: 'SAIDA', label: 'Saídas' },
                  ]}
                />
                <p className="text-[11px] leading-snug text-[var(--pv-muted)]">
                  Entradas = notas tomadas/recebidas (tomador/destinatário). Saídas = notas
                  prestadas/emitidas (prestador/emitente).
                </p>
              </div>

              {/* Opções */}
              <div className="grid gap-2 sm:grid-cols-2">
                <OpcaoToggle
                  id="dfe-relatorio-sem-xml"
                  titulo="Incluir documentos sem XML"
                  descricao="Contam nas operações pela chave de acesso e dados já conhecidos."
                  checked={incluirSemXml}
                  onCheckedChange={setIncluirSemXml}
                />
                <OpcaoToggle
                  id="dfe-relatorio-canceladas"
                  titulo="Incluir canceladas"
                  descricao="Notas canceladas/substituídas continuam no relatório quando marcado."
                  checked={incluirCanceladas}
                  onCheckedChange={setIncluirCanceladas}
                />
                <OpcaoToggle
                  id="dfe-relatorio-detalhar"
                  titulo="Detalhar operações"
                  descricao="Uma linha por documento no fim de cada seção (data, parte, chave, valor)."
                  checked={detalharOperacoes}
                  onCheckedChange={setDetalharOperacoes}
                />
                <OpcaoToggle
                  id="dfe-relatorio-graficos"
                  titulo="Incluir gráficos"
                  descricao="Painel visual: quem mais comprou/vendeu, movimento por mês, modelos e completude."
                  checked={incluirGraficos}
                  onCheckedChange={setIncluirGraficos}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <FieldLabel>Ordem dentro de cada modelo</FieldLabel>
                <Segmented<'asc' | 'desc'>
                  ariaLabel="Ordem dos documentos"
                  value={ordem}
                  onChange={setOrdem}
                  options={[
                    { id: 'asc', label: 'Mais antigas primeiro' },
                    { id: 'desc', label: 'Mais recentes primeiro' },
                  ]}
                />
              </div>

              {gerar.error ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-xl border border-[var(--pv-danger)]/40 bg-[var(--pv-danger)]/10 px-3 py-2 text-xs"
                >
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pv-danger)]"
                    aria-hidden
                  />
                  <span>{errorMessage(gerar.error)}</span>
                </div>
              ) : null}
            </div>

            <div
              className="-mx-6 -mb-6 flex flex-col gap-3 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-6 py-4 sm:flex-row sm:items-center sm:justify-between"
              aria-busy={gerar.isPending}
            >
              <div className="min-w-0 text-xs text-[var(--pv-muted)]" aria-live="polite">
                {gerar.isPending ? (
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    Estruturando as operações e montando o PDF…
                  </span>
                ) : opcoes ? (
                  opcoes.total === 0 ? (
                    <span>
                      Nenhum documento no período e na direção escolhidos. Ajuste o período ou
                      amplie a direção.
                    </span>
                  ) : (
                    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-[var(--pv-text)]">
                        {opcoes.total} operação(ões)
                      </span>
                      <span>·</span>
                      <span>{formatMoeda(opcoes.valorCentavos)}</span>
                      {opcoes.semXml > 0 ? (
                        <>
                          <span>·</span>
                          <span>{opcoes.semXml} sem XML</span>
                        </>
                      ) : null}
                      <span>·</span>
                      <span>
                        mínimo ≈{' '}
                        {opcoes.estimativaPaginas +
                          (detalharOperacoes ? Math.ceil(opcoes.total / 24) : 0)}{' '}
                        página(s)
                      </span>
                    </span>
                  )
                ) : (
                  'Selecione a empresa para começar.'
                )}
              </div>
              <div className="flex shrink-0 items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  onClick={() => fechar(false)}
                  disabled={gerar.isPending}
                >
                  Cancelar
                </Button>
                <Button onClick={gerarRelatorio} disabled={!podeGerar}>
                  {gerar.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  ) : (
                    <FileText className="h-4 w-4" aria-hidden />
                  )}
                  {gerar.isPending ? 'Gerando…' : 'Gerar relatório'}
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
