'use client'

import * as React from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { RotateCcw, ArrowRight } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { AppShell } from '@/components/app-shell'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { selectEmitterView } from '@/components/nfse/nfse-emitter-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Field, Textarea } from '@/components/ui/input'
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
    if (justificativa.trim().length < 4) {
      toast.error('Informe uma justificativa com pelo menos 4 caracteres.')
      return
    }
    setBusy(true)
    try {
      await aurumBitPortal().nfse?.reemitir?.({
        noteId: id,
        motivo: 'outro',
        xMotivo: justificativa.trim(),
      })
      toast.success('Reemiss?o solicitada.')
      if (emitter) {
        selectEmitterView('notas', clientId)
      } else {
        router.push('/nfse')
      }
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
          <div className="grid gap-4">
            <Field label="Modo">
              <Select
                value={modo}
                onChange={(e) => setModo(e.target.value as 'substitui' | 'nova')}
              >
                <option value="substitui">Substitui a NF original (padrão)</option>
                <option value="nova">Nova nota (justificativa + aprovação)</option>
              </Select>
            </Field>
            {modo === 'nova' ? (
              <Field label="Justificativa">
                <Textarea
                  value={justificativa}
                  onChange={(e) => setJustificativa(e.target.value)}
                  placeholder="Justificativa"
                  aria-label="Justificativa"
                />
              </Field>
            ) : null}
          </div>
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)] sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2 text-sm text-[var(--pv-muted)]">
          <Badge variant="outline">Diff</Badge>
          <span className="text-xs">Alterações destacadas antes do envio.</span>
        </div>
        <Button
          onClick={() => void submit()}
          disabled={busy}
          className="h-10 w-full px-4 sm:w-auto"
        >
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

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId ?? ''} active="notas" isLoading={false}>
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
