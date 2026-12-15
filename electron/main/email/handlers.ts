import type { ZodType } from 'zod'
import {
  IPC,
  emailAccountIdSchema,
  emailAccountInputSchema,
  emailAccountTestDraftSchema,
  emailGoogleOAuthSetConfigSchema,
  emailGoogleOAuthStartSchema,
  emailMicrosoftOAuthSetConfigSchema,
  emailMicrosoftOAuthStartSchema,
  emailOAuthCancelSchema,
  emailAccountUpdateSchema,
  emailBroadcastIdSchema,
  emailBroadcastInputSchema,
  emailBroadcastPreviewSchema,
  emailMessageGetSchema,
  emailMessageListSchema,
  emailOutboxActionSchema,
  emailOutboxListSchema,
  emailScheduleIdSchema,
  emailScheduleInputSchema,
  emailScheduleToggleSchema,
  emailScheduleUpdateSchema,
  emailSendSchema,
} from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import { AppError } from '../errors'
import type { EmailContainer } from './container'
import { EMAIL_PROVIDER_PRESETS } from './providers'

export type EmailHandle = <TInput, TResult>(
  channel: string,
  schema: ZodType<TInput> | null,
  fn: (input: TInput) => TResult | Promise<TResult>,
) => void

export interface RegisterEmailHandlersInput {
  handle: EmailHandle
  container: EmailContainer
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
}

