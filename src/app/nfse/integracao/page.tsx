'use client'

import * as React from 'react'
import { Suspense } from 'react'
import { useSearchParams } from 'next/navigation'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { EmitterPageFrame } from '@/components/nfse/emitter-page-frame'
import { PageHeader } from '@/components/page-header'
import { ScreenSkeleton, SectionTitle, StatCard } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { StrongConfirmDialog } from '@/components/nfse/strong-confirm-dialog'
import { useSettings } from '@/lib/queries'
import { aurumBitPortal, errorMessage } from '@/lib/api'
import { useNfseStatus } from '@/lib/nfse-queries'

const PROFILE_KEY = 'nfse:operationalProfile'
const PROFILES = [
  { value: 'operador', label: 'Operador' },
  { value: 'fiscal', label: 'Fiscal' },
  { value: 'ti', label: 'TI' },
  { value: 'admin', label: 'Admin' },
]

function NfseIntegracaoContent() {
  const sp = useSearchParams()
  const clientId = sp.get('clientId') ?? ''
  const settingsQ = useSettings()
  const statusQ = useNfseStatus()
  const [profile, setProfile] = React.useState<string>('operador')
  const [auditRows, setAuditRows] = React.useState<any[]>([])
  const [auditLoading, setAuditLoading] = React.useState(false)
  const [confirm, setConfirm] = React.useState<{ key: string; label: string; value: any } | null>(
    null,
  )
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    try {
      setProfile(localStorage.getItem(PROFILE_KEY) || 'operador')
    } catch {
      setProfile('operador')
    }
  }, [])

  const loadAudit = React.useCallback(async () => {
    setAuditLoading(true)
    try {
      const page: any = await aurumBitPortal().audit.list({ limit: 50 } as any)
      const rows: any[] = Array.isArray(page?.events)
        ? page.events
        : Array.isArray(page)
          ? page
          : []
      const nfseRows = rows.filter(
        (r) => String(r?.type ?? '').startsWith('nfse') || String(r?.entity ?? '').includes('nfse'),
      )
      setAuditRows(nfseRows.slice(0, 15))
    } catch {
      setAuditRows([])
    } finally {
      setAuditLoading(false)
    }
  }, [])

  React.useEffect(() => {
    void loadAudit()
  }, [loadAudit])

  const settings = settingsQ.data as any
  const status = statusQ.data as any

  const requestChange = (key: string, label: string, value: any) =>
    setConfirm({ key, label, value })

  const applyChange = async (_data: { reason: string; confirmation: 'CIENTE' }) => {
    if (!confirm) return
    setBusy(true)
    try {
      if (confirm.key === 'nfseOperationalProfile') {
        localStorage.setItem(PROFILE_KEY, String(confirm.value))
        setProfile(String(confirm.value))
        toast.success('Perfil operacional local atualizado')
      } else {
        await aurumBitPortal().settings.set({ [confirm.key]: confirm.value } as any)
        await settingsQ.refetch()
        await statusQ.refetch()
        toast.success(`${confirm.label} atualizado`)
      }
      await loadAudit()
      setConfirm(null)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const flagCard = (key: string, label: string, description: string, value: boolean) => (
    <div className="flex items-center justify-between gap-4 rounded-[var(--pv-radius-sm)] border border-[var(--pv-border)] bg-[var(--pv-surface-2)] p-3">
      <div>
        <div className="font-medium">{label}</div>
        <div className="text-xs text-[var(--pv-text-muted)]">{description}</div>
      </div>
      <div className="flex items-center gap-3">
        <Badge variant={value ? 'success' : 'secondary'}>{value ? 'ON' : 'OFF'}</Badge>
        <Switch
          checked={value}
          onCheckedChange={(v) => requestChange(key, label, Boolean(v))}
          aria-label={label}
        />
      </div>
    </div>
  )

  return (
    <EmitterPageFrame
      clientId={clientId}
      active="integracao"
      isLoading={settingsQ.isLoading}
      skeleton={<ScreenSkeleton variant="detail" />}
    >
      <div className="mx-auto max-w-[1400px] space-y-6 px-6 py-6">
        <PageHeader
          eyebrow="Módulo NFS-e · Integração Admin"
          title="Integração e governança"
          description="Flags sensíveis, perfil operacional local e trilha de auditoria. Alterações sensíveis exigem confirmação forte e ficam auditadas."
          icon={<ShieldCheck className="h-5 w-5" />}
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void settingsQ.refetch()
                void statusQ.refetch()
                void loadAudit()
              }}
            >
              <RefreshCw className="mr-2 h-4 w-4" /> Atualizar
            </Button>
          }
        />

        <Alert variant="warning" title="RBAC MVP local">
          Perfis operacionais são locais neste MVP (sem login multiusuário). Use Admin/TI para
          mudanças sensíveis. Produção permanece fail-closed por flags e transporte real.
        </Alert>

        <div className="grid gap-3 md:grid-cols-4">
          <StatCard
            label="Ambiente"
            value={String(status?.ambienteDefault ?? '—').toUpperCase()}
            tone={status?.ambienteDefault === 'producao' ? 'warning' : 'brand'}
          />
          <StatCard
            label="Transporte real"
            value={settings?.nfseRealTransportEnabled ? 'ON' : 'OFF'}
            tone={settings?.nfseRealTransportEnabled ? 'success' : 'warning'}
          />
          <StatCard
            label="Produção"
            value={settings?.nfseProductionEnabled ? 'ON' : 'OFF'}
            tone={settings?.nfseProductionEnabled ? 'warning' : 'teal'}
          />
          <StatCard label="Perfil local" value={profile.toUpperCase()} tone="brand" />
        </div>

        <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4 space-y-3">
          <SectionTitle
            title="Flags sensíveis"
            hint="Toda alteração exige motivo + CIENTE. Produção sem transporte real permanece bloqueada pelo backend."
          />
          {flagCard(
            'nfseModuleEnabled',
            'Módulo NFS-e habilitado',
            'Controla acesso ao módulo NFSe no portal.',
            Boolean(settings?.nfseModuleEnabled),
          )}
          {flagCard(
            'nfseRealTransportEnabled',
            'Transporte real mTLS',
            'Habilita chamadas reais SEFIN/ADN quando certificado/transporte estiverem configurados.',
            Boolean(settings?.nfseRealTransportEnabled),
          )}
          {flagCard(
            'nfseProductionEnabled',
            'Produção habilitada (kill-switch)',
            'Permite ambiente de produção. Mantenha OFF até gate PR aprovado.',
            Boolean(settings?.nfseProductionEnabled),
          )}
        </section>

        <section className="rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4 space-y-3">
          <SectionTitle
            title="Perfil operacional local"
            hint="MVP local: seleciona o perfil operacional para governança e confirmações fortes na UI."
          />
          <div className="max-w-sm">
            <Field label="Perfil ativo">
              <Select
                id="nfse-profile"
                value={profile}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                  requestChange(
                    'nfseOperationalProfile',
                    'Perfil operacional local',
                    e.target.value,
                  )
                }
              >
                {PROFILES.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </section>

        <section className="overflow-hidden rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)]">
          <div className="flex items-center justify-between border-b border-[var(--pv-border)] px-4 py-3">
            <SectionTitle
              title="Auditoria recente NFSe"
              hint="Eventos NFSe recentes registrados localmente."
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadAudit()}
              disabled={auditLoading}
            >
              {auditLoading ? 'Carregando...' : 'Recarregar'}
            </Button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-[var(--pv-surface-2)] text-left text-xs uppercase tracking-wide text-[var(--pv-text-muted)]">
                <tr>
                  <th className="px-4 py-3">Quando</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Entidade</th>
                  <th className="px-4 py-3">Detalhe</th>
                </tr>
              </thead>
              <tbody>
                {auditRows.map((r, i) => (
                  <tr key={r.id ?? i} className="border-t border-[var(--pv-border)]">
                    <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                      {r.createdAt ? new Date(r.createdAt).toLocaleString('pt-BR') : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant="secondary">{String(r.type ?? '—')}</Badge>
                    </td>
                    <td className="px-4 py-3">
                      {String(r.entity ?? '—')}
                      {r.entityId ? ` · ${String(r.entityId).slice(0, 8)}` : ''}
                    </td>
                    <td className="px-4 py-3 text-xs text-[var(--pv-text-muted)]">
                      {r.metadata ? JSON.stringify(r.metadata).slice(0, 120) : '—'}
                    </td>
                  </tr>
                ))}
                {auditRows.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-[var(--pv-text-muted)]">
                      Nenhum evento NFSe recente.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>

        <StrongConfirmDialog
          open={Boolean(confirm)}
          onOpenChange={(o) => {
            if (!o) setConfirm(null)
          }}
          title={confirm ? `Confirmar alteração: ${confirm.label}` : 'Confirmar alteração'}
          description={
            confirm ? (
              <>
                Você está alterando <strong>{confirm.label}</strong> para{' '}
                <strong>{String(confirm.value)}</strong>. Esta ação é sensível e será auditada.
              </>
            ) : null
          }
          confirmLabel="Aplicar alteração"
          busy={busy}
          onConfirm={applyChange}
        />
      </div>
    </EmitterPageFrame>
  )
}

export default function NfseIntegracaoPage() {
  return (
    <Suspense fallback={null}>
      <NfseIntegracaoContent />
    </Suspense>
  )
}
