'use client'

import * as React from 'react'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { ClipboardCheck, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { ScreenSkeleton, SectionTitle, StatCard } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { StrongConfirmDialog } from '@/components/nfse/strong-confirm-dialog'
import {
  useNfseHomologacao,
  useNfseHomologacaoEvaluate,
  useNfseHomologacaoSetEvidence,
} from '@/lib/nfse-queries'
import { errorMessage } from '@/lib/api'

const STATUS_OPTIONS = [
  { value: 'pendente', label: 'Pendente' },
  { value: 'pass', label: 'PASS' },
  { value: 'warn', label: 'WARN' },
  { value: 'fail', label: 'FAIL' },
]

function statusBadge(status: string) {
  const s = String(status).toLowerCase()
  if (s === 'pass') return <Badge variant="success">PASS</Badge>
  if (s === 'warn') return <Badge variant="warning">WARN</Badge>
  if (s === 'fail') return <Badge variant="danger">FAIL</Badge>
  return <Badge variant="secondary">PENDENTE</Badge>
}

function NfseHomologacaoContent() {
  const sp = useSearchParams()
  const clientId = sp.get('clientId') ?? ''
  const scope = clientId ? 'client' : 'global'
  const q = useNfseHomologacao({ clientId: clientId || undefined, scope: scope as any })
  const evaluate = useNfseHomologacaoEvaluate()
  const setEvidence = useNfseHomologacaoSetEvidence()
  const data = q.data as any
  const items: any[] = data?.items ?? []

  const [editing, setEditing] = React.useState<any | null>(null)
  const [confirmOpen, setConfirmOpen] = React.useState(false)
  const [form, setForm] = React.useState({
    status: 'pendente',
    responsible: '',
    evidenceNote: '',
    evidenceRef: '',
    observation: '',
  })

  const openEvidence = (item: any) => {
    setEditing(item)
    setForm({
      status: String(item.status ?? 'pendente'),
      responsible: String(item.responsible ?? ''),
      evidenceNote: String(item.evidence_note ?? item.evidenceNote ?? ''),
      evidenceRef: String(item.evidence_ref ?? item.evidenceRef ?? ''),
      observation: '',
    })
    setConfirmOpen(true)
  }

  const onEvaluate = async () => {
    try {
      await evaluate.mutateAsync({ clientId: clientId || undefined, scope: scope as any })
      toast.success('Checks automáticos atualizados')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const onConfirmEvidence = async ({
    reason,
    confirmation,
  }: {
    reason: string
    confirmation: 'CIENTE'
  }) => {
    if (!editing) return
    try {
      await setEvidence.mutateAsync({
        clientId: clientId || undefined,
        scope: scope as any,
        itemKey: editing.item_key ?? editing.itemKey,
        status: form.status,
        responsible: form.responsible || undefined,
        evidenceNote: form.evidenceNote || undefined,
        evidenceRef: form.evidenceRef || undefined,
        observation: form.observation || reason,
        reason,
        confirmation,
      })
      toast.success('Evidência registrada')
      setConfirmOpen(false)
      setEditing(null)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const passCount = items.filter((i) => String(i.status) === 'pass').length
  const failCount = items.filter((i) => ['fail'].includes(String(i.status))).length
  const pendingCount = items.filter((i) => ['pendente', 'warn'].includes(String(i.status))).length

  return (
    <EmitterPageFrame
      clientId={clientId}
      active="homologacao"
      isLoading={q.isLoading}
      skeleton={<ScreenSkeleton variant="table" />}
    >
      <div className="mx-auto max-w-[1400px] space-y-6 px-6 py-6">
        <PageHeader
          eyebrow="Módulo NFS-e · Homologação"
          title="Checklist de homologação PR"
          description="Gate de Produção Restrita: checks automáticos + evidências manuais. Sem evidência, item não conta como pronto para piloto."
          icon={<ClipboardCheck className="h-5 w-5" />}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void onEvaluate()}
              disabled={evaluate.isPending}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${evaluate.isPending ? 'animate-spin' : ''}`} />{' '}
              Atualizar checks
            </Button>
          }
        />

        {q.error ? (
          <Alert variant="danger" title="Erro ao carregar homologação">
            {errorMessage(q.error)}
          </Alert>
        ) : null}

        <div className="grid gap-3 md:grid-cols-4">
          <StatCard label="PASS" value={String(passCount)} tone="success" />
          <StatCard label="WARN/PENDENTE" value={String(pendingCount)} tone="warning" />
          <StatCard label="FAIL" value={String(failCount)} tone="danger" />
          <StatCard
            label="Gate"
            value={data?.ready ? 'PRONTO' : 'BLOQUEADO'}
            tone={data?.ready ? 'success' : 'danger'}
            hint={data?.updatedAt ? new Date(data.updatedAt).toLocaleString('pt-BR') : undefined}
          />
        </div>

        <Alert
          variant={data?.ready ? 'success' : 'warning'}
          title={data?.ready ? 'Gate técnico local pronto' : 'Gate bloqueado'}
        >
          {data?.ready
            ? 'Todos os itens estão em PASS. Ainda é necessário validar evidências oficiais (Swagger/XSD/PR) antes do go-live.'
            : 'Existem itens pendentes/warn/fail. Registre evidências e corrija bloqueios antes do piloto em Produção Restrita.'}
        </Alert>

        <section className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)]">
          <div className="border-b border-[var(--pv-border)] px-4 py-3">
            <SectionTitle
              title="Itens do checklist"
              hint="Clique em Registrar evidência para atualizar status, responsável e observação."
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[var(--pv-surface-2)] text-left text-xs uppercase tracking-wide text-[var(--pv-text-muted)]">
                <tr>
                  <th className="px-4 py-3">Categoria</th>
                  <th className="px-4 py-3">Item</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Responsável</th>
                  <th className="px-4 py-3">Evidência</th>
                  <th className="px-4 py-3">Ação</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    key={item.id ?? item.item_key}
                    className="border-t border-[var(--pv-border)] align-top"
                  >
                    <td className="px-4 py-3 text-[var(--pv-text-muted)]">{item.category}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium">{item.title}</div>
                      <div className="mt-1 text-xs text-[var(--pv-text-muted)]">
                        {item.item_key}
                      </div>
                    </td>
                    <td className="px-4 py-3">{statusBadge(item.status)}</td>
                    <td className="px-4 py-3">{item.responsible || '—'}</td>
                    <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                      <div>{item.evidence_note || item.evidenceNote || '—'}</div>
                      {item.evidence_ref || item.evidenceRef ? (
                        <div className="mt-1">Ref: {item.evidence_ref || item.evidenceRef}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <Button size="sm" variant="secondary" onClick={() => openEvidence(item)}>
                        Registrar evidência
                      </Button>
                    </td>
                  </tr>
                ))}
                {items.length === 0 ? (
                  <tr>
                    <td className="px-4 py-8 text-center text-[var(--pv-text-muted)]" colSpan={6}>
                      Nenhum item de checklist.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        <StrongConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={editing ? `Evidência: ${editing.title}` : 'Registrar evidência'}
          description="Atualize o status do item com responsável e evidência. A alteração será auditada."
          confirmLabel="Salvar evidência"
          danger={false}
          busy={setEvidence.isPending}
          onConfirm={onConfirmEvidence}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Status">
              <Select
                id="hom-status"
                value={form.status}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                  setForm((f) => ({ ...f, status: e.target.value }))
                }
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Responsável">
              <Input
                id="hom-resp"
                value={form.responsible}
                onChange={(e) => setForm((f) => ({ ...f, responsible: e.target.value }))}
                placeholder="Nome/área"
              />
            </Field>
          </div>
          <Field label="Evidência / referência">
            <Input
              id="hom-ref"
              value={form.evidenceRef}
              onChange={(e) => setForm((f) => ({ ...f, evidenceRef: e.target.value }))}
              placeholder="URL, caminho, protocolo, hash..."
            />
          </Field>
          <Field label="Observação da evidência">
            <Textarea
              id="hom-note"
              value={form.evidenceNote}
              onChange={(e) => setForm((f) => ({ ...f, evidenceNote: e.target.value }))}
              rows={3}
            />
          </Field>
        </StrongConfirmDialog>
      </div>
    </EmitterPageFrame>
  )
}

export default function NfseHomologacaoPage() {
  return (
    <Suspense fallback={null}>
      <NfseHomologacaoContent />
    </Suspense>
  )
}
