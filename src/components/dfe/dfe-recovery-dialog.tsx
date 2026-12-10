'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertCircle,
  Building2,
  CalendarRange,
  CheckCircle2,
  Clock,
  FileText,
  FolderOpen,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Timer,
  Upload,
  X,
} from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { DfeCombobox, formatDfeDocument } from './dfe-combobox'
import { useClients } from '@/lib/queries'
import { errorMessage } from '@/lib/api'
import {
  useDfeChaveCancel,
  useDfeChaveCounts,
  useDfeChaveRetry,
  useDfeChaves,
  useDfeChavesEnqueue,
  useDfeChavesRunNow,
  useDfeSaidaCoverage,
  useDfeSaidaRetryCoverage,
  useDfeSaidasRunNow,
  useDfeRecuperarPeriodo,
} from '@/lib/dfe-recovery-queries'
import type { DfeChaveJobView, DfeSaidaCoverageView } from '@/lib/dfe-api'
import { estimateSaidaRow, summarizeSaidaByCompany, summarizeSaidaEta } from '@shared/dfe-saida-eta'

/**
 * Recuperação de notas em lote:
 * - POR CHAVE: cola/importa chaves de acesso de períodos passados; cada uma vira
 *   um job durável (consChNFe). Notas emitidas (641) caem automaticamente na
 *   competência do portal DT-e.
 * - POR PERÍODO: enfileira todos os meses de uma faixa histórica na cobertura
 *   do worker de emitidas (solicitar → processar → baixar).
 *
 * A tela é só de leitura/controle: o trabalho pesado acontece no main.
 */

const STATUS_META: Record<
  string,
  { label: string; variant: React.ComponentProps<typeof Badge>['variant'] }
> = {
  pendente: { label: 'Na fila', variant: 'secondary' },
  consultando: { label: 'Consultando', variant: 'info' },
  baixado: { label: 'Baixado', variant: 'success' },
  portal: { label: 'Portal DT-e', variant: 'warning' },
  nao_encontrado: { label: 'Não encontrado', variant: 'secondary' },
  erro: { label: 'Erro', variant: 'danger' },
  cancelado: { label: 'Cancelado', variant: 'outline' },
}

const TERMINAL = new Set(['baixado', 'portal', 'nao_encontrado', 'cancelado'])

const DIRECAO_META: Record<
  string,
  { label: string; variant: React.ComponentProps<typeof Badge>['variant']; ordem: number }
> = {
  ENTRADA: { label: 'Entradas (tomadas)', variant: 'success', ordem: 0 },
  SAIDA: { label: 'Saídas (emitidas)', variant: 'warning', ordem: 1 },
  AMBAS: { label: 'Entrada e saída', variant: 'info', ordem: 2 },
  INDETERMINADA: { label: 'Indefinidas', variant: 'secondary', ordem: 3 },
}

function direcaoMeta(direcao: string | null | undefined) {
  const key = (direcao ?? 'INDETERMINADA').toUpperCase()
  return DIRECAO_META[key] ?? DIRECAO_META.INDETERMINADA!
}

function statusBadge(status: string) {
  const meta = STATUS_META[status] ?? { label: status, variant: 'secondary' as const }
  if (status === 'consultando') {
    return (
      <Badge variant="info" className="gap-1">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        {meta.label}
      </Badge>
    )
  }
  if (status === 'baixado') {
    return (
      <Badge variant="success" className="gap-1">
        <CheckCircle2 className="pv-anim-check-pop h-3 w-3" aria-hidden />
        {meta.label}
      </Badge>
    )
  }
  if (status === 'pendente') {
    return (
      <Badge variant="secondary" className="gap-1">
        <Clock className="h-3 w-3" aria-hidden />
        {meta.label}
      </Badge>
    )
  }
  if (status === 'erro') {
    return (
      <Badge variant="danger" className="gap-1">
        <AlertCircle className="h-3 w-3" aria-hidden />
        {meta.label}
      </Badge>
    )
  }
  return <Badge variant={meta.variant}>{meta.label}</Badge>
}

const COVERAGE_META: Record<
  string,
  { label: string; variant: React.ComponentProps<typeof Badge>['variant'] }
