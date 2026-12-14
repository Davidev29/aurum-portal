'use client'

import * as React from 'react'
import Link from 'next/link'
import { CalendarClock, Inbox, Mail, MailPlus, Megaphone, Send, Settings2 } from 'lucide-react'
import type { EmailAccount, EmailAccountStatus } from '@shared/types'
import { errorMessage } from '@/lib/api'
import {
  useEmailAccounts,
  useEmailMessage,
  useEmailMessages,
  useEmailPresets,
  type EmailMessageListInput,
} from '@/lib/email-queries'
import { useSettings } from '@/lib/queries'
import { cn } from '@/lib/utils'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Select } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AccountDialog } from '@/components/email/account-dialog'
import { ComposeDialog } from '@/components/email/compose-dialog'
import { MessageList } from '@/components/email/message-list'
import { MessageReader } from '@/components/email/message-reader'
import { OutboxPanel } from '@/components/email/outbox-panel'
import { SyncIndicator } from '@/components/email/sync-indicator'

const STATUS_DOT: Record<EmailAccountStatus, string> = {
  connected: 'bg-[var(--pv-success-solid)]',
  auth_error: 'bg-[var(--pv-danger-solid)]',
  offline: 'bg-[var(--pv-warning)]',
  disconnected: 'bg-[var(--pv-faint)]',
  disabled: 'bg-[var(--pv-border-strong)]',
}

function AccountsPanel({
  accounts,
  value,
  onChange,
}: {
  accounts: EmailAccount[]
  value: string
  onChange: (value: string) => void
}) {
  const optionClass = (active: boolean) =>
    cn(
      'flex w-full items-center gap-2 rounded-[var(--pv-radius-control)] px-2.5 py-2 text-left transition-colors',
      active ? 'bg-[var(--pv-accent-soft)]' : 'hover:bg-[var(--pv-panel-2)]',
    )
  return (
    <Card className="hidden min-h-0 flex-col overflow-hidden xl:flex">
      <div className="shrink-0 border-b border-[var(--pv-border)] p-3">
        <h2 className="text-sm font-semibold">Contas</h2>
      </div>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto pv-scroll p-2">
        <button
          type="button"
          onClick={() => onChange('all')}
          aria-pressed={value === 'all'}
          className={optionClass(value === 'all')}
        >
          <Inbox className="h-4 w-4 shrink-0 text-[var(--pv-muted)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium">Todas as mensagens</span>
        </button>
        {accounts.map((account) => (
          <button
            key={account.id}
            type="button"
            onClick={() => onChange(account.id)}
            aria-pressed={value === account.id}
            className={optionClass(value === account.id)}
          >
            <span
              className={cn('h-2 w-2 shrink-0 rounded-full', STATUS_DOT[account.status])}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium">{account.label}</span>
              <span className="block truncate text-[10.5px] text-[var(--pv-faint)]">
                {account.emailAddress}
              </span>
            </span>
            {account.isDefault ? <Badge variant="secondary">Padrão</Badge> : null}
          </button>
        ))}
      </div>
      <div className="shrink-0 border-t border-[var(--pv-border)] p-2">
        <Link
          href="/email/contas"
          className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'w-full')}
        >
          <Settings2 className="h-4 w-4" aria-hidden="true" />
          Gerenciar contas
        </Link>
      </div>
    </Card>
  )
}

