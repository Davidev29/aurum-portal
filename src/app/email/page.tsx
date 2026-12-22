'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  CalendarClock,
  Inbox,
  ListRestart,
  Mail,
  MailPlus,
  Megaphone,
  Send,
  Settings2,
  Users,
} from 'lucide-react'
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
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { Select } from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AccountDialog } from '@/components/email/account-dialog'
import { ComposeDialog } from '@/components/email/compose-dialog'
import { MessageList } from '@/components/email/message-list'
import { MessageReader } from '@/components/email/message-reader'
import { OutboxPanel } from '@/components/email/outbox-panel'
import { ScheduledPanel } from '@/components/email/scheduled-panel'
import { SyncIndicator } from '@/components/email/sync-indicator'

const STATUS_DOT: Record<EmailAccountStatus, string> = {
  connected: 'bg-[var(--pv-success-solid)]',
  auth_error: 'bg-[var(--pv-danger-solid)]',
  offline: 'bg-[var(--pv-warning)]',
  disconnected: 'bg-[var(--pv-faint)]',
  disabled: 'bg-[var(--pv-border-strong)]',
}

/** Pior estado entre as contas: um único ponto resume a saúde do módulo. */
function overallStatusOf(accounts: EmailAccount[]): EmailAccountStatus | null {
  if (!accounts.length) return null
  const order: EmailAccountStatus[] = [
    'connected',
    'disabled',
    'disconnected',
    'offline',
    'auth_error',
  ]
  return accounts.reduce<EmailAccountStatus>(
    (worst, account) =>
      order.indexOf(account.status) > order.indexOf(worst) ? account.status : worst,
    'connected',
  )
}

type EmailView = 'inbox' | 'sent' | 'scheduled' | 'outbox'

