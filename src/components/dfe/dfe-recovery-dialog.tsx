'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  FileText,
  FolderOpen,
  KeyRound,
  Loader2,
  RefreshCw,
  RotateCcw,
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
import { DfeCombobox } from './dfe-combobox'
import { useClients } from '@/lib/queries'
import { errorMessage } from '@/lib/api'
import {
  useDfeChaveCancel,
  useDfeChaveCounts,
  useDfeChaveRetry,
  useDfeChaves,
  useDfeChavesEnqueue,
  useDfeChavesRunNow,
} from '@/lib/dfe-recovery-queries'
import type { DfeChaveJobView } from '@/lib/dfe-api'

/**
 * Recuperação de notas por chave de acesso: cola/importa chaves de períodos
 * passados; cada uma vira um job durável que o main processa (consChNFe e,
 * quando emitida pela empresa, a fila do portal SEFAZ-CE).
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
  portal: { label: 'Portal SEFAZ', variant: 'warning' },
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
  const [pastaAberta, setPastaAberta] = React.useState<Record<string, boolean>>({})
  const fileInputRef = React.useRef<HTMLInputElement>(null)

  const { data: clients } = useClients({ includePartners: true })
  const hasCompany = Boolean(companyId)

  // Mutations primeiro: o polling da fila depende de haver execução em curso.
  const enqueue = useDfeChavesEnqueue()
  const runChaves = useDfeChavesRunNow()
  const retry = useDfeChaveRetry()
  const cancel = useDfeChaveCancel()

  const chaves = useDfeChaves(companyId, open && hasCompany, 2500)
  const counts = useDfeChaveCounts(companyId, open && hasCompany, 2500)
  // A fila de emitidas é visível SEM empresa selecionada (todas as empresas):
  // é o lugar onde se confere o que foi solicitado e o prazo de conclusão.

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

  const busy = enqueue.isPending || runChaves.isPending || retry.isPending || cancel.isPending

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] max-w-5xl flex-col gap-4 overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-[var(--pv-accent)]" />
            Recuperar notas
          </DialogTitle>
          <DialogDescription>Recupere notas por chave de acesso.</DialogDescription>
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
        </div>

        {/* Por chave de acesso */}
        <section className="space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[var(--pv-text)]">Por chave de acesso</h3>
              <p className="text-xs text-[var(--pv-muted)]">
                44 dígitos, uma por linha ou separadas por vírgula. Emitida pela empresa (641) entra
                na fila do portal SEFAZ-CE.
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
      </DialogContent>
    </Dialog>
  )
}
