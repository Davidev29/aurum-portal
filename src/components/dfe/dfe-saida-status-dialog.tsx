'use client'

import * as React from 'react'
import { AlertTriangle } from 'lucide-react'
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
import type { DfeSaidaStatus } from '@/lib/dfe-api'
import { useDfeSaidaStatus } from '@/lib/dfe-queries'

/**
 * Painel "Coleta de saída" — versão condensada.
 *
 * Apenas os KPIs e status essenciais: SIGA, chaves, janela SVRS e orquestrador.
 * Remove seções raramente úteis (recuperação de sessão, mandato, progresso vivo)
 * para deixar a interface mais limpa e focada no que o operador precisa ver.
 */

interface DfeSaidaStatusDialogProps {
  /** Empresa do filtro da Central (`null`/`'all'` = todas). */
  companyId?: string | null
}

const ORQUESTRADOR_LABEL: Record<string, string> = {
  off: 'Desligado',
  shadow: 'Observando (shadow)',
  on: 'Ativo',
}

function Contador({
  rotulo,
  valor,
  tom = 'neutro',
}: {
  rotulo: string
  valor: React.ReactNode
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
    </div>
  )
}

export function DfeSaidaStatusDialog({ companyId: _companyId }: DfeSaidaStatusDialogProps) {
  const [open, setOpen] = React.useState(false)
  const status = useDfeSaidaStatus(open)
  const dados: DfeSaidaStatus | undefined = status.data

  const semDados = dados?.siga?.competencias?.['sem-dados'] ?? 0
  const totalSiga = dados?.siga?.total ?? 0
  const pausadas = dados?.siga?.pausadas ?? 0
  const chavesDevidasAgora = dados?.chaves?.devidosAgora ?? 0
  const svrsUsadas = dados?.svrs?.usadas ?? 0
  const svrsLimite = dados?.svrs?.limite ?? 0
  const svrsBloqueadoAte = dados?.svrs?.bloqueadoAte ?? null
  const orquestradorModo = dados?.orquestrador?.modo ?? 'off'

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
        aria-expanded={false}
        aria-label={triggerTitle}
        title={triggerTitle}
        className="relative h-8 shrink-0 gap-1.5 px-2 text-[var(--pv-muted)] hover:text-[var(--pv-text)]"
      >
        <AlertTriangle className="h-4 w-4 shrink-0 text-[var(--pv-warning)]" aria-hidden />
        <span className="text-xs font-medium">Saída</span>
        {semDados > 0 ? (
          <span
            aria-hidden
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--pv-warning)]"
          />
        ) : null}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex h-[80vh] max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden">
          <DialogHeader className="shrink-0">
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              </span>
              Coleta de saída
              {dados ? (
                <Badge variant="secondary">
                  Orquestrador: {ORQUESTRADOR_LABEL[orquestradorModo] ?? orquestradorModo}
                </Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription>{triggerTitle}</DialogDescription>
          </DialogHeader>

          {status.isLoading ? (
            <p className="flex flex-1 items-center justify-center text-xs text-[var(--pv-muted)]">
              Lendo o estado da coleta…
            </p>
          ) : status.error ? (
            <p className="flex flex-1 items-center justify-center px-4 text-center text-xs leading-snug text-[var(--pv-danger)]">
              Não foi possível ler o estado da coleta. {(status.error as Error)?.message}
            </p>
          ) : dados ? (
            <div className="pv-scroll min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
              {/* Resumo superior */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Contador
                  rotulo="SIGA · abertas"
                  valor={totalSiga}
                  tom={
                    pausadas > 0
                      ? 'alerta'
                      : semDados > 0
                        ? 'alerta'
                        : semDados > 0
                          ? 'alerta'
                          : 'ok'
                  }
                />
                <Contador
                  rotulo="SIGA · sem dados"
                  valor={semDados}
                  tom={semDados > 0 ? 'alerta' : 'ok'}
                />
                <Contador
                  rotulo="Chaves · prontas agora"
                  valor={chavesDevidasAgora}
                  tom={chavesDevidasAgora > 0 ? 'ok' : 'neutro'}
                />
                <Contador
                  rotulo="SVRS · janela"
                  valor={`${svrsUsadas}/${svrsLimite}`}
                  tom={svrsBloqueadoAte ? 'erro' : svrsUsadas >= svrsLimite ? 'alerta' : 'neutro'}
                />
              </div>

              {/* SIGA por empresa — apenas se houver dados */}
              {totalSiga > 0 && (
                <section aria-label="Competências por empresa" className="space-y-1.5">
                  <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                    SIGA · competências por empresa
                  </h3>
                  {semDados > 0 ? (
                    <p className="text-[11px] text-[var(--pv-muted)]">
                      {semDados} competência(s) foram encerradas como <strong>sem dados</strong>.
                    </p>
                  ) : (
                    <p className="text-[11px] text-[var(--pv-muted)]">
                      Nenhuma competência em aberto.
                    </p>
                  )}
                </section>
              )}

              {/* Fila por chave + janela SVRS */}
              <section aria-label="Fila por chave" className="space-y-1.5">
                <h3 className="text-xs font-semibold text-[var(--pv-text)]">
                  Fila por chave (DF-e → Portal SVRS)
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <div className="text-xs">
                    <strong>Usadas:</strong> {svrsUsadas}/{svrsLimite}
                  </div>
                  <div className="text-xs">
                    <strong>Restantes:</strong> {svrsLimite - svrsUsadas}
                  </div>
                </div>
                {svrsBloqueadoAte && (
                  <p className="text-[11px] text-[var(--pv-muted)]">
                    Bloqueado até {new Date(svrsBloqueadoAte).toLocaleString()}
                  </p>
                )}
                <p className="text-[11px] text-[var(--pv-muted)]">
                  Janela iniciada em{' '}
                  {new Date(dados?.svrs?.janelaInicio ?? Date.now()).toLocaleString()}
                </p>
              </section>
            </div>
          ) : (
            <p className="flex flex-1 items-center justify-center text-xs text-[var(--pv-muted)]">
              Aguardando dados da coleta…
            </p>
          )}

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
