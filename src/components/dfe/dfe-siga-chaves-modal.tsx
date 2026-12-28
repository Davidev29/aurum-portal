'use client'

import * as React from 'react'
import { KeyRound, FileText } from 'lucide-react'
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
import type { DfeSigaRunNowResult } from '@/lib/dfe-api'
import { useBuscaNotasStore } from '@/lib/busca-notas-store'

interface DfeSigaChavesModalProps {
  /** Controlado externamente (opcional). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Resultado a exibir (opcional; cai no store quando omitido). */
  resultado?: DfeSigaRunNowResult | null
}

function totalChavesDescobertas(resultado: DfeSigaRunNowResult | null | undefined): number {
  if (!resultado) return 0
  const soma = (resultado.porEmpresa ?? []).reduce(
    (acc, item) => acc + (item.modelos ?? []).reduce((a, m) => a + (m.chavesUnicas ?? 0), 0),
    0,
  )
  return soma > 0 ? soma : (resultado.enfileiradas ?? 0)
}

export function DfeSigaChavesModal({
  open: openProp,
  onOpenChange,
  resultado: resultadoProp,
}: DfeSigaChavesModalProps) {
  const storeOpen = useBuscaNotasStore((s) => s.sigaModalAberto)
  const storeResultado = useBuscaNotasStore((s) => s.sigaResultado)
  const fechar = useBuscaNotasStore((s) => s.fecharSigaModal)

  const isControlled = typeof openProp === 'boolean'
  const open = isControlled ? (openProp as boolean) : storeOpen
  const resultado = resultadoProp !== undefined ? resultadoProp : storeResultado

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (isControlled) {
        onOpenChange?.(next)
      } else if (!next) {
        fechar()
      } else {
        useBuscaNotasStore.getState().abrirSigaModal()
      }
    },
    [isControlled, onOpenChange, fechar],
  )

  const chaves = totalChavesDescobertas(resultado)
  const enfileiradas = resultado?.enfileiradas ?? 0
  const documentos = (resultado?.porEmpresa ?? []).reduce(
    (acc, item) => acc + item.coletando + item.denegados,
    0,
  )

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--pv-accent-soft-border)] bg-[var(--pv-accent-soft)] text-[var(--pv-accent)]">
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
            </span>
            Notas novas a serem baixadas (SIGA)
          </DialogTitle>
          <DialogDescription>
            Chaves descobertas pelo SIGA (empresas do Ceará) prontas para download.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                Chaves descobertas
              </p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-[var(--pv-text)]">
                {chaves}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                Na fila para download
              </p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-[var(--pv-text)]">
                {enfileiradas}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[var(--pv-muted)]">
                Documentos
              </p>
              <p className="mt-0.5 text-base font-bold tabular-nums text-[var(--pv-text)]">
                {documentos}
              </p>
            </div>
          </div>

          {(resultado?.porEmpresa ?? []).length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-[var(--pv-text)]">Por empresa / modelo</h3>
              <ul className="divide-y divide-[var(--pv-border-subtle)] rounded-lg border border-[var(--pv-border)]">
                {(resultado?.porEmpresa ?? []).map((item) => (
                  <li key={item.companyId} className="px-3 py-2">
                    <p className="text-xs font-semibold text-[var(--pv-text)]">{item.companyId}</p>
                    {(item.modelos ?? []).map((m, idx) => (
                      <div
                        key={`${item.companyId}-${m.modelo}-${idx}`}
                        className="mt-1 flex items-center gap-2 text-[11px] text-[var(--pv-muted)]"
                      >
                        <FileText className="h-3 w-3" aria-hidden />
                        <span>Modelo {m.modelo}</span>
                        <Badge variant="secondary">{m.chavesUnicas} chave(s)</Badge>
                        <span>· {m.enfileiradas} na fila</span>
                        {m.rejeitadas > 0 ? <span>· {m.rejeitadas} rejeitada(s)</span> : null}
                      </div>
                    ))}
                    {!item.modelos || item.modelos.length === 0 ? (
                      <p className="mt-1 text-[11px] text-[var(--pv-muted)]">
                        {item.enfileiradas} chave(s) na fila · {item.coletando + item.denegados}{' '}
                        documento(s)
                      </p>
                    ) : null}
                    {item.erro ? (
                      <p className="mt-1 text-[11px] text-[var(--pv-danger)]">{item.erro}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-xs text-[var(--pv-muted)]">Nenhuma chave descoberta nesta rodada.</p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => handleOpenChange(false)}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export { DfeSigaChavesModal as BuscaNotasSigaModal }
export { DfeSigaChavesModal as SigaChavesModal }
export default DfeSigaChavesModal
