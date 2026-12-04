'use client'

import * as React from 'react'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { Landmark, RefreshCw, Save, Search } from 'lucide-react'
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
  useNfseParamMunicipal,
  useNfseParamMunicipalConsultar,
  useNfseParamMunicipalSaveSnapshot,
} from '@/lib/nfse-queries'
import { useNfseTaxSettings } from '@/lib/nfse-queries'
import { errorMessage } from '@/lib/api'

function NfseParamMunicipalContent() {
  const sp = useSearchParams()
  const clientId = sp.get('clientId') ?? ''
  const q = useNfseParamMunicipal(clientId || null)
  const taxQ = useNfseTaxSettings(clientId || null)
  const save = useNfseParamMunicipalSaveSnapshot()
  const consultar = useNfseParamMunicipalConsultar()
  const data = q.data as any
  const items: any[] = data?.items ?? []
  const tax = taxQ.data as any

  const [form, setForm] = React.useState({
    cMun: '',
    uf: '',
    municipio: '',
    source: 'manual',
    status: 'pendente',
    validFrom: '',
    validTo: '',
    notes: '',
    regrasJson: '{\n  "aliquotaIss": "",\n  "retencoes": {},\n  "observacoes": ""\n}',
  })
  const [confirmOpen, setConfirmOpen] = React.useState(false)

  React.useEffect(() => {
    if (tax?.prestadorCMun && !form.cMun) {
      setForm((f) => ({
        ...f,
        cMun: String(tax.prestadorCMun ?? ''),
        uf: String(tax.prestadorUf ?? ''),
        municipio: String(tax.prestadorMunicipio ?? ''),
      }))
    }
  }, [tax, form.cMun])

  const onConsultar = async () => {
    if (!clientId || !/^\d{7}$/.test(form.cMun)) {
      toast.error('Informe cMun com 7 dígitos.')
      return
    }
    try {
      const res: any = await consultar.mutateAsync({ clientId, cMun: form.cMun })
      if (res?.ok) toast.success('Consulta realizada')
      else toast.warning(res?.message || 'Consulta automática pendente por contrato oficial.')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const onSaveConfirm = async ({
    reason,
    confirmation,
  }: {
    reason: string
    confirmation: 'CIENTE'
  }) => {
    if (!clientId) return
    if (!/^\d{7}$/.test(form.cMun)) {
      toast.error('cMun deve ter 7 dígitos.')
      return
    }
    let payloadJson: Record<string, unknown> | undefined
    try {
      payloadJson = JSON.parse(form.regrasJson || '{}')
    } catch {
      toast.error('JSON de regras inválido.')
      return
    }
    try {
      await save.mutateAsync({
        clientId,
        cMun: form.cMun,
        uf: form.uf || undefined,
        municipio: form.municipio || undefined,
        source: form.source,
        status: form.status,
        payloadJson,
        validFrom: form.validFrom || undefined,
        validTo: form.validTo || undefined,
        notes: form.notes || undefined,
        reason,
        confirmation,
      })
      toast.success('Snapshot municipal salvo')
      setConfirmOpen(false)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const latest = items[0]

  return (
    <EmitterPageFrame
      clientId={clientId}
      active="param-municipal"
      isLoading={q.isLoading}
      skeleton={<ScreenSkeleton variant="detail" />}
    >
      <div className="mx-auto max-w-[1400px] space-y-6 px-6 py-6">
        <PageHeader
          eyebrow="Módulo NFS-e · Parametrização Municipal"
          title="Parametrização Municipal"
          description="Snapshot local/cache de parâmetros municipais. Contrato oficial da API está pendente: dados não são fonte automática de cálculo/emissão."
          icon={<Landmark className="h-5 w-5" />}
          actions={
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={() => void q.refetch()}>
                <RefreshCw className="mr-2 h-4 w-4" />
                Atualizar
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void onConsultar()}
                disabled={consultar.isPending}
              >
                <Search className="mr-2 h-4 w-4" />
                {consultar.isPending ? 'Consultando...' : 'Consultar API'}
              </Button>
              <Button size="sm" onClick={() => setConfirmOpen(true)}>
                <Save className="mr-2 h-4 w-4" />
                Salvar snapshot
              </Button>
            </div>
          }
        />

        <Alert variant="warning" title="Contrato oficial pendente — não usar como fonte automática">
          A API oficial de Parametrização Municipal (ADN) não está congelada/integrada neste MVP.
          Snapshots salvos aqui são referência operacional local e{' '}
          <strong>não devem ser aplicados automaticamente</strong> no cálculo/emissão até validação
          do contrato oficial.
        </Alert>

        <div className="grid gap-3 md:grid-cols-4">
          <StatCard
            label="Município"
            value={latest?.municipio || form.municipio || '—'}
            tone="brand"
            hint={latest?.c_mun || form.cMun || 'cMun não definido'}
          />
          <StatCard label="Fonte" value={String(latest?.source ?? '—')} tone="teal" />
          <StatCard label="Status contrato" value="PENDENTE" tone="warning" />
          <StatCard label="Snapshots" value={String(items.length)} tone="teal" />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4 space-y-3">
            <SectionTitle
              title="Identificação e vigência"
              hint="Preencha os dados do município para snapshot local."
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="cMun (IBGE 7 dígitos)">
                <Input
                  id="pm-cmun"
                  value={form.cMun}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, cMun: e.target.value.replace(/\D/g, '').slice(0, 7) }))
                  }
                />
              </Field>
              <Field label="UF">
                <Input
                  id="pm-uf"
                  value={form.uf}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, uf: e.target.value.toUpperCase().slice(0, 2) }))
                  }
                />
              </Field>
              <Field label="Município">
                <Input
                  id="pm-mun"
                  value={form.municipio}
                  onChange={(e) => setForm((f) => ({ ...f, municipio: e.target.value }))}
                />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Fonte">
                <Select
                  id="pm-source"
                  value={form.source}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setForm((f) => ({ ...f, source: e.target.value }))
                  }
                >
                  <option value="manual">Manual</option>
                  <option value="importado">Importado</option>
                  <option value="consulta_oficial">Consulta oficial</option>
                </Select>
              </Field>
              <Field label="Vigência início">
                <Input
                  id="pm-vf"
                  type="date"
                  value={form.validFrom}
                  onChange={(e) => setForm((f) => ({ ...f, validFrom: e.target.value }))}
                />
              </Field>
              <Field label="Vigência fim">
                <Input
                  id="pm-vt"
                  type="date"
                  value={form.validTo}
                  onChange={(e) => setForm((f) => ({ ...f, validTo: e.target.value }))}
                />
              </Field>
            </div>
            <Field label="Observações">
              <Textarea
                id="pm-notes"
                rows={3}
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </Field>
          </section>

          <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4 space-y-3">
            <SectionTitle
              title="Regras relevantes (snapshot JSON)"
              hint="Estruture alíquotas, retenções e exigências municipais. Sem aplicação automática."
            />
            <Field label="Regras (JSON)">
              <Textarea
                id="pm-json"
                rows={14}
                value={form.regrasJson}
                onChange={(e) => setForm((f) => ({ ...f, regrasJson: e.target.value }))}
                className="font-mono text-xs"
              />
            </Field>
          </section>
        </div>

        <section className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)]">
          <div className="border-b border-[var(--pv-border)] px-4 py-3">
            <SectionTitle title="Histórico de snapshots" />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[var(--pv-surface-2)] text-left text-xs uppercase tracking-wide text-[var(--pv-text-muted)]">
                <tr>
                  <th className="px-4 py-3">Município</th>
                  <th className="px-4 py-3">Fonte</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Atualizado</th>
                  <th className="px-4 py-3">Notas</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.id} className="border-t border-[var(--pv-border)]">
                    <td className="px-4 py-3">
                      {it.municipio || '—'}{' '}
                      <span className="text-xs text-[var(--pv-text-muted)]">({it.c_mun})</span>
                    </td>
                    <td className="px-4 py-3">{it.source}</td>
                    <td className="px-4 py-3">
                      <Badge variant={String(it.status) === 'ativo' ? 'success' : 'warning'}>
                        {String(it.status)}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                      {it.updated_at ? new Date(it.updated_at).toLocaleString('pt-BR') : '—'}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                      {it.notes || '—'}
                    </td>
                  </tr>
                ))}
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-[var(--pv-text-muted)]">
                      Nenhum snapshot municipal salvo.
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
          title="Salvar snapshot municipal"
          description="O snapshot será salvo localmente como referência operacional. Não será aplicado automaticamente à emissão/cálculo enquanto o contrato oficial estiver pendente."
          confirmLabel="Salvar snapshot"
          danger={false}
          busy={save.isPending}
          onConfirm={onSaveConfirm}
        />
      </div>
    </EmitterPageFrame>
  )
}

export default function NfseParamMunicipalPage() {
  return (
    <Suspense fallback={null}>
      <NfseParamMunicipalContent />
    </Suspense>
  )
}
