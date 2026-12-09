'use client'

import * as React from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { SectionTitle } from '@/components/ui/primitives'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { StrongConfirmDialog } from '@/components/nfse/strong-confirm-dialog'
import { useSettings } from '@/lib/queries'
import { aurumBitPortal, errorMessage } from '@/lib/api'

/**
 * Integração do módulo NFS-e: flags sensíveis de módulo, transporte real e
 * produção. Toda alteração exige motivo + CIENTE e fica auditada; o backend
 * permanece fail-closed enquanto transporte/certificado não estiverem prontos.
 */
export default function NfseIntegracaoPage() {
  const settingsQ = useSettings()
  const [confirm, setConfirm] = React.useState<{
    key: string
    label: string
    value: boolean
  } | null>(null)
  const [busy, setBusy] = React.useState(false)

  const settings = settingsQ.data as Record<string, unknown> | undefined

  const requestChange = (key: string, label: string, value: boolean) =>
    setConfirm({ key, label, value })

  const applyChange = async (_data: { reason: string; confirmation: 'CIENTE' }) => {
    if (!confirm) return
    setBusy(true)
    try {
      await aurumBitPortal().settings.set({ [confirm.key]: confirm.value } as any)
      await settingsQ.refetch()
      toast.success(`${confirm.label} atualizado`)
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
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e · Integração"
        title="Integração e flags"
        description="Flags sensíveis do módulo NFS-e. Alterações exigem confirmação forte e ficam auditadas."
        icon={<ShieldCheck className="h-5 w-5" />}
        actions={
          <Button variant="secondary" size="sm" onClick={() => void settingsQ.refetch()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Atualizar
          </Button>
        }
      />

      <Alert variant="warning" title="Produção permanece fail-closed">
        As flags abaixo controlam o módulo NFS-e e o transporte real. Mesmo com produção habilitada,
        o backend só opera em produção quando certificado e transporte estiverem configurados.
      </Alert>

      <section className="mt-6 space-y-3 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-surface)] p-4">
        <SectionTitle
          title="Flags sensíveis"
          hint="Toda alteração exige motivo + CIENTE. Produção sem transporte real permanece bloqueada pelo backend."
        />
        {flagCard(
          'nfseModuleEnabled',
          'Módulo NFS-e habilitado',
          'Controla acesso ao módulo NFS-e no portal.',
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
              <strong>{confirm.value ? 'ON' : 'OFF'}</strong>. Esta ação é sensível e será auditada.
            </>
          ) : null
        }
        confirmLabel="Aplicar alteração"
        busy={busy}
        onConfirm={applyChange}
      />
    </AppShell>
  )
}
