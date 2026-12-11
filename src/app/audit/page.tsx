'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  ChevronLeft,
  Eye,
  ChevronRight,
  Download,
  FileClock,
  FileJson,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react'
import type { AuditFilter, GeneratedArtifact, GeneratedArtifactFilter } from '@shared/types'
import { AUDIT_TYPES } from '@shared/constants'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useAudit, useGeneratedArtifacts, useInvalidate, useSettings } from '@/lib/queries'
import { useDebouncedValue } from '@/lib/hooks'
import { formatDateTime } from '@/lib/utils'
// pdf-lib (via report-document) só carrega no clique de gerar relatório:
// fora do caminho crítico da abertura da página (code-split sob demanda).
// O loader vem de route-prefetch: uma única expressão import() por módulo,
// compartilhada com o aquecimento por hover (evita conflito de chunk do
// Turbopack no Server HMR — vercel/next.js#102210).
type GenerateReportPdfFn = (typeof import('@/lib/pdf/report-document'))['generateReportPdf']
const generateReportPdf: GenerateReportPdfFn = async (...args) =>
  (await loadReportDocument()).generateReportPdf(...args)
import { saveReportPdf } from '@/lib/pdf/save-report'
import { loadReportDocument } from '@/lib/route-prefetch'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input, Field } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

const PAGE_SIZE = 50

/** "AAAA-MM-DD" (input[type=date]) → ISO do instante local (início ou fim do dia). */
function localDayToIso(value: string, edge: 'start' | 'end'): string | undefined {
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return undefined
  const date =
    edge === 'start'
      ? new Date(year, month - 1, day, 0, 0, 0, 0)
      : new Date(year, month - 1, day, 23, 59, 59, 999)
  return date.toISOString()
}