> = {
  pendente: { label: 'Aguardando envio', variant: 'secondary' },
  solicitado: { label: 'Solicitado', variant: 'info' },
  baixado: { label: 'Baixado', variant: 'success' },
  'sem-movimento': { label: 'Sem movimento', variant: 'outline' },
  erro: { label: 'Erro', variant: 'danger' },
}

const ETA_FMT = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
const ETA_FMT_LONGO = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
})

/** Data curta (dd/mm hh:mm) do prazo estimado; nunca promete o que não há. */
function formatEta(iso: string | null | undefined): string {
  if (!iso) return 'Sem previsão'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'Sem previsão'
  return ETA_FMT.format(new Date(ms))
}

function formatEtaLongo(iso: string | null | undefined): string {
  if (!iso) return 'Sem previsão'
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return 'Sem previsão'
  return ETA_FMT_LONGO.format(new Date(ms))
}

/** Situação agregada de uma empresa na fila de emitidas (pior caso primeiro). */
function empresaMeta(grupo: {
  abertas: number
  intervencoes: number
  emErro: number
  statusCounts: Record<string, number>
}): { label: string; variant: React.ComponentProps<typeof Badge>['variant'] } {
  if (grupo.intervencoes > 0) return { label: 'Intervenção manual', variant: 'danger' }
  if (grupo.emErro > 0) return { label: 'Com erros mediados', variant: 'warning' }
  if (grupo.abertas === 0) return { label: 'Concluída', variant: 'success' }
  if ((grupo.statusCounts.solicitado ?? 0) > 0)
    return { label: 'Solicitada · aguardando SEFAZ', variant: 'info' }
  return { label: 'Na fila', variant: 'secondary' }
}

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

/** Competência embutida no AAMM da chave (fallback quando o documento não veio). */
function competenciaDaChave(chave: string): string | null {
  const digits = (chave ?? '').replace(/\D/g, '')
  if (digits.length !== 44) return null
  const aa = Number(digits.slice(2, 4))
  const mm = Number(digits.slice(4, 6))
  if (!Number.isInteger(aa) || !Number.isInteger(mm) || mm < 1 || mm > 12) return null
  return `${aa < 50 ? 2000 + aa : 1900 + aa}-${String(mm).padStart(2, '0')}`
}

function mascaraChave(chave: string): string {
  return chave.replace(/(\d{4})(?=\d)/g, '$1 ').trim()
}

function nomeArquivo(relativePath: string | null | undefined): string | null {
  if (!relativePath) return null
  const parts = relativePath.split(/[\\/]/)
  return parts[parts.length - 1] || null
}

interface PastaAcervo {
  key: string
  competencia: string
  direcao: string
  itens: DfeChaveJobView[]
}

