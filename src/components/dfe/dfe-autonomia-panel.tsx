'use client'

import * as React from 'react'
import { AlertTriangle, Gauge, Loader2 } from 'lucide-react'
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
import type { DfeAutonomiaSnapshot } from '@/lib/dfe-api'
import { useDfeOrquestradorAutonomia } from '@/lib/dfe-queries'

/**
 * Painel de autonomia da coleta de saída: KPIs K1–K10 (medidos × não
 * medidos), censo aberto, motivos de estacionamento, fila e janela.
 *
 * Só consulta enquanto o diálogo está aberto (polling de 15 s no hook). Um KPI
 * `nao-medido` mostra o motivo e NUNCA um zero: a ausência de fonte não vira
 * número.
 */

type Kpi = DfeAutonomiaSnapshot['kpis'][number]
type Tom = 'ok' | 'alerta' | 'erro' | 'neutro'

const MODO_LABEL: Record<string, string> = {
  off: 'Desligado',
  shadow: 'Observando (shadow)',
  on: 'Ativo',
}

function formatarMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`
  const horas = Math.floor(ms / 3_600_000)
  const minutos = Math.round((ms % 3_600_000) / 60_000)
  return minutos > 0 ? `${horas}h${String(minutos).padStart(2, '0')}` : `${horas}h`
}

function formatarDataHora(iso: string | null | undefined): string {
  if (!iso) return '—'
  const data = new Date(iso)
  if (Number.isNaN(data.getTime())) return '—'
  return data.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatarValor(kpi: Kpi): string {
  if (kpi.estado !== 'medido' || kpi.valor === null) return 'Não medido'
  if (kpi.unidade === 'milissegundos') return formatarMs(kpi.valor)
  if (kpi.unidade === 'porcentagem') return `${kpi.valor.toFixed(1)}%`
  return new Intl.NumberFormat('pt-BR').format(kpi.valor)
}

function tomDoKpi(kpi: Kpi): Tom {
  if (kpi.estado !== 'medido') return 'neutro'
  if (kpi.id === 'K9') return 'ok'
  if (kpi.id === 'K3' || kpi.id === 'K4' || kpi.id === 'K8' || kpi.id === 'K7') {
    return (kpi.valor ?? 0) > 0 ? 'erro' : 'ok'
  }
  return 'neutro'
}

const TONE_TEXT: Record<Tom, string> = {
  ok: 'text-[var(--pv-success)]',
  alerta: 'text-[var(--pv-warning)]',
  erro: 'text-[var(--pv-danger)]',
  neutro: 'text-[var(--pv-text)]',
}

function KpiCard({ kpi }: { kpi: Kpi }) {
  const medido = kpi.estado === 'medido'
  const tom = tomDoKpi(kpi)
  return (
    <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
          {kpi.id} · {kpi.titulo}
        </span>
        <Badge
          variant={
            medido
              ? tom === 'erro'
                ? 'danger'
                : tom === 'ok'
                  ? 'success'
                  : 'secondary'
              : 'outline'
          }
        >
          {medido ? 'medido' : 'não medido'}
        </Badge>
      </div>
      <p className={`pv-num mt-1.5 text-xl font-semibold leading-none ${TONE_TEXT[tom]}`}>
        {formatarValor(kpi)}
      </p>
      {kpi.meta ? (
        <p className="mt-1 text-[10.5px] text-[var(--pv-faint)]">meta: {kpi.meta}</p>
      ) : null}
      {medido ? (
        kpi.observacao ? (
          <p className="mt-1 text-[11px] leading-snug text-[var(--pv-muted)]">{kpi.observacao}</p>
        ) : null
      ) : (
        <p className="mt-1 text-[11px] leading-snug text-[var(--pv-muted)]">{kpi.motivo}</p>
      )}
      {medido && kpi.evidencia.length > 0 ? (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[10.5px] text-[var(--pv-faint)] hover:text-[var(--pv-muted)]">
            Evidência ({kpi.evidencia.length})
          </summary>
          <ul className="mt-1 space-y-0.5 text-[10.5px] leading-snug text-[var(--pv-muted)]">
            {kpi.evidencia.map((linha) => (
              <li key={linha} className="break-words [overflow-wrap:anywhere]">
                {linha}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {kpi.fonte ? (
        <p className="mt-1 truncate text-[10px] text-[var(--pv-faint)]" title={kpi.fonte}>
          fonte: {kpi.fonte}
        </p>
      ) : null}
    </div>
  )
}

function Contador({
  rotulo,
  valor,
  tom = 'neutro',
}: {
  rotulo: string
  valor: React.ReactNode
  tom?: Tom
}) {
  return (
    <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
        {rotulo}
      </p>
      <p className={`pv-num mt-0.5 text-base font-bold ${TONE_TEXT[tom]}`}>{valor}</p>
    </div>
  )
}

export interface DfeAutonomiaPanelProps {
  /** Controlado (testes); ausente = o próprio painel abre pelo botão. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

export function DfeAutonomiaPanel({ open: openProp, onOpenChange }: DfeAutonomiaPanelProps = {}) {
  const [openInterno, setOpenInterno] = React.useState(false)
  const open = openProp ?? openInterno
  const setOpen = onOpenChange ?? setOpenInterno
  const status = useDfeOrquestradorAutonomia(open)
  const dados: DfeAutonomiaSnapshot | undefined = status.data

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Abrir painel de autonomia da coleta"
        title="KPIs de autonomia: limbo, duplicidade, MTTR, orçamento, bloqueios, censo e estacionamento"
        className="h-8 shrink-0 gap-1.5 px-2 text-[var(--pv-muted)] hover:text-[var(--pv-text)]"
      >
        <Gauge className="h-4 w-4 shrink-0" aria-hidden />
        <span className="text-xs font-medium">Autonomia</span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[90vh] max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
                <Gauge className="h-3.5 w-3.5" aria-hidden />
              </span>
              Autonomia da coleta
              {dados ? (
                <Badge variant="secondary">
                  Orquestrador: {MODO_LABEL[dados.modo] ?? dados.modo}
                </Badge>
              ) : null}
              {status.isFetching ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-[var(--pv-faint)]"
                  aria-label="Atualizando"
                />
              ) : null}
            </DialogTitle>
            <DialogDescription>
              KPIs medidos e não medidos do orquestrador autônomo da saída. Um KPI sem fonte aparece
              como não medido com o motivo — nunca como zero.
            </DialogDescription>
          </DialogHeader>

          {status.isLoading ? (
            <p
              aria-busy="true"
              className="flex flex-1 items-center justify-center text-xs text-[var(--pv-muted)]"
            >
              Lendo a autonomia da coleta…
            </p>
          ) : status.error ? (
            <p className="flex flex-1 items-center justify-center px-4 text-center text-xs leading-snug text-[var(--pv-danger)]">
              Não foi possível ler o painel de autonomia. {(status.error as Error)?.message}
            </p>
          ) : dados ? (
            <div className="pv-scroll min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              {/* KPIs */}
              <section aria-label="KPIs de autonomia" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  KPIs · {dados.kpis.filter((kpi) => kpi.estado === 'medido').length} medido(s) de{' '}
                  {dados.kpis.length}
                </h3>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {dados.kpis.map((kpi) => (
                    <KpiCard key={kpi.id} kpi={kpi} />
                  ))}
                </div>
              </section>

              {/* Censo aberto */}
              <section aria-label="Censo aberto" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Censo aberto · {dados.censo.abertos} fingerprint(s) sem triagem
                </h3>
                {dados.censo.itens.length === 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Nenhum fingerprint aberto no censo.
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {dados.censo.itens.map((item) => (
                      <li
                        key={item.fingerprint}
                        className="flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--pv-border)] px-2 py-1.5 text-[11px]"
                      >
                        <Badge variant="warning">{item.classe}</Badge>
                        {item.lane ? <Badge variant="outline">{item.lane}</Badge> : null}
                        {item.httpStatus !== null ? (
                          <Badge variant="outline">HTTP {item.httpStatus}</Badge>
                        ) : null}
                        {item.cstat ? <Badge variant="outline">cStat {item.cstat}</Badge> : null}
                        <code
                          className="font-mono text-[10.5px] text-[var(--pv-muted)]"
                          title={item.fingerprint}
                        >
                          {item.fingerprint.slice(0, 12)}…
                        </code>
                        <span className="text-[var(--pv-muted)]">
                          {item.ocorrencias}× · última {formatarDataHora(item.ultimaEm)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {dados.censo.porClasse.length > 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Por classe:{' '}
                    {dados.censo.porClasse
                      .map((item) => `${item.classe} ${item.total}`)
                      .join(' · ')}
                  </p>
                ) : null}
              </section>

              {/* Motivos de estacionamento */}
              <section aria-label="Motivos de estacionamento" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Estacionamento · {dados.estacionamento.total} caso(s) estacionado(s) ou em
                  quarentena
                </h3>
                {dados.estacionamento.porMotivo.length === 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Nenhum caso estacionado ou em quarentena.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {dados.estacionamento.porMotivo.map((item) => (
                      <Badge key={item.motivo} variant="warning" className="max-w-full">
                        <span className="truncate" title={item.motivo}>
                          {item.motivo}
                        </span>
                        <strong className="tabular-nums">{item.total}</strong>
                      </Badge>
                    ))}
                  </div>
                )}
                {dados.estacionamento.porEstado.length > 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Por estado:{' '}
                    {dados.estacionamento.porEstado
                      .map((item) => `${item.estado} ${item.total}`)
                      .join(' · ')}
                  </p>
                ) : null}
              </section>

              {/* Fila */}
              <section aria-label="Fila do ledger" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">Fila do ledger</h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Contador rotulo="Casos" valor={dados.fila.totalCasos} />
                  <Contador rotulo="Ativos" valor={dados.fila.ativos} />
                  <Contador rotulo="Devidos agora" valor={dados.fila.devidosAgora} />
                  <Contador
                    rotulo="Limbo"
                    valor={dados.fila.limbo}
                    tom={dados.fila.limbo > 0 ? 'erro' : 'ok'}
                  />
                </div>
                <p className="text-[11px] text-[var(--pv-muted)]">
                  Próximo agendado: {formatarDataHora(dados.fila.proximoEm)} · terminais sem
                  evidência: {dados.fila.terminaisSemEvidencia}
                </p>
                {dados.fila.porEstado.length > 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Por estado:{' '}
                    {dados.fila.porEstado.map((item) => `${item.estado} ${item.total}`).join(' · ')}
                  </p>
                ) : null}
              </section>

              {/* Janela + conciliação */}
              <section aria-label="Janela do portal" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Janela {dados.janela.servico}
                </h3>
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={dados.janela.limite}
                  aria-valuenow={dados.janela.usadas}
                  aria-label="Uso da janela do portal"
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--pv-panel-2)]"
                >
                  <div
                    className={`h-full rounded-full ${
                      dados.janela.bloqueadoAte
                        ? 'bg-[var(--pv-danger)]'
                        : 'bg-[var(--pv-accent-solid)]'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        (dados.janela.usadas / Math.max(1, dados.janela.limite)) * 100,
                      )}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-[var(--pv-muted)]">
                  {dados.janela.usadas} de {dados.janela.limite} usadas · {dados.janela.restantes}{' '}
                  restantes · janela iniciada em {formatarDataHora(dados.janela.janelaInicio)}
                  {dados.janela.bloqueadoAte
                    ? ` · bloqueado até ${formatarDataHora(dados.janela.bloqueadoAte)}`
                    : ''}
                </p>
                {dados.janela.ultimoErro ? (
                  <p className="text-[11px] leading-snug text-[var(--pv-danger)]">
                    Último aviso: {dados.janela.ultimoErro}
                  </p>
                ) : null}
                {dados.janela.reconciliacao.estado === 'medido' ? (
                  <p
                    className={`flex items-start gap-1.5 text-[11px] leading-snug ${
                      dados.janela.reconciliacao.divergencia !== 0
                        ? 'text-[var(--pv-warning)]'
                        : 'text-[var(--pv-success)]'
                    }`}
                  >
                    {dados.janela.reconciliacao.divergencia !== 0 ? (
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    ) : null}
                    <span>
                      Conciliação SVRS: orçamento {dados.janela.reconciliacao.orcamentoContagem} ×
                      portal {dados.janela.reconciliacao.portalUsadas} · divergência{' '}
                      {dados.janela.reconciliacao.divergencia}
                      {dados.janela.reconciliacao.janelaAlinhada
                        ? ' (janelas alinhadas)'
                        : ' (janelas não alinhadas: indício, não prova)'}
                    </span>
                  </p>
                ) : (
                  <p className="text-[11px] leading-snug text-[var(--pv-muted)]">
                    Conciliação não medida: {dados.janela.reconciliacao.motivo}
                  </p>
                )}
              </section>

              {/* MTTR por classe */}
              <section aria-label="MTTR por classe" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Tempo até o XML · p50/p90 por classe
                </h3>
                {dados.mttr.estado === 'nao-medido' ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">{dados.mttr.motivo}</p>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-[var(--pv-border)]">
                    <Table scroll={false} className="text-xs">
                      <TableHeader>
                        <TableRow>
                          <TableHead className="py-2 sm:py-2">Classe</TableHead>
                          <TableHead className="py-2 sm:py-2">Amostras</TableHead>
                          <TableHead className="py-2 sm:py-2">p50</TableHead>
                          <TableHead className="py-2 sm:py-2">p90</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {dados.mttr.porClasse.map((classe) => (
                          <TableRow key={classe.classe}>
                            <TableCell className="py-2 font-medium sm:py-2">
                              {classe.classe}
                            </TableCell>
                            <TableCell className="pv-num py-2 sm:py-2">{classe.amostras}</TableCell>
                            <TableCell className="pv-num py-2 sm:py-2">
                              {formatarMs(classe.p50Ms)}
                            </TableCell>
                            <TableCell className="pv-num py-2 sm:py-2">
                              {formatarMs(classe.p90Ms)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </section>

              {/* Orçamentos por dimensão */}
              <section aria-label="Orçamentos por dimensão" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Orçamentos por dimensão
                </h3>
                {dados.orcamentos.length === 0 ? (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Nenhuma dimensão de orçamento registrada.
                  </p>
                ) : (
                  <div className="overflow-hidden rounded-lg border border-[var(--pv-border)]">
                    <Table
                      scroll={false}
                      wrapperClassName="pv-scroll max-h-60 overflow-auto"
                      className="text-xs"
                    >
                      <TableHeader>
                        <TableRow>
                          <TableHead className="py-2 sm:py-2">Dimensão</TableHead>
                          <TableHead className="py-2 sm:py-2">Chave</TableHead>
                          <TableHead className="py-2 sm:py-2">Uso</TableHead>
                          <TableHead className="py-2 sm:py-2">Restante</TableHead>
                          <TableHead className="py-2 sm:py-2">Bloqueio</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {dados.orcamentos.map((orcamento) => (
                          <TableRow key={`${orcamento.dimensao}:${orcamento.chave}`}>
                            <TableCell className="py-2 font-medium sm:py-2">
                              {orcamento.dimensao}
                            </TableCell>
                            <TableCell
                              className="max-w-[220px] truncate py-2 font-mono text-[11px] sm:py-2"
                              title={orcamento.chave}
                            >
                              {orcamento.chave}
                            </TableCell>
                            <TableCell className="pv-num py-2 sm:py-2">
                              {orcamento.contagem}/{orcamento.limite}
                            </TableCell>
                            <TableCell className="pv-num py-2 sm:py-2">
                              {orcamento.restantes}
                            </TableCell>
                            <TableCell className="py-2 text-[11px] sm:py-2">
                              {orcamento.bloqueadoAte
                                ? formatarDataHora(orcamento.bloqueadoAte)
                                : '—'}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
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