export default function AuditPage() {
  const invalidate = useInvalidate()
  const [tab, setTab] = React.useState('events')
  const [type, setType] = React.useState('')
  const [entity, setEntity] = React.useState('')
  const debouncedEntity = useDebouncedValue(entity)
  const [from, setFrom] = React.useState('')
  const [to, setTo] = React.useState('')
  const [page, setPage] = React.useState(0)
  const [detail, setDetail] = React.useState<{
    type: string
    entity: string
    createdAt: string
    metadata: Record<string, unknown>
  } | null>(null)
  const [artifactSearch, setArtifactSearch] = React.useState('')
  const [artifactKind, setArtifactKind] = React.useState('all')
  const [artifactFrom, setArtifactFrom] = React.useState('')
  const [artifactTo, setArtifactTo] = React.useState('')
  const [artifactPage, setArtifactPage] = React.useState(0)
  const [artifactDetail, setArtifactDetail] = React.useState<GeneratedArtifact | null>(null)
  const debouncedArtifactSearch = useDebouncedValue(artifactSearch)

  // <Input type="date"> entrega "AAAA-MM-DD" — converte para ISO UTC do
  // instante local (meia-noite / 23:59:59.999 no fuso do operador), senão o
  // `auditFilterSchema` (z.string().datetime()) recusa e a lista quebra.
  const fromIso = React.useMemo(() => (from ? localDayToIso(from, 'start') : undefined), [from])
  const toIso = React.useMemo(() => (to ? localDayToIso(to, 'end') : undefined), [to])

  const filter = React.useMemo<AuditFilter>(
    () => ({
      types: type ? [type] : undefined,
      entity: debouncedEntity || undefined,
      from: fromIso,
      to: toIso,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    }),
    [type, debouncedEntity, fromIso, toIso, page],
  )

  const { data: settings } = useSettings()
  const [pdfBusy, setPdfBusy] = React.useState(false)

  const artifactFilter = React.useMemo<GeneratedArtifactFilter>(
    () => ({
      search: debouncedArtifactSearch || undefined,
      kind: (artifactKind || 'all') as GeneratedArtifactFilter['kind'],
      from: artifactFrom ? localDayToIso(artifactFrom, 'start') : undefined,
      to: artifactTo ? localDayToIso(artifactTo, 'end') : undefined,
      limit: PAGE_SIZE,
      offset: artifactPage * PAGE_SIZE,
    }),
    [debouncedArtifactSearch, artifactKind, artifactFrom, artifactTo, artifactPage],
  )

  React.useEffect(() => {
    setArtifactPage(0)
  }, [debouncedArtifactSearch, artifactKind, artifactFrom, artifactTo])

  React.useEffect(() => {
    setPage(0)
  }, [type, debouncedEntity, from, to])

  const exportAudit = async (format: 'csv' | 'json') => {
    try {
      const result = await aurumBitPortal().audit.export(format, {
        types: type ? [type] : undefined,
        entity: debouncedEntity || undefined,
        from: fromIso,
        to: toIso,
      })
      if (result.count === 0) {
        toast.info('Nenhum evento corresponde ao filtro; nenhum arquivo foi criado.')
        return
      }
      toast.success(`${result.count} evento(s) exportados.`, {
        description: `Código ${result.trackingCode} • rastreável em “Arquivos gerados”`,
      })
      await Promise.all([invalidate.audit(), invalidate.generatedArtifacts()])
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const exportAuditPdf = async () => {
    if (!settings || pdfBusy) return
    setPdfBusy(true)
    try {
      const events = await aurumBitPortal().audit.list({
        types: type ? [type] : undefined,
        entity: debouncedEntity || undefined,
        from: fromIso,
        to: toIso,
        limit: 500,
        offset: 0,
      })
      if (events.events.length === 0) {
        toast.info('Nenhum evento corresponde ao filtro; nenhum arquivo foi criado.')
        return
      }
      const result = await generateReportPdf({
        title: 'Relatorio de Auditoria',
        subtitle: 'Trilha local de operacoes sensiveis (metadados redigidos)',
        meta: [
          `Gerado em ${formatDateTime(new Date().toISOString())}`,
          `Filtros: ${type ? `tipo=${type}` : 'todos os tipos'}${debouncedEntity ? ` - entidade=${debouncedEntity}` : ''}${from || to ? ` - periodo=${from || 'inicio'} a ${to || 'fim'}` : ''}`,
          `${events.total} evento(s) no total; exibindo os primeiros ${events.events.length}.`,
        ],
        office: settings.office,
        letterhead: settings.letterhead,
        sections: [
          {
            heading: 'Eventos',
            table: {
              columns: ['Data', 'Tipo', 'Entidade', 'ID', 'Metadados'],
              widths: [1.1, 1.4, 0.9, 0.9, 2.7],
              rows: events.events.map((event) => [
                formatDateTime(event.createdAt),
                event.type,
                event.entity,
                (event.entityId ?? '-').slice(0, 24),
                JSON.stringify(event.metadata).slice(0, 220),
              ]),
            },
          },
        ],
      })
      const saved = await saveReportPdf({
        filename: `auditoria-${result.trackingCode}.pdf`,
        bytes: result.bytes,
        trackingCode: result.trackingCode,
        title: 'Relatorio de Auditoria',
      })
      if (saved.path) {
        toast.success(`${result.pageCount} pagina(s) exportadas em PDF.`, {
          description: `Código ${result.trackingCode} • rastreável em “Arquivos gerados”`,
        })
        await Promise.all([invalidate.audit(), invalidate.generatedArtifacts()])
      }
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setPdfBusy(false)
    }
  }

  const revealArtifact = async (artifact: GeneratedArtifact) => {
    try {
      await aurumBitPortal().generatedArtifacts.reveal(artifact.id)
      await invalidate.audit()
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  return (
    <AppShell>
      <PageHeader
        title="Auditoria"
        description="Trilha local de operações sensíveis. Senhas, tokens e conteúdo de PFX nunca são registrados; apenas metadados redigidos."
        eyebrow="Rastreabilidade"
        icon={<FileClock className="h-5 w-5" />}
        actions={
          <>
            <Button variant="secondary" onClick={() => void exportAudit('csv')}>
              <Download className="h-4 w-4" />
              Exportar CSV
            </Button>
            <Button variant="secondary" onClick={() => void exportAudit('json')}>
              <FileJson className="h-4 w-4" />
              Exportar JSON
            </Button>
            <Button
              variant="secondary"
              onClick={() => void exportAuditPdf()}
              disabled={pdfBusy || !settings}
            >
              {pdfBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FileText className="h-4 w-4" />
              )}
              {pdfBusy ? 'Gerando…' : 'Exportar PDF timbrado'}
            </Button>
          </>
        }
      />

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="events">Eventos</TabsTrigger>
          <TabsTrigger value="artifacts">Arquivos gerados</TabsTrigger>
        </TabsList>

        <TabsContent value="events" className="space-y-4">
          <AuditQuery filter={filter}>
            {(query) => {
              const { data, isLoading, isFetching, refetch, isError, error } = query
              const total = data?.total ?? 0
              const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
              return (
                <>
                  <div className="mb-5 flex flex-wrap items-end gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
                    <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
                      <Search
                        className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
                        aria-hidden="true"
                      />
                      <Input
                        value={entity}
                        onChange={(event) => setEntity(event.target.value)}
                        placeholder="Filtrar por entidade ou tipo…"
                        className="pl-10"
                        aria-label="Filtrar por entidade"
                      />
                    </div>
                    <Select
                      value={type}
                      onChange={(event) => setType(event.target.value)}
                      className="w-full sm:w-[260px]"
                      aria-label="Filtrar por tipo"
                    >
                      <option value="">Todos os tipos</option>
                      {AUDIT_TYPES.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </Select>
                    <Field label="De">
                      <Input
                        type="date"
                        value={from}
                        onChange={(event) => setFrom(event.target.value)}
                      />
                    </Field>
                    <Field label="Até">
                      <Input
                        type="date"
                        value={to}
                        onChange={(event) => setTo(event.target.value)}
                      />
                    </Field>
                    <Button
                      variant="secondary"
                      size="icon"
                      onClick={() => void refetch()}
                      title="Atualizar"
                      aria-label="Atualizar auditoria"
                    >
                      <RefreshCw className={isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
                    </Button>
                  </div>

                  {isLoading ? (
                    <ScreenSkeleton variant="table" />
                  ) : isError ? (
                    <div
                      className="rounded-2xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-6 text-center"
                      role="alert"
                    >
                      <p className="text-sm font-semibold">Não foi possível carregar a auditoria</p>
                      <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
                        {error ? errorMessage(error) : 'Falha desconhecida.'} Verifique o filtro de
                        período e tente de novo.
                      </p>
                      <Button variant="secondary" className="mt-3" onClick={() => void refetch()}>
                        <RefreshCw className="h-4 w-4" aria-hidden="true" />
                        Tentar novamente
                      </Button>
                    </div>
                  ) : !data || data.events.length === 0 ? (
                    <EmptyState
                      icon={<FileClock className="h-5 w-5" />}
                      title="Nenhum evento encontrado"
                      description="Ajuste os filtros. A auditoria e criada automaticamente pelo aplicativo e nunca e editavel pela interface."
                    />
                  ) : (
                    <>
                      <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Data</TableHead>
                              <TableHead>Tipo</TableHead>
                              <TableHead>Entidade</TableHead>
                              <TableHead className="hidden lg:table-cell">ID</TableHead>
                              <TableHead className="hidden xl:table-cell">Metadados</TableHead>
                              <TableHead className="w-[72px] text-right">
                                <span className="sr-only">Detalhes</span>
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.events.map((event) => (
                              <TableRow
                                key={event.id}
                                className="cursor-pointer"
                                onClick={() =>
                                  setDetail({
                                    type: event.type,
                                    entity: event.entity,
                                    createdAt: event.createdAt,
                                    metadata: event.metadata,
                                  })
                                }
                              >
                                <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                                  {formatDateTime(event.createdAt)}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className="font-mono">
                                    {event.type}
                                  </Badge>
                                </TableCell>
                                <TableCell className="text-xs">{event.entity}</TableCell>
                                <TableCell className="hidden lg:table-cell max-w-[160px] truncate font-mono text-[10px] text-[var(--pv-muted)]">
                                  {event.entityId ?? '—'}
                                </TableCell>
                                <TableCell className="hidden xl:table-cell max-w-[420px] truncate text-xs text-[var(--pv-muted)]">
                                  {JSON.stringify(event.metadata)}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center justify-end">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      title="Ver detalhes"
                                      aria-label={`Ver detalhes do evento ${event.type}`}
                                      onClick={(clickEvent) => {
                                        clickEvent.stopPropagation()
                                        setDetail({
                                          type: event.type,
                                          entity: event.entity,
                                          createdAt: event.createdAt,
                                          metadata: event.metadata,
                                        })
                                      }}
                                    >
                                      <Eye className="h-4 w-4" />
                                    </Button>
                                  </div>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>

                      <div className="mt-3 flex items-center justify-between text-xs text-[var(--pv-muted)]">
                        <span>
                          {total} evento(s) • pagina {page + 1} de {pageCount}
                        </span>
                        <div className="flex gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={page === 0}
                            onClick={() => setPage((current) => Math.max(0, current - 1))}
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            Anterior
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={page + 1 >= pageCount}
                            onClick={() => setPage((current) => current + 1)}
                          >
                            Próxima
                            <ChevronRight className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )
            }}
          </AuditQuery>
        </TabsContent>

        <TabsContent value="artifacts" className="space-y-4">
          <ArtifactsQuery filter={artifactFilter}>
            {(artifactsQuery) => {
              const artifactTotal = artifactsQuery.data?.total ?? 0
              const artifactPageCount = Math.max(1, Math.ceil(artifactTotal / PAGE_SIZE))
              return (
                <>
                  <div className="mb-5 flex flex-wrap items-end gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3 shadow-[var(--pv-shadow)]">
                    <div className="relative min-w-0 flex-1 basis-full sm:basis-auto">
                      <Search
                        className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--pv-muted)]"
                        aria-hidden="true"
                      />
                      <Input
                        value={artifactSearch}
                        onChange={(event) => setArtifactSearch(event.target.value)}
                        placeholder="Buscar por código PV-, título ou arquivo…"
                        className="pl-10 font-mono"
                        aria-label="Buscar código de rastreio"
                      />
                    </div>
                    <Select
                      value={artifactKind}
                      onChange={(event) => setArtifactKind(event.target.value)}
                      className="w-full sm:w-[160px]"
                      aria-label="Filtrar tipo de saída"
                    >
                      <option value="all">Todos os tipos</option>
                      <option value="pdf">PDF</option>
                      <option value="csv">CSV</option>
                      <option value="json">JSON</option>
                    </Select>
                    <Field label="De">
                      <Input
                        type="date"
                        value={artifactFrom}
                        onChange={(event) => setArtifactFrom(event.target.value)}
                      />
                    </Field>
                    <Field label="Até">
                      <Input
                        type="date"
                        value={artifactTo}
                        onChange={(event) => setArtifactTo(event.target.value)}
                      />
                    </Field>
                    <Button
                      variant="secondary"
                      size="icon"
                      onClick={() => void artifactsQuery.refetch()}
                      title="Atualizar"
                      aria-label="Atualizar arquivos gerados"
                    >
                      <RefreshCw
                        className={artifactsQuery.isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'}
                      />
                    </Button>
                  </div>

                  {artifactsQuery.isLoading ? (
                    <ScreenSkeleton variant="table" />
                  ) : artifactsQuery.isError ? (
                    <div
                      className="rounded-2xl border border-[var(--pv-danger-border)] bg-[var(--pv-danger-soft)] p-6 text-center"
                      role="alert"
                    >
                      <p className="text-sm font-semibold">
                        Não foi possível carregar os arquivos gerados
                      </p>
                      <p className="mx-auto mt-1 max-w-md text-xs text-[var(--pv-muted)]">
                        {artifactsQuery.error
                          ? errorMessage(artifactsQuery.error)
                          : 'Falha desconhecida.'}
                      </p>
                      <Button
                        variant="secondary"
                        className="mt-3"
                        onClick={() => void artifactsQuery.refetch()}
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        Tentar novamente
                      </Button>
                    </div>
                  ) : !artifactsQuery.data || artifactsQuery.data.items.length === 0 ? (
                    <EmptyState
                      icon={<FolderOpen className="h-5 w-5" />}
                      title="Nenhum arquivo gerado encontrado"
                      description="PDFs timbrados e listagens exportadas aparecem aqui com o código de rastreio. Ajuste a busca ou o filtro."
                    />
                  ) : (
                    <>
                      <div className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] shadow-[var(--pv-shadow)]">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Código de rastreio</TableHead>
                              <TableHead>Tipo</TableHead>
                              <TableHead>Título</TableHead>
                              <TableHead className="hidden lg:table-cell">Arquivo</TableHead>
                              <TableHead className="hidden xl:table-cell">Tamanho</TableHead>
                              <TableHead className="whitespace-nowrap">Gerado em</TableHead>
                              <TableHead className="w-[72px] text-right">
                                <span className="sr-only">Ações</span>
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {artifactsQuery.data.items.map((artifact) => (
                              <TableRow
                                key={artifact.id}
                                className="cursor-pointer"
                                onClick={() => setArtifactDetail(artifact)}
                              >
                                <TableCell className="font-mono text-xs">
                                  {artifact.trackingCode}
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className="font-mono uppercase">
                                    {artifact.kind}
                                  </Badge>
                                </TableCell>
                                <TableCell className="max-w-[220px] truncate text-xs">
                                  {artifact.title}
                                </TableCell>
                                <TableCell className="hidden max-w-[220px] truncate font-mono text-xs text-[var(--pv-muted)] lg:table-cell">
                                  {artifact.fileName}
                                </TableCell>
                                <TableCell className="hidden whitespace-nowrap text-xs text-[var(--pv-muted)] xl:table-cell">
                                  {(artifact.sizeBytes / 1024).toFixed(1)} KB
                                </TableCell>
                                <TableCell className="whitespace-nowrap text-xs text-[var(--pv-muted)]">
                                  {formatDateTime(artifact.createdAt)}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center justify-end">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-sm"
                                      title="Abrir pasta do arquivo"
                                      aria-label={`Abrir pasta de ${artifact.trackingCode}`}
                                      onClick={(clickEvent) => {
                                        clickEvent.stopPropagation()
                                        void revealArtifact(artifact)
                                      }}
                                    >
                                      <FolderOpen className="h-4 w-4" />
                                    </Button>
                                  </div>
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>

                      <div className="mt-3 flex items-center justify-between text-xs text-[var(--pv-muted)]">
                        <span>
                          {artifactTotal} arquivo(s) • página {artifactPage + 1} de{' '}
                          {artifactPageCount}
                        </span>
                        <div className="flex gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={artifactPage === 0}
                            onClick={() => setArtifactPage((current) => Math.max(0, current - 1))}
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            Anterior
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={artifactPage + 1 >= artifactPageCount}
                            onClick={() => setArtifactPage((current) => current + 1)}
                          >
                            Próxima
                            <ChevronRight className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )
            }}
          </ArtifactsQuery>
        </TabsContent>
      </Tabs>

      <Dialog open={Boolean(detail)} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{detail?.type}</DialogTitle>
            <DialogDescription>
              {detail?.entity} • {detail ? formatDateTime(detail.createdAt) : ''}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[420px] overflow-auto rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-4 text-xs dark:bg-[var(--pv-panel)] pv-scroll">
            {JSON.stringify(detail?.metadata ?? {}, null, 2)}
          </pre>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(artifactDetail)}
        onOpenChange={(open) => !open && setArtifactDetail(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-mono text-base">
              {artifactDetail?.trackingCode}
            </DialogTitle>
            <DialogDescription>
              {artifactDetail?.title} •{' '}
              {artifactDetail ? formatDateTime(artifactDetail.createdAt) : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 text-xs">
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">Tipo</span>
              <span className="font-mono uppercase">{artifactDetail?.kind}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">Arquivo</span>
              <span className="max-w-[240px] truncate font-mono">{artifactDetail?.fileName}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">Local</span>
              <span className="font-mono">
                {artifactDetail?.storage === 'files' ? 'Módulo Arquivos' : 'Diretório local'}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">Caminho relativo</span>
              <span className="max-w-[240px] truncate font-mono">
                {artifactDetail?.relativePath}
              </span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">SHA-256</span>
              <span className="max-w-[240px] truncate font-mono">{artifactDetail?.sha256}</span>
            </div>
            <div className="flex justify-between gap-3">
              <span className="text-[var(--pv-muted)]">Origem</span>
              <span className="font-mono">{artifactDetail?.source}</span>
            </div>
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setArtifactDetail(null)}>
              Fechar
            </Button>
            <Button
              onClick={() => {
                if (!artifactDetail) return
                void revealArtifact(artifactDetail)
                setArtifactDetail(null)
              }}
            >
              <FolderOpen className="h-4 w-4" />
              Abrir pasta
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  )
}

/**
 * Query montada junto com o painel da aba: o Radix Tabs desmonta painéis
 * inativos, então a consulta roda apenas quando a aba correspondente está
 * aberta (antes Eventos e Arquivos gerados rodavam no mount da página).
 */
function AuditQuery({
  filter,
  children,
}: {
  filter: AuditFilter
  children: (query: ReturnType<typeof useAudit>) => React.ReactNode
}) {
  return <>{children(useAudit(filter))}</>
}

function ArtifactsQuery({
  filter,
  children,
}: {
  filter: GeneratedArtifactFilter
  children: (query: ReturnType<typeof useGeneratedArtifacts>) => React.ReactNode
}) {
  return <>{children(useGeneratedArtifacts(filter))}</>
}
