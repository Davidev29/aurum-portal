'use client'

import * as React from 'react'
import { Activity, ChevronLeft, ChevronRight, RotateCcw, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatCnpjFull } from '@/lib/dfe-format'
import {
  useDfeCollectionHealth,
  useDfeQuarantine,
  type DfeCollectionHealthItem,
  type DfeQuarantineItemView,
} from '@/lib/dfe-queries'
import { timeAgo } from '@/lib/utils'
import { DfeQuarantineRetomarDialog } from './dfe-quarantine-retomar-dialog'

interface DfeCollectionHealthPanelProps {
  /** Empresa do filtro da Central (`null`/`'all'` = todas as empresas). */
  companyId?: string | null
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function ambienteLabel(ambiente: string | null | undefined): string {
  if (ambiente === 'homologacao') return 'Homologação'
  if (ambiente === 'producao') return 'Produção'
  return ambiente || '—'
}

function servicoLabel(servico: string | null | undefined): string {
  const normalized = (servico || 'nfe').toLowerCase()
  if (normalized === 'nfe') return 'NF-e'
  if (normalized === 'cte') return 'CT-e'
  if (normalized === 'mdfe') return 'MDF-e'
  return servico || '—'
}

function origemLabel(origem: string | null | undefined): string {
  if (!origem) return 'não informada'
  if (origem === 'manual') return 'manual'
  if (origem === 'manual-all') return 'manual (todas)'
  if (origem === 'worker') return 'automática'
  if (origem === 'boot') return 'inicialização'
  return origem
}

function statusBadgeVariant(
  status: string,
): 'success' | 'warning' | 'danger' | 'secondary' | 'outline' {
  const normalized = (status || '').toLowerCase()
  if (normalized === 'ok' || normalized === 'success' || normalized === 'completed')
    return 'success'
  if (normalized === 'backoff' || normalized === 'throttled') return 'warning'
  if (normalized === 'error' || normalized === 'failed') return 'danger'
  if (normalized === 'idle') return 'secondary'
  return 'outline'
}

function digitsOnly(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function hasHealthError(item: DfeCollectionHealthItem): boolean {
  return Boolean(item.lastError || item.lastSyncLog?.erro)
}

type HealthFilter = 'todos' | 'pendentes' | 'erro' | 'ok'
type HealthTab = 'coleta' | 'erros'

const PAGE_SIZE_OPTIONS = [10, 25, 50] as const

function FilterChip({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={
        active
          ? 'pv-pressable shrink-0 rounded-full bg-[var(--pv-accent-solid)] px-2.5 py-1 text-[11px] font-semibold text-[var(--pv-on-accent)]'
          : 'pv-pressable shrink-0 rounded-full border border-[var(--pv-border)] px-2.5 py-1 text-[11px] font-medium text-[var(--pv-muted)] hover:bg-[var(--pv-panel-2)] hover:text-[var(--pv-text)]'
      }
    >
      {children}
    </button>
  )
}

function SearchInput({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
}) {
  return (
    <div className="relative min-w-[180px] flex-1">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--pv-faint)]"
        aria-hidden
      />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-8 w-full rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel)] pl-8 pr-2.5 text-xs text-[var(--pv-text)] outline-none placeholder:text-[var(--pv-faint)] focus:border-[var(--pv-accent)]"
      />
    </div>
  )
}

function PageSizeSelect({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--pv-muted)]">
      por página
      <select
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        aria-label="Itens por página"
        className="h-8 rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel)] px-1.5 text-xs text-[var(--pv-text)] outline-none focus:border-[var(--pv-accent)]"
      >
        {PAGE_SIZE_OPTIONS.map((size) => (
          <option key={size} value={size}>
            {size}
          </option>
        ))}
      </select>
    </label>
  )
}

function TablePager({
  total,
  page,
  totalPages,
  pageSize,
  onPage,
}: {
  total: number
  page: number
  totalPages: number
  pageSize: number
  onPage: (page: number) => void
}) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = Math.min(total, page * pageSize)
  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 pt-2.5">
      <span className="text-[11px] tabular-nums text-[var(--pv-muted)]">
        {total === 0 ? 'Nenhum item' : `${from}–${to} de ${total} itens`}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
          Anterior
        </Button>
        <span className="min-w-16 text-center text-[11px] tabular-nums text-[var(--pv-muted)]">
          página {page} de {totalPages}
        </span>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={page >= totalPages}
          onClick={() => onPage(page + 1)}
        >
          Próxima
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  )
}