export default function EmailPage() {
  const { data: settings, isLoading: settingsLoading } = useSettings()
  const moduleEnabled = settings?.emailModuleEnabled !== false
  const accountsQ = useEmailAccounts({ enabled: moduleEnabled })
  const presetsQ = useEmailPresets({ enabled: moduleEnabled })
  const accounts = accountsQ.data ?? []
  const [setupOpen, setSetupOpen] = React.useState(false)

  const [accountFilter, setAccountFilter] = React.useState('all')
  const [search, setSearch] = React.useState('')
  const deferredSearch = React.useDeferredValue(search)
  const listInput = React.useMemo<EmailMessageListInput>(
    () => ({
      accountId: accountFilter === 'all' ? undefined : accountFilter,
      query: deferredSearch.trim() || undefined,
      limit: 100,
    }),
    [accountFilter, deferredSearch],
  )
  const messagesQ = useEmailMessages(listInput, {
    enabled: moduleEnabled && accounts.length > 0,
  })
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const messageQ = useEmailMessage(selectedId)
  const [composeOpen, setComposeOpen] = React.useState(false)

  React.useEffect(() => {
    setSelectedId(null)
  }, [accountFilter])

  const defaultAccountId = accounts.find((account) => account.isDefault)?.id

  return (
    <AppShell fullHeight>
      <PageHeader
        title="E-mail"
        description="Caixa de entrada, leitura segura e fila de envio do escritório."
        icon={<Mail className="h-5 w-5" />}
        actions={
          <>
            <Link
              href="/email/comunicados"
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
              <Megaphone className="h-4 w-4" aria-hidden="true" />
              Comunicados
            </Link>
            <Link
              href="/email/rotinas"
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
              Rotinas
            </Link>
            <Link
              href="/email/contas"
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
              <Settings2 className="h-4 w-4" aria-hidden="true" />
              Contas
            </Link>
            <Button size="sm" onClick={() => setComposeOpen(true)} disabled={!accounts.length}>
              <MailPlus className="h-4 w-4" aria-hidden="true" />
              Novo e-mail
            </Button>
          </>
        }
      />

      {settingsLoading ? (
        <ScreenSkeleton variant="list" />
      ) : !moduleEnabled ? (
        <Alert
          variant="info"
          title="Módulo de e-mail desativado"
          action={
            <Link
              href="/email/configuracao"
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
              Abrir configuração
            </Link>
          }
        >
          Reative o módulo nas configurações de e-mail para voltar a usar a caixa de entrada.
        </Alert>
      ) : accountsQ.isLoading ? (
        <ScreenSkeleton variant="list" />
      ) : accountsQ.isError ? (
        <Alert
          variant="danger"
          title="Não foi possível carregar as contas de e-mail"
          action={
            <Button size="sm" variant="secondary" onClick={() => void accountsQ.refetch()}>
              Tentar de novo
            </Button>
          }
        >
          {errorMessage(accountsQ.error)}
        </Alert>
      ) : !accounts.length ? (
        <EmptyState
          icon={<Mail className="h-6 w-6" />}
          title="Nenhuma conta de e-mail configurada"
          description="Conecte uma conta para receber mensagens e enviar documentos aos clientes."
          action={<Button onClick={() => setSetupOpen(true)}>Configurar conta</Button>}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <SyncIndicator enabled={moduleEnabled} />
            <Link
              href="/email/configuracao"
              className="text-xs font-medium text-[var(--pv-accent)] hover:underline"
            >
              Configurações de e-mail
            </Link>
          </div>

          <Tabs defaultValue="inbox" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="self-start">
              <TabsTrigger value="inbox">
                <Inbox className="h-4 w-4" aria-hidden="true" />
                Caixa de entrada
              </TabsTrigger>
              <TabsTrigger value="fila">
                <Send className="h-4 w-4" aria-hidden="true" />
                Fila
              </TabsTrigger>
            </TabsList>

            <TabsContent value="inbox" className="flex min-h-0 flex-1 flex-col">
              <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto pv-scroll lg:grid-cols-[340px_minmax(0,1fr)] lg:overflow-hidden xl:grid-cols-[220px_340px_minmax(0,1fr)]">
                <AccountsPanel
                  accounts={accounts}
                  value={accountFilter}
                  onChange={setAccountFilter}
                />
                <MessageList
                  messages={messagesQ.data}
                  isLoading={messagesQ.isLoading}
                  isError={messagesQ.isError}
                  error={messagesQ.error}
                  isFetching={messagesQ.isFetching}
                  onRetry={() => void messagesQ.refetch()}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  search={search}
                  onSearchChange={setSearch}
                  accountFilter={
                    <Select
                      value={accountFilter}
                      onChange={(event) => setAccountFilter(event.target.value)}
                      aria-label="Filtrar por conta"
                      className="xl:hidden"
                    >
                      <option value="all">Todas as contas</option>
                      {accounts.map((account) => (
                        <option key={account.id} value={account.id}>
                          {account.label} · {account.emailAddress}
                        </option>
                      ))}
                    </Select>
                  }
                />
                <MessageReader
                  selectedId={selectedId}
                  message={messageQ.data}
                  isLoading={messageQ.isLoading}
                  isError={messageQ.isError}
                  error={messageQ.error}
                  onRetry={() => void messageQ.refetch()}
                />
              </div>
            </TabsContent>

            <TabsContent value="fila" className="min-h-0 flex-1 overflow-y-auto pv-scroll">
              <OutboxPanel />
            </TabsContent>
          </Tabs>
        </div>
      )}

      <AccountDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        account={null}
        presets={presetsQ.data ?? []}
        hasDefaultAccount={false}
      />

      <ComposeDialog
        open={composeOpen}
        onOpenChange={setComposeOpen}
        accounts={accounts}
        defaultAccountId={defaultAccountId}
      />
    </AppShell>
  )
}
