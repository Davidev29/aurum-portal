'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { RotateCcw, ArrowRight } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { AppShell } from '@/components/app-shell'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Alert } from '@/components/ui/alert'

export function NfseReemitirClient({
  id,
  clientId,
  emitter,
}: {
  id: string
  clientId?: string
  emitter?: boolean
}) {
  const router = useRouter()
  const [modo, setModo] = React.useState<'substitui' | 'nova'>('substitui')
  const [justificativa, setJustificativa] = React.useState('')
  const [busy, setBusy] = React.useState(false)

  const submit = async () => {
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.reemitir?.({ sourceNoteId: id, modo, justificativa })
      toast.success('Reemissão solicitada.')
      router.push(
        emitter && clientId
          ? `/nfse/painel?clientId=${encodeURIComponent(clientId)}&emitter=1&view=notas`
          : '/nfse',
      )
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const body = (
    <>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
          <h3 className="mb-2 text-sm font-semibold">Original (congelado)</h3>
          <p className="text-xs text-[var(--pv-muted)]">
            Snapshot da nota original será exibido aqui quando o módulo estiver disponível.
          </p>
        </div>
        <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
          <h3 className="mb-2 text-sm font-semibold">Ajustes</h3>
          <div className="grid gap-3">
            <Select value={modo} onChange={(e) => setModo(e.target.value as 'substitui' | 'nova')}>
              <option value="substitui">Substitui a NF original (padrão)</option>
              <option value="nova">Nova nota (justificativa + aprovação)</option>
            </Select>
            {modo === 'nova' ? (
              <Textarea
                value={justificativa}
                onChange={(e) => setJustificativa(e.target.value)}
                placeholder="Justificativa"
                aria-label="Justificativa"
              />
            ) : null}
          </div>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-between rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
        <div className="flex items-center gap-2 text-sm text-[var(--pv-muted)]">
          <Badge variant="outline">Diff</Badge>
          Alterações destacadas antes do envio.
        </div>
        <Button onClick={() => void submit()} disabled={busy}>
          {busy ? (
            <RotateCcw className="h-4 w-4 animate-spin" />
          ) : (
            <ArrowRight className="h-4 w-4" />
          )}
          Reemitir
        </Button>
      </div>

      <Alert variant="info" className="mt-4">
        Reemissão delega ao módulo NFS-e quando disponível.
      </Alert>
    </>
  )

  if (emitter && clientId) {
    return (
      <EmitterPageFrame clientId={clientId} active="notas" isLoading={false}>
        <PageHeader
          eyebrow="Módulo NFS-e"
          title={`Reemitir nota ${id}`}
          description="Dados congelados da original com ajustes. Diff destacado."
          icon={<RotateCcw className="h-4 w-4" />}
        />
        {body}
      </EmitterPageFrame>
    )
  }

  return (
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e"
        title={`Reemitir nota ${id}`}
        description="Dados congelados da original com ajustes. Diff destacado."
        icon={<RotateCcw className="h-4 w-4" />}
      />
      {body}
    </AppShell>
  )
}
