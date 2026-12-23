'use client'

import * as React from 'react'
import { AlertTriangle, CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input, Label } from '@/components/ui/input'
import type { DfeQuarantineRetomarResult } from '@shared/contracts'
import type { DfeQuarantineItemView } from '@/lib/dfe-queries'
import { useDfeQuarantineRetomar } from '@/lib/dfe-queries'

/**
 * Retomada EXPLÍCITA de um item em quarentena.
 *
 * Confirmação com ator e motivo; o Main audita e tenta reaplicar o XML cru
 * preservado. Sucesso resolve a quarentena; falha registra a tentativa e a
 * quarentena CONTINUA aberta (o XML não é apagado) — a UI nunca afirma sucesso
 * sem o estado posterior devolvido pelo Main.
 */
export function DfeQuarantineRetomarDialog({
  item,
  open,
  onOpenChange,
}: {
  item: DfeQuarantineItemView | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const retomar = useDfeQuarantineRetomar()
  // O pai monta o diálogo com `key={item.id}`: cada item começa limpo sem
  // precisar de efeito de reset (setState síncrono em efeito é anti-padrão).
  const [ator, setAtor] = React.useState('')
  const [motivo, setMotivo] = React.useState('')
  const [resultado, setResultado] = React.useState<DfeQuarantineRetomarResult | null>(null)

  const confirmar = async () => {
    if (!item) return
    if (!ator.trim() || !motivo.trim()) {
      toast.error('Informe quem está retomando e o motivo.')
      return
    }
    try {
      const saida = await retomar.mutateAsync({
        id: item.id,
        ator: ator.trim(),
        motivo: motivo.trim(),
        confirmado: true,
      })
      setResultado(saida)
      if (saida.ok) {
        toast.success('Quarentena retomada', {
          description: saida.documentId
            ? `Documento aplicado: ${saida.documentId}`
            : 'XML reaplicado com sucesso.',
        })
      } else {
        toast.error('Retomada não aplicada', {
          description: `${saida.motivo ?? 'motivo não informado'} — a quarentena continua aberta.`,
        })
      }
    } catch (erro) {
      toast.error('Falha ao retomar a quarentena', {
        description: erro instanceof Error ? erro.message : String(erro),
      })
    }
  }

  const resolvida = resultado?.ok === true

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4" aria-hidden />
            Retomar item em quarentena
          </DialogTitle>
          <DialogDescription>
            O XML cru preservado é lido do disco e revalidado pelo ponto único de ingestão. Se
            passar, o documento/evento é aplicado e a quarentena é resolvida; se falhar, nada é
            apagado e a quarentena continua aberta com a tentativa registrada.
          </DialogDescription>
        </DialogHeader>

        {item ? (
          <div className="space-y-1 rounded-md border border-[var(--pv-border)] px-2.5 py-2 text-[11px]">
            <p className="font-semibold text-[var(--pv-text)]">
              {item.companyName ?? item.companyId}
            </p>
            <p className="text-[var(--pv-muted)]">
              <span className="font-mono">{item.chaveAcesso ?? item.nsu ?? item.id}</span> ·{' '}
              {item.reasonCode} · tentativa(s): {item.attemptCount}
            </p>
            {item.reasonMessage ? (
              <p className="text-[var(--pv-muted)]">{item.reasonMessage}</p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="quarentena-ator">Quem está retomando</Label>
          <Input
            id="quarentena-ator"
            value={ator}
            maxLength={120}
            onChange={(event) => setAtor(event.target.value)}
            placeholder="Nome de quem decide retomar"
          />
          <Label htmlFor="quarentena-motivo">Motivo</Label>
          <Input
            id="quarentena-motivo"
            value={motivo}
            maxLength={500}
            onChange={(event) => setMotivo(event.target.value)}
            placeholder="Por que este item está sendo retomado"
          />
        </div>

        {resultado ? (
          resultado.ok ? (
            <p className="flex items-start gap-1.5 rounded-md border border-[var(--pv-border)] px-2.5 py-2 text-[11px] leading-snug text-[var(--pv-success)]">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>
                Quarentena resolvida
                {resultado.documentId ? ` (documento ${resultado.documentId})` : ''}
                {resultado.evento ? ' (evento absorvido)' : ''}.
              </span>
            </p>
          ) : (
            <p className="flex items-start gap-1.5 rounded-md border border-[var(--pv-border)] px-2.5 py-2 text-[11px] leading-snug text-[var(--pv-danger)]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>
                Não foi possível aplicar: {resultado.motivo ?? 'motivo não informado'}. A quarentena
                continua aberta.
              </span>
            </p>
          )
        ) : null}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Fechar
          </Button>
          <Button
            type="button"
            disabled={retomar.isPending || resolvida}
            onClick={() => void confirmar()}
          >
            {retomar.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            )}
            {resolvida ? 'Resolvida' : 'Retomar'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
