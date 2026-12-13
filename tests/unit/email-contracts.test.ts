import { describe, expect, it } from 'vitest'
import {
  IPC,
  emailAccountInputSchema,
  emailSendSchema,
  settingsUpdateSchema,
} from '../../shared/contracts'

describe('e-mail — contratos compartilhados', () => {
  it('expõe os canais e eventos do módulo', () => {
    expect(IPC.email.accounts.create).toBe('email:accounts:create')
    expect(IPC.email.messages.send).toBe('email:messages:send')
    expect(IPC.email.sync.status).toBe('email:sync:status')
    expect(IPC.events.emailChanged).toBe('email:changed')
    expect(IPC.events.emailOutboxChanged).toBe('email:outboxChanged')
  })

  it('normaliza o endereço da conta', () => {
    const parsed = emailAccountInputSchema.parse({
      label: 'Escritório',
      provider: 'zoho',
      emailAddress: '  Contato@Escritorio.COM.BR ',
      authKind: 'app_password',
    })
    expect(parsed.emailAddress).toBe('contato@escritorio.com.br')
  })

  it('rejeita endereço inválido e envio sem destinatário', () => {
    expect(() =>
      emailAccountInputSchema.parse({
        label: 'X',
        provider: 'zoho',
        emailAddress: 'invalido',
        authKind: 'app_password',
      }),
    ).toThrow()
    expect(() => emailSendSchema.parse({ to: [], subject: 'x', body: 'y' })).toThrow()
  })

  it('aceita as chaves de e-mail em settings', () => {
    const parsed = settingsUpdateSchema.parse({
      emailModuleEnabled: true,
      emailRetentionDays: 365,
      emailStoreSnippets: false,
      emailSyncPollMinutes: 5,
    })
    expect(parsed.emailRetentionDays).toBe(365)
  })
})