export default function EmailPage() {
  const { data: settings, isLoading: settingsLoading } = useSettings()
  const moduleEnabled = settings?.emailModuleEnabled !== false
  const accountsQ = useEmailAccounts({ enabled: moduleEnabled })
  const presetsQ = useEmailPresets({ enabled: moduleEnabled })
  const accounts = accountsQ.data ?? []
  const [setupOpen, setSetupOpen] = React.useState(false)

  const [view, setView] = React.useState<EmailView>('inbox')
  const [accountFilter, setAccountFilter] = React.useState('all')
  const [search, setSearch] = React.useState('')
  const deferredSearch = React.useDeferredValue(search)
  const listInput = React.useMemo<EmailMessageListInput>(
    () => ({
      accountId: accountFilter === 'all' ? undefined : accountFilter,
      query: deferredSearch.trim() || undefined,
      folder: view === 'sent' ? 'Sent' : undefined,
      limit: 100,
    }),
    [accountFilter, deferredSearch, view],
  )
  const messagesQ = useEmailMessages(listInput, {
    enabled: moduleEnabled && accounts.length > 0 && (view === 'inbox' || view === 'sent'),
  })
  const [selectedId, setSelectedId] = React.useState<string | null>(null)
  const messageQ = useEmailMessage(selectedId)
  const [composeOpen, setComposeOpen] = React.useState(false)

  const overallStatus = overallStatusOf(accounts)
  const defaultAccountId = accounts.find((account) => account.isDefault)?.id
  const allSendOnly = accounts.length > 0 && accounts.every((account) => !account.receiveEnabled)

  const accountFilterSelect = (
    <Select
      value={accountFilter}
      onChange={(event) => {
        setAccountFilter(event.target.value)
        setSelectedId(null)
      }}
      aria-label="Filtrar por conta"
      className="w-full"
    >
      <option value="all">Todas as contas</option>
      {accounts.map((account) => (
        <option key={account.id} value={account.id}>
          {account.label} · {account.emailAddress}
        </option>
      ))}
    </Select>
  )

  const mailWorkspace = (title: string, searchPlaceholder: string) => (
    <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-y-auto pv-scroll lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)] lg:overflow-hidden">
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
        accountFilter={accountFilterSelect}
        title={title}
        searchPlaceholder={searchPlaceholder}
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
  )

  return (
    <AppShell fullHeight>
      <PageHeader
        title="E-mail"
        description="Caixa de entrada, envios e agendamentos do escritório."
        icon={<Mail className="h-5 w-5" />}
        actions={
          <>
            <Link
              href="/email/contas"
              className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              title="Gerenciar contas de e-mail"
            >
              {overallStatus ? (
                <span
                  className={cn('h-2 w-2 rounded-full', STATUS_DOT[overallStatus])}
                  aria-hidden="true"
                />
              ) : (
                <Users className="h-4 w-4" aria-hidden="true" />
              )}
              Contas
              {accounts.length ? (
                <Badge variant="secondary" className="tabular-nums">
                  {accounts.length}
                </Badge>
              ) : null}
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
          Reative o módulo nas configurações de e-mail.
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
          description="Conecte uma conta para receber e enviar documentos."
          action={<Button onClick={() => setSetupOpen(true)}>Configurar conta</Button>}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <Tabs
            value={view}
            onValueChange={(value) => {
              setView(value as EmailView)
              setSelectedId(null)
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-2">
              <TabsList aria-label="Áreas do e-mail">
                <TabsTrigger value="inbox">
                  <Inbox className="h-4 w-4" aria-hidden="true" />
                  Entrada
                </TabsTrigger>
                <TabsTrigger value="sent">
                  <Send className="h-4 w-4" aria-hidden="true" />
                  Enviados
                </TabsTrigger>
                <TabsTrigger value="scheduled">
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  Agendados
                </TabsTrigger>
                <TabsTrigger value="outbox">
                  <ListRestart className="h-4 w-4" aria-hidden="true" />
                  Fila
                </TabsTrigger>
              </TabsList>

              <div className="flex items-center gap-0.5">
                <Link
                  href="/email/rotinas"
                  className={cn(
                    buttonVariants({ variant: 'ghost', size: 'sm' }),
                    'h-8 gap-1.5 px-2.5 text-[13px]',
                  )}
                >
                  <CalendarClock className="h-4 w-4" aria-hidden="true" />
                  Rotinas
                </Link>
                <Link
                  href="/email/comunicados"
                  className={cn(
                    buttonVariants({ variant: 'ghost', size: 'sm' }),
                    'h-8 gap-1.5 px-2.5 text-[13px]',
                  )}
                >
                  <Megaphone className="h-4 w-4" aria-hidden="true" />
                  Comunicados
                </Link>
              </div>

              <div className="ml-auto flex min-w-0 items-center gap-2">
                <SyncIndicator enabled={moduleEnabled} />
                <Link
                  href="/email/configuracao"
                  aria-label="Configurações de e-mail"
                  title="Configurações de e-mail"
                  className={cn(buttonVariants({ variant: 'ghost', size: 'icon-sm' }), 'shrink-0')}
                >
                  <Settings2 className="h-4 w-4" />
                </Link>
              </div>
            </div>

            <TabsContent value="inbox" className="mt-0 flex min-h-0 flex-1 flex-col">
              {allSendOnly ? (
                <Alert variant="info" title="Contas em modo somente envio">
                  O envio continua funcionando. Para receber mensagens, habilite o IMAP no provedor
                  e ligue “Receber e sincronizar esta caixa” na conta.
                </Alert>
              ) : null}
              {mailWorkspace('Entrada', 'Buscar por assunto ou remetente')}
            </TabsContent>

            <TabsContent value="sent" className="mt-0 flex min-h-0 flex-1 flex-col">
              {mailWorkspace('Enviados', 'Buscar por assunto ou destinatário')}
            </TabsContent>

            <TabsContent
              value="scheduled"
              className="mt-0 min-h-0 flex-1 overflow-y-auto pv-scroll"
            >
              <ScheduledPanel />
            </TabsContent>

            <TabsContent value="outbox" className="mt-0 min-h-0 flex-1 overflow-y-auto pv-scroll">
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
