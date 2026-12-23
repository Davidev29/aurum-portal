'use client'

import * as React from 'react'
import { Activity, AlertTriangle, RefreshCw, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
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
import type { DfeProgressEvent, DfeSaidaStatus } from '@/lib/dfe-api'
import { formatCnpjFull } from '@/lib/dfe-format'
import { useDfeRealtimeBridge, useDfeSaidaReabrir, useDfeSaidaStatus } from '@/lib/dfe-queries'
import { timeAgo } from '@/lib/utils'
import { DfeRequerHumanoSection } from './dfe-requer-humano-section'
import { DfeRuntimeControls } from './dfe-runtime-controls'

/**
 * Painel "Coleta de saída": prova visual de que a fila anda (ou por que não
 * anda), lendo o estado durável do SIGA, da fila por chave, da janela do SVRS
 * e do ledger do orquestrador. Também reabre meses encerrados como sem-dados.
 *
 * Só consulta enquanto o diálogo está aberto; o progresso ao vivo vem do canal
 * `dfe:progress` pelo bridge em tempo real.
 */

interface DfeSaidaStatusDialogProps {
  /** Empresa do filtro da Central (`null`/`'all'` = todas). */
  companyId?: string | null
}

const COMPETENCIA_LABEL: Record<string, string> = {
  pendente: 'Na fila',
  executando: 'Executando',
  parcial: 'Parcial',
  concluido: 'Concluído',
  'sem-dados': 'Sem dados',
  erro: 'Erro',
  cancelado: 'Cancelado',
}

const CHAVE_LABEL: Record<string, string> = {
  pendente: 'Na fila',
  consultando: 'Consultando',
  baixado: 'XML baixado',
  portal: 'No portal',
  nao_encontrado: 'Não encontrada',
  erro: 'Erro',
  cancelado: 'Cancelada',
  bloqueado: 'Bloqueada',
  sem_acesso: 'Sem acesso',
  nao_distribuivel: 'Não distribuível',
  aguardando_ciencia: 'Aguardando ciência',
  evento: 'Evento',
}

const ORQUESTRADOR_LABEL: Record<string, string> = {
  off: 'Desligado',
  shadow: 'Observando (shadow)',
  on: 'Ativo',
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

function statusVariant(
  status: string,
): 'success' | 'warning' | 'danger' | 'secondary' | 'outline' | 'info' {
  if (status === 'concluido' || status === 'baixado' || status === 'evento') return 'success'
  if (status === 'sem-dados' || status === 'bloqueado' || status === 'aguardando_ciencia')
    return 'warning'
  if (status === 'erro' || status === 'sem_acesso' || status === 'nao_distribuivel') return 'danger'
  if (status === 'executando' || status === 'consultando') return 'info'
  if (status === 'pendente' || status === 'parcial') return 'secondary'
  return 'outline'
}

function Contador({
  rotulo,
  valor,
  detalhe,
  tom = 'neutro',
}: {
  rotulo: string
  valor: React.ReactNode
  detalhe?: React.ReactNode
  tom?: 'neutro' | 'ok' | 'alerta' | 'erro'
}) {
  const cor =
    tom === 'erro'
      ? 'text-[var(--pv-danger)]'
      : tom === 'alerta'
        ? 'text-[var(--pv-warning)]'
        : tom === 'ok'
          ? 'text-[var(--pv-success)]'
          : 'text-[var(--pv-text)]'
  return (
    <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
        {rotulo}
      </p>
      <p className={`mt-0.5 text-base font-bold tabular-nums ${cor}`}>{valor}</p>
      {detalhe ? <p className="mt-0.5 text-[11px] text-[var(--pv-muted)]">{detalhe}</p> : null}
    </div>
  )
}

function StatusChips({
  dados,
  labels,
}: {
  dados: Record<string, number>
  labels: Record<string, string>
}) {
  const entradas = Object.entries(dados).filter(([, n]) => n > 0)
  if (entradas.length === 0) {
    return <span className="text-[11px] text-[var(--pv-faint)]">Nenhum registro.</span>
  }
  return (
    <div className="flex flex-wrap gap-1">
      {entradas.map(([status, n]) => (
        <Badge key={status} variant={statusVariant(status)} className="gap-1">
          {labels[status] ?? status}
          <strong className="tabular-nums">{n}</strong>
        </Badge>
      ))}
    </div>
  )
}

export function DfeSaidaStatusDialog({ companyId }: DfeSaidaStatusDialogProps) {
  const [open, setOpen] = React.useState(false)
  const status = useDfeSaidaStatus(open)
  const reabrir = useDfeSaidaReabrir()
  const [ultimoProgresso, setUltimoProgresso] = React.useState<DfeProgressEvent | null>(null)

  // Bridge em tempo real: antes não havia consumidor para `dfe:progress`.
  useDfeRealtimeBridge((ev) => setUltimoProgresso(ev))

  const dados: DfeSaidaStatus | undefined = status.data
  const competencias = dados?.siga.competencias ?? {}
  const semDados = competencias['sem-dados'] ?? 0
  const abertas = Object.entries(competencias).reduce(
    (acc, [s, n]) => acc + (s === 'sem-dados' || s === 'concluido' || s === 'cancelado' ? 0 : n),
    0,
  )
  const empresas = React.useMemo(() => {
    const lista = dados?.siga.empresas ?? []
    if (!companyId || companyId === 'all') return lista
    return lista.filter((empresa) => empresa.companyId === companyId)
  }, [dados, companyId])

  const totalCasos = dados?.orquestrador.casos.reduce((acc, caso) => acc + caso.total, 0) ?? 0

  const handleReabrir = async () => {
    try {
      const res = await reabrir.mutateAsync(
        companyId && companyId !== 'all' ? { companyId } : undefined,
      )
      if (res.reabertas > 0) {
        toast.success(`${res.reabertas} competência(s) reaberta(s)`, {
          description: 'A coleta volta a tentar no próximo ciclo do worker.',
        })
      } else {
        toast.info('Nenhuma competência sem dados para reabrir.')
      }
    } catch (err) {
      toast.error('Falha ao reabrir competências', {
        description: (err as Error)?.message ?? 'Tente novamente.',
      })
    }
  }

  const triggerTitle =
    semDados > 0
      ? `Coleta de saída — ${semDados} competência(s) encerrada(s) sem dados`
      : 'Coleta de saída — SIGA, fila por chave e janela SVRS'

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
        <span className="text-xs font-medium">Saída</span>
        {semDados > 0 ? (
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
              Coleta de saída
              {dados ? (
                <Badge variant="secondary">
                  Orquestrador:{' '}
                  {ORQUESTRADOR_LABEL[dados.orquestrador.modo] ?? dados.orquestrador.modo}
                </Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription>
              Chaves no SIGA/SEFAZ-CE, fila por chave e download no Portal SVRS
              {companyId && companyId !== 'all'
                ? ' da empresa selecionada'
                : ' de todas as empresas'}
              .
              {dados?.ultimaAtividade
                ? ` Última atividade: ${timeAgo(dados.ultimaAtividade)}.`
                : ''}
            </DialogDescription>
          </DialogHeader>

          {status.isLoading ? (
            <p
              aria-busy="true"
              className="flex flex-1 items-center justify-center text-xs text-[var(--pv-muted)]"
            >
              Lendo o estado da coleta…
            </p>
          ) : status.error ? (
            <p className="flex flex-1 items-center justify-center px-4 text-center text-xs leading-snug text-[var(--pv-danger)]">
              Não foi possível ler o estado da coleta. {(status.error as Error)?.message}
            </p>
          ) : dados ? (
            <div className="pv-scroll min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              {/* Resumo */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Contador
                  rotulo="SIGA · abertas"
                  valor={abertas}
                  detalhe={`${dados.siga.total} competência(s) no total${
                    dados.siga.pausadas > 0 ? ` · ${dados.siga.pausadas} empresa(s) pausada(s)` : ''
                  }`}
                  tom={dados.siga.pausadas > 0 ? 'alerta' : abertas > 0 ? 'ok' : 'neutro'}
                />
                <Contador
                  rotulo="SIGA · sem dados"
                  valor={semDados}
                  detalhe={semDados > 0 ? 'veredito terminal' : 'nenhum mês encerrado'}
                  tom={semDados > 0 ? 'alerta' : 'ok'}
                />
                <Contador
                  rotulo="Chaves · prontas agora"
                  valor={dados.chaves.devidosAgora}
                  detalhe={`${dados.chaves.total} na fila · ${dados.chaves.devidosLegado} lane antiga · ${dados.chaves.devidosOrquestrador} orquestrador${
                    dados.chaves.devidosBloqueados > 0
                      ? ` · ${dados.chaves.devidosBloqueados} bloqueada(s)`
                      : ''
                  }`}
                  tom={
                    dados.chaves.devidosBloqueados > 0
                      ? 'alerta'
                      : dados.chaves.devidosAgora > 0
                        ? 'ok'
                        : 'neutro'
                  }
                />
                <Contador
                  rotulo="SVRS · janela"
                  valor={`${dados.svrs.usadas}/${dados.svrs.limite}`}
                  detalhe={
                    dados.svrs.bloqueadoAte
                      ? `bloqueado até ${formatDateTime(dados.svrs.bloqueadoAte)}`
                      : `${dados.svrs.restantes} consulta(s) restantes nesta hora`
                  }
                  tom={
                    dados.svrs.bloqueadoAte
                      ? 'erro'
                      : dados.svrs.restantes === 0
                        ? 'alerta'
                        : 'neutro'
                  }
                />
              </div>

              {/* Ação de reparo */}
              {semDados > 0 ? (
                <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--pv-warning-border,var(--pv-border))] bg-[var(--pv-warning-soft,var(--pv-panel-2))] px-3 py-2">
                  <AlertTriangle
                    className="h-4 w-4 shrink-0 text-[var(--pv-warning)]"
                    aria-hidden
                  />
                  <p className="min-w-[220px] flex-1 text-[11.5px] leading-snug text-[var(--pv-text)]">
                    {semDados} competência(s) foram encerradas como <strong>sem dados</strong>. Se o
                    veredito veio de uma sessão que não autenticou, reabra para o worker tentar de
                    novo.
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={reabrir.isPending}
                    onClick={() => void handleReabrir()}
                  >
                    {reabrir.isPending ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    )}
                    Reprocessar sem dados
                  </Button>
                </div>
              ) : null}

              {/* SIGA por empresa */}
              <section aria-label="Competências por empresa" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  SIGA · competências por empresa
                </h3>
                <div className="overflow-hidden rounded-lg border border-[var(--pv-border)]">
                  <Table
                    scroll={false}
                    wrapperClassName="pv-scroll max-h-64 overflow-auto"
                    className="min-w-[720px] text-xs"
                  >
                    <TableHeader className="sticky top-0 z-10 bg-[var(--pv-panel)]">
                      <TableRow>
                        <TableHead className="py-2 sm:py-2">Empresa</TableHead>
                        <TableHead className="py-2 sm:py-2">Situação</TableHead>
                        <TableHead className="py-2 sm:py-2">Último motivo</TableHead>
                        <TableHead className="py-2 sm:py-2">Próxima</TableHead>
                        <TableHead className="py-2 sm:py-2">Atividade</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {empresas.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={5}
                            className="py-6 text-center text-[var(--pv-muted)]"
                          >
                            Nenhuma competência planejada para este filtro.
                          </TableCell>
                        </TableRow>
                      ) : (
                        empresas.map((empresa) => (
                          <TableRow key={empresa.companyId}>
                            <TableCell className="max-w-[200px] py-2 sm:py-2">
                              <div className="truncate font-semibold text-[var(--pv-text)]">
                                {empresa.nome ?? 'Empresa sem nome'}
                              </div>
                              <div className="truncate text-[11px] text-[var(--pv-muted)]">
                                CNPJ {formatCnpjFull(empresa.cnpj)}
                              </div>
                              <Badge
                                variant={empresa.pausada ? 'warning' : 'outline'}
                                className="mt-1 max-w-full"
                                title={empresa.motivoBloqueio ?? undefined}
                              >
                                {ORQUESTRADOR_LABEL[empresa.modo] ?? empresa.modo}
                                {empresa.pausada ? ' · pausada' : ''}
                              </Badge>
                            </TableCell>
                            <TableCell className="max-w-[220px] py-2 sm:py-2">
                              <StatusChips dados={empresa.porStatus} labels={COMPETENCIA_LABEL} />
                            </TableCell>
                            <TableCell className="max-w-[260px] py-2 sm:py-2">
                              {empresa.ultimoErro ? (
                                <span
                                  className="block truncate text-[11px] text-[var(--pv-danger)]"
                                  title={empresa.ultimoErro}
                                >
                                  {empresa.ultimoErro}
                                </span>
                              ) : (
                                <span className="text-[var(--pv-faint)]">—</span>
                              )}
                            </TableCell>
                            <TableCell className="whitespace-nowrap py-2 text-[11px] text-[var(--pv-muted)] sm:py-2">
                              {formatDateTime(empresa.proximaEm)}
                            </TableCell>
                            <TableCell className="whitespace-nowrap py-2 text-[11px] text-[var(--pv-muted)] sm:py-2">
                              {empresa.ultimaAtividade ? timeAgo(empresa.ultimaAtividade) : '—'}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </section>

              {/* Fila por chave + janela */}
              <section aria-label="Fila por chave" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Fila por chave (DF-e → Portal SVRS)
                </h3>
                <StatusChips
                  dados={Object.fromEntries(
                    dados.chaves.porStatus.map((item) => [item.status, item.total]),
                  )}
                  labels={CHAVE_LABEL}
                />
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={dados.svrs.limite}
                  aria-valuenow={dados.svrs.usadas}
                  aria-label="Janela de consultas ao Portal SVRS"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
                >
                  <div
                    className={`h-full rounded-full ${
                      dados.svrs.bloqueadoAte
                        ? 'bg-[var(--pv-danger)]'
                        : 'bg-[var(--pv-accent-solid)]'
                    }`}
                    style={{
                      width: `${Math.min(100, (dados.svrs.usadas / Math.max(1, dados.svrs.limite)) * 100)}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-[var(--pv-muted)]">
                  Janela iniciada em {formatDateTime(dados.svrs.janelaInicio)} · {dados.svrs.usadas}{' '}
                  de {dados.svrs.limite} consultas usadas
                  {dados.svrs.bloqueadoAte
                    ? ` · bloqueado até ${formatDateTime(dados.svrs.bloqueadoAte)}`
                    : ''}
                  {dados.svrs.ultimoErro ? ` · último aviso: ${dados.svrs.ultimoErro}` : ''}
                </p>
              </section>

              {/* Recuperação de sessão */}
              <section aria-label="Recuperação de sessão" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Recuperação de sessão SIGA
                </h3>
                {dados.siga.recuperacao.length === 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Nenhuma empresa em recuperação.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {dados.siga.recuperacao.map((item) => (
                      <li
                        key={item.companyId}
                        className="flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--pv-border)] px-2 py-1.5 text-[11px]"
                      >
                        <Badge variant="warning">{item.fase}</Badge>
                        {item.classe ? <Badge variant="outline">{item.classe}</Badge> : null}
                        <span className="text-[var(--pv-muted)]">
                          ciclo {item.ciclos} · próxima {formatDateTime(item.proximaEm)}
                        </span>
                        {item.motivo ? (
                          <span
                            className="max-w-[380px] truncate text-[var(--pv-text)]"
                            title={item.motivo}
                          >
                            {item.motivo}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {/* Orquestrador */}
              <section aria-label="Orquestrador" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">Orquestrador</h3>
                <p className="text-[11px] text-[var(--pv-muted)]">
                  Modo{' '}
                  <strong>
                    {ORQUESTRADOR_LABEL[dados.orquestrador.modo] ?? dados.orquestrador.modo}
                  </strong>{' '}
                  {dados.orquestrador.modo !== dados.orquestrador.modoAmbiente
                    ? `(ambiente: ${
                        ORQUESTRADOR_LABEL[dados.orquestrador.modoAmbiente] ??
                        dados.orquestrador.modoAmbiente
                      })`
                    : ''}{' '}
                  · {totalCasos} caso(s) no ledger
                  {dados.orquestrador.casos.length > 0
                    ? ` (${dados.orquestrador.casos
                        .map((caso) => `${caso.estado}: ${caso.total}`)
                        .join(' · ')})`
                    : ''}
                  {dados.orquestrador.modo === 'shadow'
                    ? ' · em shadow o ledger só materializa: quem coleta são as lanes antigas.'
                    : ''}
                </p>
                {dados.orquestrador.pausaGlobal ? (
                  <p className="text-[11px] leading-snug text-[var(--pv-warning)]">
                    Pausado por {dados.orquestrador.pausaGlobal.ator} em{' '}
                    {formatDateTime(dados.orquestrador.pausaGlobal.em)}:{' '}
                    {dados.orquestrador.pausaGlobal.motivo}
                  </p>
                ) : null}
                {dados.orquestrador.mandatoCorrompido ? (
                  <p role="alert" className="text-[11px] leading-snug text-[var(--pv-danger)]">
                    {dados.orquestrador.motivoMandato ??
                      'Mandato ilegível: nenhuma empresa coleta até ser regravado.'}
                  </p>
                ) : null}
                {dados.orquestrador.empresas.length > 0 ? (
                  <ul className="flex flex-wrap gap-1.5">
                    {dados.orquestrador.empresas.map((empresa) => (
                      <li key={empresa.companyId}>
                        <Badge variant={empresa.pausada ? 'warning' : 'outline'}>
                          {empresa.nome ?? empresa.companyId} ·{' '}
                          {ORQUESTRADOR_LABEL[empresa.modoEfetivo] ?? empresa.modoEfetivo}
                          {empresa.pausa ? ' · pausada' : ''}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>

              {/* Mandato e kill switch: escrita auditada */}
              {open ? <DfeRuntimeControls enabled={open} /> : null}

              {/* Captcha/requer-humano: agrupado, retomada explícita */}
              {open ? <DfeRequerHumanoSection enabled={open} /> : null}

              {/* Progresso ao vivo */}
              <section aria-label="Progresso ao vivo" className="space-y-1">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">Ao vivo</h3>
                {ultimoProgresso ? (
                  <p className="flex items-center gap-1.5 text-[11px] text-[var(--pv-muted)]">
                    <span
                      className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--pv-accent-solid)]"
                      aria-hidden
                    />
                    <span className="truncate" title={ultimoProgresso.message}>
                      {ultimoProgresso.message ?? ultimoProgresso.stage ?? 'evento'}
                    </span>
                  </p>
                ) : (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Aguardando eventos do worker…
                  </p>
                )}
              </section>
            </div>
          ) : null}

          <DialogFooter className="shrink-0">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
