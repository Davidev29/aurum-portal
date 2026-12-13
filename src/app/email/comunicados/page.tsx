'use client'

import * as React from 'react'
import Link from 'next/link'
import { Megaphone, Plus } from 'lucide-react'
import { errorMessage } from '@/lib/api'
import { useEmailBroadcasts } from '@/lib/email-campaign-queries'
import { useSettings } from '@/lib/queries'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Alert } from '@/components/ui/alert'
import { Button, buttonVariants } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { BroadcastComposer } from '@/components/email/broadcast-composer'
import { BroadcastList } from '@/components/email/broadcast-list'
import { BroadcastProgressPanel } from '@/components/email/broadcast-progress'

export default function EmailBroadcastsPage() {
  const { data: settings, isLoading: settingsLoading } = useSettings()
  const moduleEnabled = settings?.emailModuleEnabled !== false
  const broadcastsQ = useEmailBroadcasts({ enabled: moduleEnabled })
  const broadcasts = broadcastsQ.data ?? []

  const [composerOpen, setComposerOpen] = React.useState(false)
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const selected = broadcasts.find((broadcast) => broadcast.id === selectedId) ?? null

  return (
    <AppShell>
      <PageHeader
        title="Comunicados"
        description="Dispare avisos em massa por e-mail e acompanhe o envio em lotes."
        icon={<Megaphone className="h-5 w-5" />}
        actions={
          <>
            <Link href="/email" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              Voltar à caixa
            </Link>
            <Button size="sm" onClick={() => setComposerOpen(true)} disabled={!moduleEnabled}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo comunicado
            </Button>
          </>
        }
      />

      {settingsLoading ? (
        <ScreenSkeleton variant="list" />
      ) : !moduleEnabled ? (
        <Alert variant="info" title="Módulo de e-mail desativado">
          Reative o módulo em Configurações de e-mail para criar comunicados.
        </Alert>
      ) : broadcastsQ.isLoading ? (
        <ScreenSkeleton variant="table" />
      ) : broadcastsQ.isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar os comunicados"
          action={
            <Button size="sm" variant="secondary" onClick={() => void broadcastsQ.refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(broadcastsQ.error)}
        </Alert>
      ) : !broadcasts.length ? (
        <EmptyState
          icon={<Megaphone className="h-6 w-6" />}
          title="Nenhum comunicado criado"
          description="Crie o primeiro comunicado, pré-visualize o público e acompanhe o envio em lotes."
          action={
            <Button onClick={() => setComposerOpen(true)}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo comunicado
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
          <div className="min-w-0 space-y-3">
            <Alert variant="warning" title="WhatsApp em massa">
              O envio por WhatsApp depende de template aprovado e pode ter custo.
            </Alert>
            <BroadcastList
              broadcasts={broadcasts}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </div>
          <BroadcastProgressPanel broadcast={selected} />
        </div>
      )}

      <BroadcastComposer
        open={composerOpen}
        onOpenChange={setComposerOpen}
        onCreated={(broadcast) => setSelectedId(broadcast.id)}
      />
    </AppShell>
  )
}
