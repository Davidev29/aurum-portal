'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Download, Loader2 } from 'lucide-react'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { useIsEmitter, useSearchParam } from '@/lib/hooks'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { Button } from '@/components/ui/button'

import { Select } from '@/components/ui/select'
import { Field, Textarea } from '@/components/ui/input'

import { Alert } from '@/components/ui/alert'
import { Progress } from '@/components/ui/select'

export default function NfseExportarPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const emitter = useIsEmitter()
  const [ids, setIds] = React.useState('')
  const [formato, setFormato] = React.useState('AMBOS')
  const [busy, setBusy] = React.useState(false)
  const [progress, setProgress] = React.useState(0)

  const submit = async () => {
    const list = ids
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (list.length === 0) {
      toast.error('Informe ao menos um ID de nota.')
      return
    }
    setBusy(true)
    setProgress(10)
    try {
      await aurumBitPortal().nfse?.exportarLote?.({ ids: list, formato })
      setProgress(100)
      toast.success('Exportação em lote solicitada.')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
      setTimeout(() => setProgress(0), 1500)
    }
  }

  const content = (
    <>
      {!emitter ? (
        <PageHeader
          eyebrow="Módulo NFS-e"
          title="Exportar em lote"
          description="Selecione notas e formato (PDF/XML/AMBOS). Progresso determinado."
          icon={<Download className="h-5 w-5" />}
          actions={
            <Button onClick={() => void submit()} disabled={busy}>
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              Exportar
            </Button>
          }
        />
      ) : (
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold">Exportar em lote</h3>
            <p className="text-xs text-[var(--pv-muted)]">
              Selecione notas e formato (PDF/XML/AMBOS).
            </p>
          </div>
          <Button onClick={() => void submit()} disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Exportar
          </Button>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
          <Field
            label="IDs das notas"
            hint="Um por linha (ou separados por vírgula/ponto-e-vígula)."
          >
            <Textarea
              value={ids}
              onChange={(e) => setIds(e.target.value)}
              rows={10}
              placeholder={'id-1\nid-2'}
              aria-label="IDs das notas"
            />
          </Field>
        </div>
        <div className="space-y-4">
          <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
            <Field label="Formato">
              <Select value={formato} onChange={(e) => setFormato(e.target.value)}>
                <option value="PDF">PDF</option>
                <option value="XML">XML</option>
                <option value="AMBOS">AMBOS</option>
              </Select>
            </Field>
          </div>
          {busy ? (
            <div className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 shadow-[var(--pv-shadow)]">
              <p className="mb-2 text-xs text-[var(--pv-muted)]">Progresso</p>
              <Progress value={progress} />
            </div>
          ) : null}
        </div>
      </div>

      <Alert variant="info" className="mt-4">
        Exportação em lote delega ao módulo NFS-e quando disponível.
      </Alert>
    </>
  )

  if (emitter) {
    return (
      <EmitterPageFrame clientId={clientId} active="relatorios" isLoading={false}>
        {content}
      </EmitterPageFrame>
    )
  }

  return <AppShell>{content}</AppShell>
}