export function DfeRecoveryDialog({
  open,
  onOpenChange,
  initialCompanyId = '',
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Empresa já escolhida na Central; a fila abre filtrada nela. */
  initialCompanyId?: string
}) {
  const [companyId, setCompanyId] = React.useState(initialCompanyId)
  // A escolha da página vira o foco do diálogo a cada abertura; dentro dele o
  // usuário continua livre para trocar ou limpar (ver todas as empresas).
  React.useEffect(() => {
    if (open) setCompanyId(initialCompanyId)
  }, [open, initialCompanyId])
  const [keysText, setKeysText] = React.useState('')
  const [from, setFrom] = React.useState(() => addMonths(competenciaAtual(), -12))
  const [to, setTo] = React.useState(() => competenciaAtual())
  const [pastaAberta, setPastaAberta] = React.useState<Record<string, boolean>>({})
  const fileInputRef = React.useRef<HTMLInputElement>(null)

  const { data: clients } = useClients({ includePartners: true })
  const hasCompany = Boolean(companyId)

  // Mutations primeiro: o polling da fila depende de haver execução em curso.
  const enqueue = useDfeChavesEnqueue()
  const runChaves = useDfeChavesRunNow()
  const runSaidas = useDfeSaidasRunNow()
  const recuperar = useDfeRecuperarPeriodo()
  const retry = useDfeChaveRetry()
  const cancel = useDfeChaveCancel()
  const retryCoverage = useDfeSaidaRetryCoverage()

  const chaves = useDfeChaves(companyId, open && hasCompany, 2500)
  const counts = useDfeChaveCounts(companyId, open && hasCompany, 2500)
  // A fila de emitidas é visível SEM empresa selecionada (todas as empresas):
  // é o lugar onde se confere o que foi solicitado e o prazo de conclusão.
  const coverage = useDfeSaidaCoverage(companyId, open, 5000)

  const lista = React.useMemo(() => chaves.data ?? [], [chaves.data])
  const total = lista.length
  const consultando = lista.filter((job) => job.status === 'consultando').length
  const pendentes = lista.filter((job) => job.status === 'pendente').length
  const concluidos = lista.filter((job) => TERMINAL.has(job.status)).length
  const progresso = total > 0 ? Math.round((concluidos / total) * 100) : 0
  const emExecucao = runChaves.isPending || consultando > 0
  const ativos = pendentes > 0 || consultando > 0

  const pastas = React.useMemo<PastaAcervo[]>(() => {
    const map = new Map<string, PastaAcervo>()
    for (const job of lista) {
      if (job.status !== 'baixado') continue
      const competencia =
        job.documento?.competencia ?? competenciaDaChave(job.chaveAcesso) ?? 'sem-competência'
      const direcao = (job.documento?.direcao ?? 'INDETERMINADA').toUpperCase()
      const key = `${competencia}|${direcao}`
      const pasta = map.get(key) ?? { key, competencia, direcao, itens: [] }
      pasta.itens.push(job)
      map.set(key, pasta)
    }
    return [...map.values()].sort(
      (a, b) =>
        b.competencia.localeCompare(a.competencia) ||
        direcaoMeta(a.direcao).ordem - direcaoMeta(b.direcao).ordem,
    )
  }, [lista])

  const coverageRows = React.useMemo<DfeSaidaCoverageView[]>(
    () => coverage.data ?? [],
    [coverage.data],
  )
  const coverageCounts = React.useMemo(() => {
    const out = new Map<string, number>()
    for (const row of coverageRows) out.set(row.status, (out.get(row.status) ?? 0) + 1)
    return out
  }, [coverageRows])
  const clientsById = React.useMemo(() => {
    const map = new Map<string, { name: string; document: string | null }>()
    for (const client of clients ?? [])
      map.set(client.id, { name: client.name, document: client.document })
    return map
  }, [clients])
  const empresaNome = React.useCallback(
    (id: string) => clientsById.get(id)?.name ?? `Empresa ${id.slice(0, 8)}`,
    [clientsById],
  )
  // Relógio da estimativa = instante do último fetch (puro para o React):
  // o polling de 5 s atualiza enquanto há trabalho; digitar não recalcula.
  const agoraMs = coverage.dataUpdatedAt
  const coberturaGlobal = React.useMemo(
    () => summarizeSaidaEta(coverageRows, agoraMs),
    [coverageRows, agoraMs],
  )
  const coberturaPorEmpresa = React.useMemo(
    () =>
      summarizeSaidaByCompany(
        coverageRows.map((row) => ({ ...row, companyId: row.companyId, cnpj: row.cnpj })),
        agoraMs,
      ),
    [coverageRows, agoraMs],
  )
  const coberturaOrdenada = React.useMemo(
    () =>
      [...coverageRows].sort(
        (a, b) =>
          a.competencia.localeCompare(b.competencia) ||
          a.companyId.localeCompare(b.companyId) ||
          a.cnpj.localeCompare(b.cnpj),
      ),
    [coverageRows],
  )

  const handleEnqueue = async () => {
    if (!companyId) {
      toast.warning('Selecione a empresa antes de enfileirar as chaves.')
      return
    }
    if (!keysText.trim()) {
      toast.warning('Cole ou importe pelo menos uma chave de acesso.')
      return
    }
    try {
      const res = await enqueue.mutateAsync({ companyId, text: keysText, origem: 'lote' })
      const partes = [
        `${res.enfileiradas} enfileirada(s)`,
        res.reabertas > 0 ? `${res.reabertas} reaberta(s)` : '',
        res.duplicadas > 0 ? `${res.duplicadas} duplicada(s)` : '',
        res.invalidas.length > 0 ? `${res.invalidas.length} inválida(s)` : '',
        res.excedentes && res.excedentes > 0 ? `${res.excedentes} acima do limite por envio` : '',
      ].filter(Boolean)
      toast.success('Chaves processadas', { description: partes.join(' · ') })
      setKeysText('')
    } catch (err) {
      toast.error('Falha ao enfileirar chaves', { description: errorMessage(err) })
    }
  }

  const handleRunChaves = async () => {
    try {
      await runChaves.mutateAsync({ maxPerRun: 10 })
      toast.success('Recuperação por chave executada')
    } catch (err) {
      toast.error('Falha ao executar a recuperação', { description: errorMessage(err) })
    }
  }

  const handleRecuperar = async () => {
    if (!companyId) {
      toast.warning('Selecione a empresa antes de recuperar o período.')
      return
    }
    if (from > to) {
      toast.warning('Competência inicial não pode ser maior que a final.')
      return
    }
    try {
      const res = await recuperar.mutateAsync({ companyId, from, to })
      toast.success(`Período enfileirado: ${res.meses} competência(s)`, {
        description: `${res.criados} nova(s) · ${res.total} no total para o CNPJ ${res.anchor}.`,
      })
    } catch (err) {
      toast.error('Falha ao recuperar o período', { description: errorMessage(err) })
    }
  }

  const handleRunSaidas = async () => {
    try {
      await runSaidas.mutateAsync({ maxPortalPerTick: 8, maxChaves: 10 })
      toast.success('Worker de emitidas executado agora')
    } catch (err) {
      toast.error('Falha ao executar o worker', { description: errorMessage(err) })
    }
  }

  const busy =
    enqueue.isPending ||
    runChaves.isPending ||
    runSaidas.isPending ||
    recuperar.isPending ||
    retry.isPending ||
    cancel.isPending ||
    retryCoverage.isPending

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] max-w-5xl flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[var(--pv-accent)]" />
            Recuperar notas
          </DialogTitle>
          <DialogDescription>
            Baixe notas por chave de acesso ou recupere períodos antigos. O sistema controla cada
            pedido: fila, tentativas, backoff e resultado por item.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
          <span className="text-xs font-semibold text-[var(--pv-muted)]">Empresa:</span>
          <div className="min-w-0 flex-1 sm:w-80 sm:flex-initial">
            <DfeCombobox
              ariaLabel="Empresa da recuperação de notas"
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
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void handleRunSaidas()}
            title="Executa agora o worker de emitidas + a recuperação por chave"
          >
            <Play className={runSaidas.isPending ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'} />
            Executar agora
          </Button>
        </div>

        {/* Fila de emitidas (SAÍDA): a lista que faltava, por empresa, com prazo. */}
        <section
          aria-labelledby="saidas-fila-titulo"
          className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3
                id="saidas-fila-titulo"
                className="flex items-center gap-1.5 text-sm font-semibold text-[var(--pv-text)]"
              >
                <Timer className="h-4 w-4 text-[var(--pv-accent)]" aria-hidden />
                Notas emitidas solicitadas (NF-e de saída)
              </h3>
              <p className="text-xs text-[var(--pv-muted)]">
                {companyId
                  ? 'Fila desta empresa no portal SEFAZ/DT-e, competência por competência.'
                  : 'Todas as empresas com cobertura registrada. Escolha uma empresa acima para ver o detalhe por competência.'}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void handleRunSaidas()}
              title="Executa agora o worker de emitidas + a recuperação por chave"
            >
              <Play className={runSaidas.isPending ? 'h-4 w-4 animate-pulse' : 'h-4 w-4'} />
              Executar agora
            </Button>
          </div>

          {coverage.isLoading ? (
            <p
              role="status"
              aria-busy="true"
              className="flex items-center gap-2 rounded-[var(--pv-radius-sm)] border border-dashed border-[var(--pv-border)] px-3 py-4 text-xs text-[var(--pv-muted)]"
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Carregando solicitações de emitidas…
            </p>
          ) : coverage.isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)] bg-[var(--pv-danger-soft)]/40 px-3 py-3 text-xs text-[var(--pv-text)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-[var(--pv-danger)]" aria-hidden />
              <span className="min-w-0 flex-1">
                Não foi possível carregar as solicitações de emitidas.{' '}
                {errorMessage(coverage.error)}
              </span>
              <Button size="sm" variant="secondary" onClick={() => void coverage.refetch()}>
                Tentar novamente
              </Button>
            </div>
          ) : coverageRows.length === 0 ? (
            <p className="rounded-[var(--pv-radius-sm)] border border-dashed border-[var(--pv-border)] px-3 py-4 text-center text-xs text-[var(--pv-muted)]">
              {companyId
                ? 'Esta empresa ainda não tem competências registradas. Use "Recuperar período" abaixo para enfileirar.'
                : 'Nenhuma solicitação de notas emitidas registrada ainda. Use "Solicitar emitidas no portal" na Central ou recupere um período abaixo.'}
            </p>
          ) : (
            <>
              <div
                role="status"
                aria-live="polite"
                className="flex flex-wrap items-center gap-1.5 text-[11px]"
              >
                {[...coverageCounts.entries()].map(([status, qtd]) => (
                  <Badge key={status} variant={COVERAGE_META[status]?.variant ?? 'outline'}>
                    {COVERAGE_META[status]?.label ?? status}: {qtd}
                  </Badge>
                ))}
                <Badge variant="outline" className="gap-1">
                  <Clock className="h-3 w-3" aria-hidden />
                  Próxima ação: {formatEta(coberturaGlobal.nextActionAt)}
                </Badge>
                <Badge
                  variant="info"
                  className="gap-1"
                  title={formatEtaLongo(coberturaGlobal.estimatedCompletionAt)}
                >
                  <Timer className="h-3 w-3" aria-hidden />
                  Conclusão estimada: {formatEta(coberturaGlobal.estimatedCompletionAt)}
                </Badge>
              </div>

              {!companyId ? (
                <div className="max-h-56 overflow-y-auto rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)]">
                  <table className="w-full text-xs">
                    <caption className="sr-only">
                      Solicitações de notas emitidas por empresa, com prazo estimado
                    </caption>
                    <thead className="sticky top-0 bg-[var(--pv-panel-2)] text-left text-[var(--pv-muted)]">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Empresa
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Situação
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Competências
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Docs
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Próxima ação
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Conclusão estimada
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {coberturaPorEmpresa.map((grupo) => {
                        const meta = empresaMeta(grupo)
                        return (
                          <tr
                            key={grupo.companyId}
                            className="border-t border-[var(--pv-border)]/60"
                          >
                            <td className="px-3 py-2">
                              <button
                                type="button"
                                onClick={() => setCompanyId(grupo.companyId)}
                                className="min-w-0 text-left font-semibold text-[var(--pv-text)] underline-offset-2 hover:text-[var(--pv-accent)] hover:underline"
                              >
                                <span className="block truncate">
                                  {empresaNome(grupo.companyId)}
                                </span>
                                <span className="block truncate font-mono text-[10px] font-normal text-[var(--pv-faint)]">
                                  {grupo.cnpjs.map((cnpj) => formatDfeDocument(cnpj)).join(' · ') ||
                                    'CNPJ não informado'}
                                </span>
                              </button>
                            </td>
                            <td className="px-3 py-2">
                              <Badge variant={meta.variant}>{meta.label}</Badge>
                            </td>
                            <td className="px-3 py-2 tabular-nums text-[var(--pv-muted)]">
                              {grupo.concluidas}/{grupo.total} concluídas
                            </td>
                            <td className="px-3 py-2 tabular-nums">{grupo.docsTotal}</td>
                            <td className="px-3 py-2" title={formatEtaLongo(grupo.nextActionAt)}>
                              {formatEta(grupo.nextActionAt)}
                            </td>
                            <td
                              className="px-3 py-2 font-medium"
                              title={formatEtaLongo(grupo.estimatedCompletionAt)}
                            >
                              {formatEta(grupo.estimatedCompletionAt)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge variant="outline" className="gap-1">
                      <Building2 className="h-3 w-3" aria-hidden />
                      {empresaNome(companyId)}
                    </Badge>
                    <span className="text-[var(--pv-muted)]">
                      {coberturaGlobal.concluidas}/{coberturaGlobal.total} competência(s)
                      concluída(s) · {coberturaGlobal.abertas} aberta(s)
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)]">
                    <table className="w-full text-xs">
                      <caption className="sr-only">
                        Competências de notas emitidas desta empresa, com prazo estimado
                      </caption>
                      <thead className="sticky top-0 bg-[var(--pv-panel-2)] text-left text-[var(--pv-muted)]">
                        <tr>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Competência
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Status
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Docs
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Tentativas
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Próxima ação
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Conclusão estimada
                          </th>
                          <th scope="col" className="px-3 py-2 font-medium">
                            Último retorno
                          </th>
                          <th scope="col" className="px-3 py-2 text-right font-medium">
                            Ações
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {coberturaOrdenada.map((row) => {
                          const eta = estimateSaidaRow(row, agoraMs)
                          const meta = COVERAGE_META[row.status] ?? {
                            label: row.status,
                            variant: 'secondary' as const,
                          }
                          return (
                            <tr
                              key={`${row.companyId}|${row.cnpj}|${row.competencia}`}
                              className="border-t border-[var(--pv-border)]/60"
                            >
                              <td className="px-3 py-1.5 font-mono">{row.competencia}</td>
                              <td className="px-3 py-1.5">
                                <Badge
                                  variant={eta.phase === 'intervencao' ? 'danger' : meta.variant}
                                >
                                  {eta.phase === 'intervencao' ? 'Intervenção manual' : meta.label}
                                </Badge>
                              </td>
                              <td className="px-3 py-1.5 tabular-nums">{row.docsCount}</td>
                              <td className="px-3 py-1.5 tabular-nums">{row.attempts}</td>
                              <td className="px-3 py-1.5" title={formatEtaLongo(eta.nextActionAt)}>
                                {formatEta(eta.nextActionAt)}
                              </td>
                              <td
                                className="px-3 py-1.5"
                                title={formatEtaLongo(eta.estimatedCompletionAt)}
                              >
                                {formatEta(eta.estimatedCompletionAt)}
                              </td>
                              <td
                                className="max-w-[280px] truncate px-3 py-1.5 text-[var(--pv-muted)]"
                                title={row.lastError ?? row.lastOutcome ?? ''}
                              >
                                {row.lastError ?? row.lastOutcome ?? '—'}
                              </td>
                              <td className="px-3 py-1.5 text-right">
                                {row.status === 'erro' || eta.phase === 'intervencao' ? (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={busy}
                                    title="Reabrir esta competência na fila (zera tentativas e backoff)"
                                    onClick={() => {
                                      void retryCoverage
                                        .mutateAsync({
                                          companyId: row.companyId,
                                          competencia: row.competencia,
                                        })
                                        .then(() => toast.success('Competência reaberta na fila'))
                                        .catch((err) => toast.error(errorMessage(err)))
                                    }}
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  </Button>
                                ) : null}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              <p className="text-[10px] text-[var(--pv-faint)]">
                Previsão baseada nos prazos públicos da SEFAZ (processamento do SIGET em até ~48 h)
                e no ritmo do worker; pode variar. Intervenções manuais não têm data estimada.
              </p>
            </>
          )}
        </section>

        {/* Por chave de acesso */}
        <section className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--pv-text)]">Por chave de acesso</h3>
              <p className="text-xs text-[var(--pv-muted)]">
                Cole quantas chaves quiser (44 dígitos, uma por linha ou separadas por vírgula).
                Nota emitida pela empresa (rejeição 641) é encaminhada sozinha para o portal DT-e.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,.csv,text/plain"
                className="hidden"
                onChange={async (event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (!file) return
                  const text = await file.text()
                  setKeysText((current) => (current ? `${current}\n${text}` : text))
                  toast.info(`${file.name} carregado`, {
                    description: 'Revise as chaves e clique em Enfileirar.',
                  })
                }}
              />
              <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
                <Upload className="h-4 w-4" />
                Importar arquivo
              </Button>
            </div>
          </div>

          <textarea
            value={keysText}
            onChange={(event) => setKeysText(event.target.value)}
            rows={4}
            spellCheck={false}
            aria-label="Chaves de acesso para baixar"
            placeholder="35261112345678000199550010000012341000012340"
            className="w-full resize-y rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)] bg-[var(--pv-surface)] px-3 py-2 font-mono text-xs text-[var(--pv-text)] placeholder:text-[var(--pv-faint)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-600/30"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || !hasCompany} onClick={() => void handleEnqueue()}>
              <KeyRound className="h-4 w-4" />
              Enfileirar chaves
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !hasCompany}
              onClick={() => void handleRunChaves()}
            >
              <RefreshCw className={runChaves.isPending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
              Processar fila agora
            </Button>
            {counts.data ? (
              <div className="ml-auto flex flex-wrap items-center gap-1.5 text-[11px]">
                <Badge variant="secondary">{counts.data.pendentes} na fila</Badge>
                <Badge variant="success">{counts.data.baixados} baixadas</Badge>
                <Badge variant="warning">{counts.data.portal} no portal</Badge>
                <Badge variant="danger">{counts.data.erros} erro(s)</Badge>
              </div>
            ) : null}
          </div>

          {/* Progresso ao vivo da fila: shimmer enquanto consulta, barra pelo concluído. */}
          {total > 0 ? (
            <div
              role="status"
              aria-live="polite"
              className="space-y-1.5 rounded-[var(--pv-radius-sm)] border border-[var(--pv-border-subtle)] bg-[var(--pv-panel-2)]/60 px-3 py-2"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--pv-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      emExecucao
                        ? 'animate-pulse bg-[var(--pv-accent-solid)]'
                        : ativos
                          ? 'bg-[var(--pv-warning)]'
                          : 'bg-[var(--pv-success)]'
                    }`}
                    aria-hidden
                  />
                  {emExecucao
                    ? `Consultando ${Math.max(consultando, 1)} chave(s)…`
                    : ativos
                      ? `${pendentes} chave(s) na fila`
                      : 'Fila concluída'}
                </span>
                <span className="pv-num tabular-nums">
                  {concluidos}/{total} · {progresso}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progresso}
                aria-label="Progresso da recuperação por chave"
                className="pv-step-liquid h-1.5 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ${
                    emExecucao ? 'bg-[var(--pv-accent-solid)]' : 'bg-[var(--pv-success-solid)]'
                  }`}
                  style={{ width: `${Math.max(progresso, emExecucao ? 8 : 0)}%` }}
                />
                {emExecucao ? <span className="pv-step-wave" aria-hidden /> : null}
              </div>
            </div>
          ) : null}

          {lista.length === 0 ? (
            <p className="rounded-[var(--pv-radius-sm)] border border-dashed border-[var(--pv-border)] px-3 py-4 text-center text-xs text-[var(--pv-muted)]">
              {hasCompany
                ? 'Nenhuma chave enfileirada para esta empresa.'
                : 'Selecione uma empresa para ver e baixar chaves.'}
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)]">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--pv-panel-2)] text-left text-[var(--pv-muted)]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Chave</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Tentativas</th>
                    <th className="px-3 py-2 font-medium">Detalhe</th>
                    <th className="px-3 py-2 text-right font-medium">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.map((job) => (
                    <tr
                      key={job.id}
                      data-chave-status={job.status}
                      className={`border-t border-[var(--pv-border)]/60 transition-colors ${
                        job.status === 'consultando'
                          ? 'bg-[var(--pv-accent-soft)]/70'
                          : job.status === 'baixado'
                            ? 'bg-[var(--pv-success-soft)]/40'
                            : job.status === 'erro'
                              ? 'bg-[var(--pv-danger-soft)]/40'
                              : ''
                      }`}
                    >
                      <td className="px-3 py-1.5 font-mono" title={job.chaveAcesso}>
                        <span className="inline-flex items-center gap-1.5">
                          {job.status === 'consultando' ? (
                            <Loader2
                              className="h-3 w-3 shrink-0 animate-spin text-[var(--pv-accent)]"
                              aria-hidden
                            />
                          ) : job.status === 'baixado' ? (
                            <CheckCircle2
                              className="pv-anim-check-pop h-3 w-3 shrink-0 text-[var(--pv-success)]"
                              aria-hidden
                            />
                          ) : (
                            <span
                              className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--pv-faint)]"
                              aria-hidden
                            />
                          )}
                          {mascaraChave(job.chaveAcesso)}
                        </span>
                      </td>
                      <td className="px-3 py-1.5">{statusBadge(job.status)}</td>
                      <td className="px-3 py-1.5 tabular-nums">{job.attempts}</td>
                      <td
                        className="max-w-[260px] truncate px-3 py-1.5 text-[var(--pv-muted)]"
                        title={job.lastError ?? ''}
                      >
                        {job.lastError ?? (job.cstat ? `cStat ${job.cstat}` : '—')}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || job.status === 'consultando'}
                            title="Tentar novamente"
                            onClick={() => {
                              void retry
                                .mutateAsync(job.id)
                                .then(() => toast.success('Chave reaberta na fila'))
                                .catch((err) => toast.error(errorMessage(err)))
                            }}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={
                              busy || job.status === 'baixado' || job.status === 'consultando'
                            }
                            title="Cancelar"
                            onClick={() => {
                              void cancel
                                .mutateAsync(job.id)
                                .then(() => toast.success('Chave cancelada'))
                                .catch((err) => toast.error(errorMessage(err)))
                            }}
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pastas do acervo: cada chave baixada cai na pasta da competência + direção. */}
          {pastas.length > 0 ? (
            <div className="space-y-2">
              <h4 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                <FolderOpen className="h-3.5 w-3.5 text-[var(--pv-accent)]" aria-hidden />
                Pastas do acervo ({pastas.length})
              </h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {pastas.map((pasta) => {
                  const meta = direcaoMeta(pasta.direcao)
                  const aberta = pastaAberta[pasta.key] ?? true
                  return (
                    <div
                      key={pasta.key}
                      data-pasta={`${pasta.competencia}|${pasta.direcao}`}
                      className="pv-anim-slide-up overflow-hidden rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)] bg-[var(--pv-surface)]"
                    >
                      <button
                        type="button"
                        aria-expanded={aberta}
                        onClick={() =>
                          setPastaAberta((current) => ({
                            ...current,
                            [pasta.key]: !aberta,
                          }))
                        }
                        className="flex w-full items-center gap-2 bg-[var(--pv-panel-2)] px-2.5 py-2 text-left hover:bg-[var(--pv-accent-soft)]/50"
                      >
                        <FolderOpen
                          className="h-4 w-4 shrink-0 text-[var(--pv-accent)]"
                          aria-hidden
                        />
                        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[var(--pv-text)]">
                          {pasta.competencia}
                        </span>
                        <Badge variant={meta.variant} className="shrink-0">
                          {meta.label}
                        </Badge>
                        <Badge variant="outline" className="shrink-0 tabular-nums">
                          {pasta.itens.length}
                        </Badge>
                      </button>
                      {aberta ? (
                        <ul className="divide-y divide-[var(--pv-border)]/50">
                          {pasta.itens.map((job) => (
                            <li key={job.id} className="flex items-center gap-2 px-2.5 py-1.5">
                              <FileText
                                className="h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)]"
                                aria-hidden
                              />
                              <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--pv-text)]">
                                {nomeArquivo(job.documento?.xmlPath) ??
                                  `NF-e ${job.documento?.numero ?? ''}`.trim()}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] text-[var(--pv-faint)]">
                                …{job.chaveAcesso.slice(-8)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </div>
          ) : null}
        </section>

        {/* Por período */}
        <section className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--pv-text)]">
              <CalendarRange className="h-4 w-4 text-[var(--pv-accent)]" />
              Por período (competências)
            </h3>
            <p className="text-xs text-[var(--pv-muted)]">
              Enfileira TODOS os meses da faixa na cobertura de emitidas. O worker solicita no
              portal DT-e, aguarda o processamento da SEFAZ e baixa cada mês, reconciliando com o
              que já está arquivado.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-xs text-[var(--pv-muted)]">
              Competência inicial
              <Input
                type="month"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className="h-9 w-40"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--pv-muted)]">
              Competência final
              <Input
                type="month"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className="h-9 w-40"
              />
            </label>
            <Button size="sm" disabled={busy || !hasCompany} onClick={() => void handleRecuperar()}>
              <CalendarRange className="h-4 w-4" />
              Recuperar período
            </Button>
          </div>

          <p className="text-[11px] text-[var(--pv-muted)]">
            O andamento de cada competência e o prazo estimado ficam na fila acima.
          </p>
        </section>
      </DialogContent>
    </Dialog>
  )
}
