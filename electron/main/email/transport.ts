import nodemailer from 'nodemailer'
import type { EmailTransportAdapter, OutgoingEmail, SmtpConfig } from './types'

/** Transporte SMTP real. Toda saída de e-mail passa por aqui. */
export function createSmtpTransport(config: SmtpConfig): EmailTransportAdapter {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Em 587 o STARTTLS é obrigatório: sem isso um MITM remove o upgrade e a
    // senha seguiria em claro.
    requireTLS: !config.secure,
    tls: { minVersion: 'TLSv1.2' },
    auth: config.accessToken
      ? { type: 'OAUTH2', user: config.user, accessToken: config.accessToken }
      : { user: config.user, pass: config.password },
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 30_000,
  })

  return {
    async send(message: OutgoingEmail) {
      const info = await transporter.sendMail({
        from: { name: message.from.name ?? undefined, address: message.from.address },
        to: message.to.map((item) => ({ name: item.name ?? undefined, address: item.address })),
        cc: message.cc?.map((item) => ({ name: item.name ?? undefined, address: item.address })),
        bcc: message.bcc?.map((item) => ({ name: item.name ?? undefined, address: item.address })),
        subject: message.subject,
        text: message.text,
        html: message.html,
        messageId: message.messageId,
        attachments: message.attachments.map((attachment) => ({
          filename: attachment.filename,
          path: attachment.path,
          content: attachment.content,
          contentType: attachment.contentType,
        })),
      })
      return { providerMessageId: info.messageId }
    },
    async test() {
      await transporter.verify()
    },
  }
}

/** Transporte em memória para testes e para o botão "testar" sem rede real. */
export class FakeEmailTransport implements EmailTransportAdapter {
  readonly sent: OutgoingEmail[] = []
  failNext: Error | null = null

  async send(message: OutgoingEmail): Promise<{ providerMessageId: string }> {
    if (this.failNext) {
      const error = this.failNext
      this.failNext = null
      throw error
    }
    this.sent.push(message)
    return { providerMessageId: `<fake-${this.sent.length}@aurumbit.local>` }
  }

  async test(): Promise<void> {
    if (this.failNext) {
      const error = this.failNext
      this.failNext = null
      throw error
    }
  }
}