export function DfeCollectionHealthPanel({ companyId }: DfeCollectionHealthPanelProps) {
  const [open, setOpen] = React.useState(false)
  // As duas observações só são feitas enquanto o diálogo está aberto: o trigger
  // permanece idêntico, mas entrar na Central não dispara duas IPC a mais.
  const health = useDfeCollectionHealth(companyId, open)
  const quarantine = useDfeQuarantine(companyId, open, 200)
  const [tab, setTab] = React.useState<HealthTab>('coleta')

  const [healthSearch, setHealthSearch] = React.useState('')
  const [healthFilter, setHealthFilter] = React.useState<HealthFilter>('todos')
  const [healthPage, setHealthPage] = React.useState(1)

  const [errSearch, setErrSearch] = React.useState('')
  const [errReason, setErrReason] = React.useState<string | null>(null)
  const [errPage, setErrPage] = React.useState(1)

  const [pageSize, setPageSize] = React.useState<number>(10)
  const [retomarItem, setRetomarItem] = React.useState<DfeQuarantineItemView | null>(null)

  const healthItems = health.data?.items ?? []
  const pendenteCount = health.data?.pendenteCount ?? 0
  const quarantineData = quarantine.data
  const quarantineTotal = quarantineData?.total ?? 0
  const quarantineItems = quarantineData?.items ?? []
  const isLoading = health.isLoading || quarantine.isLoading
  const loadError = health.error ?? quarantine.error

  const comErroCount = React.useMemo(() => healthItems.filter(hasHealthError).length, [healthItems])
  const emDiaCount = healthItems.length - pendenteCount - comErroCount

  const filteredHealth = React.useMemo(() => {
    const term = healthSearch.trim().toLowerCase()
    const termDigits = digitsOnly(term)
    return healthItems.filter((item) => {
      if (healthFilter === 'pendentes' && !item.pendente) return false
      if (healthFilter === 'erro' && !hasHealthError(item)) return false
      if (healthFilter === 'ok' && (item.pendente || hasHealthError(item))) return false
      if (!term) return true
      const haystack = `${item.companyName ?? ''} ${item.cnpj}`.toLowerCase()
      return (
        haystack.includes(term) ||
        (termDigits.length > 0 && digitsOnly(item.cnpj).includes(termDigits))
      )
    })
  }, [healthItems, healthSearch, healthFilter])

  const filteredErrors = React.useMemo(() => {
    const term = errSearch.trim().toLowerCase()
    const termDigits = digitsOnly(term)
    return quarantineItems.filter((item) => {
      if (errReason && item.reasonCode !== errReason) return false
      if (!term) return true
      const haystack =
        `${item.companyName ?? ''} ${item.chaveAcesso ?? ''} ${item.nsu ?? ''} ${item.reasonCode} ${item.reasonMessage ?? ''}`.toLowerCase()
      return (
        haystack.includes(term) ||
        (termDigits.length > 0 &&
          (digitsOnly(item.cnpjConsulta).includes(termDigits) ||
            digitsOnly(item.chaveAcesso).includes(termDigits)))
      )
    })
  }, [quarantineItems, errSearch, errReason])

  const healthTotalPages = Math.max(1, Math.ceil(filteredHealth.length / pageSize))
  const errTotalPages = Math.max(1, Math.ceil(filteredErrors.length / pageSize))

  React.useEffect(() => {
    if (healthPage > healthTotalPages) setHealthPage(healthTotalPages)
  }, [healthPage, healthTotalPages])
  React.useEffect(() => {
    if (errPage > errTotalPages) setErrPage(errTotalPages)
  }, [errPage, errTotalPages])

  const healthPageItems = filteredHealth.slice((healthPage - 1) * pageSize, healthPage * pageSize)
  const errPageItems = filteredErrors.slice((errPage - 1) * pageSize, errPage * pageSize)

  const triggerTitle =
    pendenteCount > 0 || quarantineTotal > 0
      ? `Saúde da coleta — ${pendenteCount} cursor(es) pendente(s), ${quarantineTotal} item(ns) em quarentena`
      : 'Saúde da coleta — cursores NSU, última coleta e quarentena'

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerTitle}
        title={triggerTitle}
        className="relative h-8 shrink-0 gap-1.5 px-2 text-[var(--pv-muted)] hover:text-[var(--pv-text)]"
      >
        <Activity className="h-4 w-4 shrink-0" aria-hidden />
        <span className="text-xs font-medium">Saúde da coleta</span>
        {pendenteCount > 0 || quarantineTotal > 0 ? (
          <span
            aria-hidden
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--pv-warning)]"
          />
        ) : null}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[90vh] max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
                <Activity className="h-3.5 w-3.5" aria-hidden />
              </span>
              Saúde da coleta
              {pendenteCount > 0 ? (
                <Badge variant="warning">{pendenteCount} pendente(s)</Badge>
              ) : null}
              {quarantineTotal > 0 ? (
                <Badge variant="warning">{quarantineTotal} em quarentena</Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              Cursores NSU (NF-e), última coleta e documentos em quarentena
              {companyId ? ' da empresa selecionada' : ' de todas as empresas'}.
            </DialogDescription>
          </DialogHeader>

          {isLoading ? (
            <p
              aria-busy="true"
              className="flex flex-1 items-center justify-center text-xs text-[var(--pv-muted)]"
            >
              Carregando saúde da coleta…
            </p>
          ) : loadError ? (
            <p className="flex flex-1 items-center justify-center px-4 text-center text-xs leading-snug text-[var(--pv-danger)]">
              Não foi possível carregar a saúde da coleta. {(loadError as Error)?.message}
            </p>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              <div
                className="flex shrink-0 flex-wrap items-center gap-1.5"
                role="tablist"
                aria-label="Seções da saúde da coleta"
              >
                <FilterChip active={tab === 'coleta'} onClick={() => setTab('coleta')}>
                  Coleta ({healthItems.length})
                </FilterChip>
                <FilterChip active={tab === 'erros'} onClick={() => setTab('erros')}>
                  Erros · quarentena ({quarantineTotal})
                </FilterChip>
              </div>

              {tab === 'coleta' ? (
                <>
                  <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
                    <SearchInput
                      value={healthSearch}
                      onChange={(value) => {
                        setHealthSearch(value)
                        setHealthPage(1)
                      }}
                      placeholder="Buscar por empresa ou CNPJ…"
                    />
                    <PageSizeSelect
                      value={pageSize}
                      onChange={(value) => {
                        setPageSize(value)
                        setHealthPage(1)
                        setErrPage(1)
                      }}
                    />
                  </div>
                  <div className="mt-2 flex shrink-0 flex-wrap gap-1.5">
                    <FilterChip
                      active={healthFilter === 'todos'}
                      onClick={() => {
                        setHealthFilter('todos')
                        setHealthPage(1)
                      }}
                    >
                      Todos ({healthItems.length})
                    </FilterChip>
                    <FilterChip
                      active={healthFilter === 'pendentes'}
                      onClick={() => {
                        setHealthFilter('pendentes')
                        setHealthPage(1)
                      }}
                    >
                      Pendentes ({pendenteCount})
                    </FilterChip>
                    <FilterChip
                      active={healthFilter === 'erro'}
                      onClick={() => {
                        setHealthFilter('erro')
                        setHealthPage(1)
                      }}
                    >
                      Com erro ({comErroCount})
                    </FilterChip>
                    <FilterChip
                      active={healthFilter === 'ok'}
                      onClick={() => {
                        setHealthFilter('ok')
                        setHealthPage(1)
                      }}
                    >
                      Em dia ({Math.max(0, emDiaCount)})
                    </FilterChip>
                  </div>

                  <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--pv-border)]">
                    <Table
                      scroll={false}
                      wrapperClassName="pv-scroll h-full overflow-auto"
                      className="min-w-[780px] text-xs"
                    >
                      <TableHeader className="sticky top-0 z-10 bg-[var(--pv-panel)]">
                        <TableRow>
                          <TableHead className="py-2 sm:py-2">Empresa</TableHead>
                          <TableHead className="py-2 sm:py-2">Ambiente</TableHead>
                          <TableHead className="py-2 sm:py-2">Cursor NSU</TableHead>
                          <TableHead className="py-2 sm:py-2">Última coleta</TableHead>
                          <TableHead className="py-2 text-center sm:py-2">Entr. · Saí.</TableHead>
                          <TableHead className="py-2 sm:py-2">Situação</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {healthPageItems.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={6}
                              className="py-8 text-center text-[var(--pv-muted)]"
                            >
                              {healthItems.length === 0
                                ? 'Sem coleta registrada — nenhum cursor NSU (NF-e) criado ainda.'
                                : 'Nenhum item para os filtros selecionados.'}
                            </TableCell>
                          </TableRow>
                        ) : (
                          healthPageItems.map((item) => {
                            const log = item.lastSyncLog
                            const errorText = item.lastError || log?.erro || null
                            return (
                              <TableRow key={`${item.companyId}:${item.cnpj}:${item.ambiente}`}>
                                <TableCell className="max-w-[220px] py-2 sm:py-2">
                                  <div
                                    className="truncate font-semibold text-[var(--pv-text)]"
                                    title={item.companyName || undefined}
                                  >
                                    {item.companyName || 'Empresa sem nome cadastrado'}
                                  </div>
                                  <div className="truncate text-[11px] text-[var(--pv-muted)]">
                                    CNPJ {formatCnpjFull(item.cnpj)}
                                  </div>
                                </TableCell>
                                <TableCell className="py-2 sm:py-2">
                                  <Badge variant="secondary">{ambienteLabel(item.ambiente)}</Badge>
                                </TableCell>
                                <TableCell className="py-2 sm:py-2">
                                  <span className="pv-num font-mono text-[11px] font-semibold text-[var(--pv-text)]">
                                    {item.ultNsu} → {item.maxNsu}
                                  </span>
                                  {item.pendente && item.pendenteNsu > 0 ? (
                                    <div className="text-[11px] font-medium text-[var(--pv-warning)]">
                                      {item.pendenteNsu} na fila
                                    </div>
                                  ) : null}
                                </TableCell>
                                <TableCell className="py-2 sm:py-2">
                                  {log ? (
                                    <>
                                      <div className="whitespace-nowrap text-[var(--pv-text)]">
                                        {formatDateTime(log.createdAt)}
                                      </div>
                                      <div className="text-[11px] text-[var(--pv-muted)]">
                                        {timeAgo(log.createdAt)} · {origemLabel(log.origem)}
                                      </div>
                                    </>
                                  ) : (
                                    <span className="text-[var(--pv-faint)]">sem coleta</span>
                                  )}
                                </TableCell>
                                <TableCell className="py-2 text-center tabular-nums sm:py-2">
                                  {log ? (
                                    <span className="text-[var(--pv-text)]">
                                      <strong className="font-semibold">{log.qtdEntradas}</strong>
                                      {' · '}
                                      <strong className="font-semibold">{log.qtdSaidas}</strong>
                                    </span>
                                  ) : (
                                    <span className="text-[var(--pv-faint)]">—</span>
                                  )}
                                </TableCell>
                                <TableCell className="max-w-[240px] py-2 sm:py-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant={statusBadgeVariant(item.status)}>
                                      {item.status || '—'}
                                    </Badge>
                                    {item.pendente ? (
                                      <Badge variant="warning">pendente</Badge>
                                    ) : null}
                                    {log?.cStat ? (
                                      <Badge variant="secondary">cStat {log.cStat}</Badge>
                                    ) : null}
                                  </div>
                                  {errorText ? (
                                    <div
                                      className="mt-1 truncate text-[11px] font-medium text-[var(--pv-danger)]"
                                      title={errorText}
                                    >
                                      {errorText}
                                    </div>
                                  ) : null}
                                </TableCell>
                              </TableRow>
                            )
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>

                  <TablePager
                    total={filteredHealth.length}
                    page={healthPage}
                    totalPages={healthTotalPages}
                    pageSize={pageSize}
                    onPage={setHealthPage}
                  />
                </>
              ) : (
                <>
                  <div className="mt-3 flex shrink-0 flex-wrap items-center gap-2">
                    <SearchInput
                      value={errSearch}
                      onChange={(value) => {
                        setErrSearch(value)
                        setErrPage(1)
                      }}
                      placeholder="Buscar por chave, NSU, empresa ou motivo…"
                    />
                    <PageSizeSelect
                      value={pageSize}
                      onChange={(value) => {
                        setPageSize(value)
                        setHealthPage(1)
                        setErrPage(1)
                      }}
                    />
                  </div>
                  <div className="mt-2 flex shrink-0 flex-wrap gap-1.5">
                    <FilterChip
                      active={errReason === null}
                      onClick={() => {
                        setErrReason(null)
                        setErrPage(1)
                      }}
                    >
                      Todos os motivos ({quarantineTotal})
                    </FilterChip>
                    {(quarantineData?.byReasonCode ?? []).map((group) => (
                      <FilterChip
                        key={group.reasonCode}
                        active={errReason === group.reasonCode}
                        onClick={() => {
                          setErrReason(errReason === group.reasonCode ? null : group.reasonCode)
                          setErrPage(1)
                        }}
                      >
                        {group.reasonCode} ({group.total})
                      </FilterChip>
                    ))}
                  </div>

                  <div className="mt-3 min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--pv-border)]">
                    <Table
                      scroll={false}
                      wrapperClassName="pv-scroll h-full overflow-auto"
                      className="min-w-[780px] text-xs"
                    >
                      <TableHeader className="sticky top-0 z-10 bg-[var(--pv-panel)]">
                        <TableRow>
                          <TableHead className="py-2 sm:py-2">Empresa</TableHead>
                          <TableHead className="py-2 sm:py-2">Documento</TableHead>
                          <TableHead className="py-2 sm:py-2">Motivo</TableHead>
                          <TableHead className="py-2 sm:py-2">Serviço</TableHead>
                          <TableHead className="py-2 sm:py-2">Data</TableHead>
                          <TableHead className="py-2 sm:py-2">Ação</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {errPageItems.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={6}
                              className="py-8 text-center text-[var(--pv-muted)]"
                            >
                              {quarantineTotal === 0
                                ? 'Sem quarentena.'
                                : 'Nenhum item para os filtros selecionados.'}
                            </TableCell>
                          </TableRow>
                        ) : (
                          errPageItems.map((item) => (
                            <TableRow key={item.id}>
                              <TableCell className="max-w-[200px] py-2 sm:py-2">
                                <div
                                  className="truncate font-semibold text-[var(--pv-text)]"
                                  title={
                                    item.companyName || `CNPJ ${formatCnpjFull(item.cnpjConsulta)}`
                                  }
                                >
                                  {item.companyName || 'Empresa sem nome cadastrado'}
                                </div>
                                <div className="truncate text-[11px] text-[var(--pv-muted)]">
                                  CNPJ {formatCnpjFull(item.cnpjConsulta)}
                                </div>
                              </TableCell>
                              <TableCell className="max-w-[260px] py-2 sm:py-2">
                                <code
                                  className="block truncate font-mono text-[11px] font-semibold text-[var(--pv-text)]"
                                  title={item.chaveAcesso || undefined}
                                >
                                  {item.chaveAcesso ||
                                    (item.nsu ? `NSU ${item.nsu}` : 'sem chave/NSU')}
                                </code>
                                {item.nsu ? (
                                  <div className="text-[11px] text-[var(--pv-muted)]">
                                    NSU {item.nsu}
                                  </div>
                                ) : null}
                              </TableCell>
                              <TableCell className="max-w-[260px] py-2 sm:py-2">
                                <Badge variant="warning">{item.reasonCode}</Badge>
                                {item.reasonMessage ? (
                                  <div
                                    className="mt-1 truncate text-[11px] text-[var(--pv-muted)]"
                                    title={item.reasonMessage}
                                  >
                                    {item.reasonMessage}
                                  </div>
                                ) : null}
                              </TableCell>
                              <TableCell className="whitespace-nowrap py-2 text-[var(--pv-text)] sm:py-2">
                                {servicoLabel(item.service)} · {ambienteLabel(item.ambiente)}
                              </TableCell>
                              <TableCell className="whitespace-nowrap py-2 sm:py-2">
                                <div className="text-[var(--pv-text)]">
                                  {formatDateTime(item.createdAt)}
                                </div>
                                <div className="text-[11px] text-[var(--pv-muted)]">
                                  {timeAgo(item.createdAt)}
                                </div>
                              </TableCell>
                              <TableCell className="whitespace-nowrap py-2 sm:py-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => setRetomarItem(item)}
                                  title="Tentar reaplicar o XML cru preservado deste item"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                                  Retomar…
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </div>

                  <TablePager
                    total={filteredErrors.length}
                    page={errPage}
                    totalPages={errTotalPages}
                    pageSize={pageSize}
                    onPage={setErrPage}
                  />

                  {quarantineData?.hasMore ? (
                    <p className="shrink-0 pt-1.5 text-[11px] text-[var(--pv-faint)]">
                      Exibindo os {quarantineItems.length} itens mais recentes de {quarantineTotal}{' '}
                      — use os filtros para refinar.
                    </p>
                  ) : null}
                </>
              )}
            </div>
          )}

          <DialogFooter className="shrink-0">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DfeQuarantineRetomarDialog
        key={retomarItem?.id ?? 'sem-item'}
        item={retomarItem}
        open={retomarItem !== null}
        onOpenChange={(aberto) => {
          if (!aberto) setRetomarItem(null)
        }}
      />
    </>
  )
}