/** Handlers do módulo de e-mail. Guard de flag + cofre dentro de cada canal. */
export function registerEmailHandlers(input: RegisterEmailHandlersInput): void {
  const { handle, container } = input

  const guard = (): void => {
    if (!input.getSettings().emailModuleEnabled) {
      throw new AppError('UNAVAILABLE', 'O módulo de e-mail está desligado.')
    }
    if (!input.isVaultUnlocked()) {
      throw new AppError('VAULT_UNAVAILABLE', 'Desbloqueie o cofre para usar o e-mail.')
    }
  }

  handle(IPC.email.presets, null, () => {
    guard()
    return EMAIL_PROVIDER_PRESETS
  })

  handle(IPC.email.accounts.list, null, () => {
    guard()
    return container.listAccounts()
  })

  handle(IPC.email.accounts.create, emailAccountInputSchema, (accountInput) => {
    guard()
    const account = container.createAccount(accountInput)
    input.audit('email.account_created', 'email_account', account.id, {
      provider: account.provider,
      hasPassword: Boolean(accountInput.password),
    })
    return account
  })

  handle(IPC.email.accounts.update, emailAccountUpdateSchema, (accountInput) => {
    guard()
    const account = container.updateAccount(accountInput)
    input.audit('email.account_updated', 'email_account', account.id, {
      provider: account.provider,
      hasPassword: Boolean(accountInput.password),
    })
    return account
  })

  handle(IPC.email.accounts.remove, emailAccountIdSchema, ({ id }) => {
    guard()
    container.removeAccount(id)
    input.audit('email.account_removed', 'email_account', id)
  })

  handle(IPC.email.accounts.test, emailAccountIdSchema, async ({ id }) => {
    guard()
    const result = await container.testAccount(id)
    input.audit('email.account_tested', 'email_account', id, {
      ok: result.ok,
      errorCode: result.errorCode ?? null,
      responseCode: result.responseCode ?? null,
      smtpResponse: result.smtpResponse ?? null,
    })
    return result
  })

  handle(IPC.email.accounts.testDraft, emailAccountTestDraftSchema, async (draft) => {
    guard()
    const result = await container.testDraftAccount(draft)
    input.audit('email.account_test_draft', 'email_account', null, {
      ok: result.ok,
      errorCode: result.errorCode ?? null,
      responseCode: result.responseCode ?? null,
      provider: draft.provider ?? null,
      smtpResponse: result.smtpResponse ?? null,
    })
    return result
  })

  handle(IPC.email.oauth.googleStatus, null, () => {
    guard()
    return container.googleOAuthStatus()
  })

  handle(IPC.email.oauth.setGoogleConfig, emailGoogleOAuthSetConfigSchema, (config) => {
    guard()
    const status = container.setGoogleOAuthConfig(config)
    input.audit('email.oauth_google_configured', 'email_account', null, {
      configured: status.configured,
      secretConfigured: status.secretConfigured,
    })
    return status
  })

  handle(
    IPC.email.oauth.startGoogle,
    emailGoogleOAuthStartSchema.optional(),
    async (oauthInput) => {
      guard()
      const account = await container.startGoogleOAuth(oauthInput)
      input.audit('email.oauth_google_connected', 'email_account', account.id, {
        provider: account.provider,
        reconnect: Boolean(oauthInput?.accountId),
      })
      return account
    },
  )

  handle(IPC.email.oauth.microsoftStatus, null, () => {
    guard()
    return container.microsoftOAuthStatus()
  })

  handle(IPC.email.oauth.setMicrosoftConfig, emailMicrosoftOAuthSetConfigSchema, (config) => {
    guard()
    const status = container.setMicrosoftOAuthConfig(config)
    input.audit('email.oauth_microsoft_configured', 'email_account', null, {
      configured: status.configured,
      secretConfigured: status.secretConfigured,
    })
    return status
  })

  handle(
    IPC.email.oauth.startMicrosoft,
    emailMicrosoftOAuthStartSchema.optional(),
    async (oauthInput) => {
      guard()
      const account = await container.startMicrosoftOAuth(oauthInput)
      input.audit('email.oauth_microsoft_connected', 'email_account', account.id, {
        provider: account.provider,
        reconnect: Boolean(oauthInput?.accountId),
      })
      return account
    },
  )

  handle(IPC.email.oauth.cancel, emailOAuthCancelSchema, ({ provider }) => {
    guard()
    container.cancelOAuth(provider)
    input.audit('email.oauth_cancelled', 'email_account', null, { provider })
    return { cancelled: true }
  })

  handle(IPC.email.accounts.setDefault, emailAccountIdSchema, ({ id }) => {
    guard()
    const account = container.setDefault(id)
    input.audit('email.account_default_changed', 'email_account', id)
    return account
  })

  handle(IPC.email.messages.list, emailMessageListSchema, (filter) => {
    guard()
    return container.listMessages(filter)
  })

  handle(IPC.email.messages.get, emailMessageGetSchema, ({ id }) => {
    guard()
    const detail = container.getMessage(id)
    input.audit('email.message_read', 'email_message', id)
    return detail
  })

  handle(IPC.email.messages.send, emailSendSchema, (sendInput) => {
    guard()
    const item = container.sendMessage(sendInput)
    input.audit('email.sent', 'email_outbox', item.id, {
      to: item.to.length,
      subject: item.subject ? 'present' : 'absent',
    })
    return item
  })

  handle(IPC.email.outbox.list, emailOutboxListSchema, (filter) => {
    guard()
    return container.listOutbox(filter)
  })

  handle(IPC.email.outbox.retry, emailOutboxActionSchema, ({ id }) => {
    guard()
    const item = container.retryOutbox(id)
    input.audit('email.outbox_retried', 'email_outbox', id)
    return item
  })

  handle(IPC.email.outbox.cancel, emailOutboxActionSchema, ({ id }) => {
    guard()
    const item = container.cancelOutbox(id)
    input.audit('email.outbox_cancelled', 'email_outbox', id)
    return item
  })

  handle(IPC.email.broadcasts.previewAudience, emailBroadcastPreviewSchema, (preview) => {
    guard()
    return container.previewBroadcastAudience(preview.channel)
  })

  handle(IPC.email.broadcasts.create, emailBroadcastInputSchema, (broadcastInput) => {
    guard()
    const broadcast = container.createBroadcast(broadcastInput)
    input.audit('email.broadcast_changed', 'broadcast', broadcast.id, { action: 'created' })
    return broadcast
  })

  handle(IPC.email.broadcasts.approve, emailBroadcastIdSchema, ({ id }) => {
    guard()
    const broadcast = container.approveBroadcast(id)
    input.audit('email.broadcast_changed', 'broadcast', id, { action: 'approved' })
    return broadcast
  })

  handle(IPC.email.broadcasts.start, emailBroadcastIdSchema, ({ id }) => {
    guard()
    const broadcast = container.startBroadcast(id)
    input.audit('email.broadcast_changed', 'broadcast', id, { action: 'started' })
    return broadcast
  })

  handle(IPC.email.broadcasts.pause, emailBroadcastIdSchema, ({ id }) => {
    guard()
    const broadcast = container.pauseBroadcast(id)
    input.audit('email.broadcast_changed', 'broadcast', id, { action: 'paused' })
    return broadcast
  })

  handle(IPC.email.broadcasts.cancel, emailBroadcastIdSchema, ({ id }) => {
    guard()
    const broadcast = container.cancelBroadcast(id)
    input.audit('email.broadcast_changed', 'broadcast', id, { action: 'cancelled' })
    return broadcast
  })

  handle(IPC.email.broadcasts.list, null, () => {
    guard()
    return container.listBroadcasts()
  })

  handle(IPC.email.broadcasts.progress, emailBroadcastIdSchema, ({ id }) => {
    guard()
    return container.broadcastProgress(id)
  })

  handle(IPC.email.broadcasts.runBatch, emailBroadcastIdSchema, ({ id }) => {
    guard()
    const progress = container.runBroadcastBatch(id)
    input.audit('email.broadcast_batch', 'broadcast', id, { sent: progress.sent })
    return progress
  })

  handle(IPC.email.schedules.list, null, () => {
    guard()
    return container.listSchedules()
  })

  handle(IPC.email.schedules.create, emailScheduleInputSchema, (scheduleInput) => {
    guard()
    const schedule = container.createSchedule(scheduleInput)
    input.audit('email.schedule_changed', 'schedule', schedule.id, { action: 'created' })
    return schedule
  })

  handle(IPC.email.schedules.update, emailScheduleUpdateSchema, (scheduleInput) => {
    guard()
    const schedule = container.updateSchedule(scheduleInput)
    input.audit('email.schedule_changed', 'schedule', schedule.id, { action: 'updated' })
    return schedule
  })

  handle(IPC.email.schedules.toggle, emailScheduleToggleSchema, (toggleInput) => {
    guard()
    const schedule = container.toggleSchedule(toggleInput)
    input.audit('email.schedule_changed', 'schedule', schedule.id, {
      action: toggleInput.enabled ? 'enabled' : 'disabled',
    })
    return schedule
  })

  handle(IPC.email.schedules.remove, emailScheduleIdSchema, ({ id }) => {
    guard()
    container.removeSchedule(id)
    input.audit('email.schedule_changed', 'schedule', id, { action: 'removed' })
  })

  handle(IPC.email.schedules.runNow, emailScheduleIdSchema, ({ id }) => {
    guard()
    container.runScheduleNow(id)
    input.audit('email.schedule_run', 'schedule', id)
  })

  handle(IPC.email.sync.run, null, async () => {
    guard()
    const result = await container.runSyncNow()
    input.audit('email.sync_run', 'email_account', null, result)
    return result
  })

  handle(IPC.email.sync.status, null, () => {
    guard()
    return container.status()
  })
}
