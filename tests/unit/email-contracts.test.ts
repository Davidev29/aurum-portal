import { describe, expect, it } from 'vitest'
import {
  IPC,
  emailAccountInputSchema,
  emailAccountTestDraftSchema,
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

  it('expõe o canal de teste de rascunho do assistente', () => {
    expect(IPC.email.accounts.testDraft).toBe('email:accounts:testDraft')
    const parsed = emailAccountTestDraftSchema.parse({
      emailAddress: 'Financeiro@Escritorio.COM.BR',
      authKind: 'app_password',
      smtpHost: 'smtp.zoho.com',
      smtpPort: 465,
      smtpSecure: true,
      password: 'segredo-de-app',
    })
    expect(parsed.emailAddress).toBe('financeiro@escritorio.com.br')
    expect(() =>
      emailAccountTestDraftSchema.parse({
        emailAddress: 'a@b.com.br',
        authKind: 'password',
        smtpHost: 'smtp.exemplo.com',
        smtpPort: 465,
      }),
    ).toThrow()
    expect(() =>
      emailAccountTestDraftSchema.parse({
        emailAddress: 'a@b.com.br',
        authKind: 'password',
        smtpHost: 'smtp.exemplo.com',
        smtpPort: 25,
        password: 'x',
      }),
    ).toThrow()
  })

  it('apara espaços nas pontas da senha colada', () => {
    const draft = emailAccountTestDraftSchema.parse({
      emailAddress: 'a@b.com.br',
      authKind: 'password',
      smtpHost: 'smtp.exemplo.com',
      smtpPort: 465,
      password: '  segredo  ',
    })
    expect(draft.password).toBe('segredo')
    expect(() =>
      emailAccountTestDraftSchema.parse({
        emailAddress: 'a@b.com.br',
        authKind: 'password',
        smtpHost: 'smtp.exemplo.com',
        smtpPort: 465,
        password: '   ',
      }),
    ).toThrow()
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
