/**
 * Cliente mínimo do Microsoft Graph para o módulo de e-mail.
 * Todo o HTTP é injetável (`fetchImpl`) para os testes rodarem sem rede.
 */

const DEFAULT_BASE_URL = 'https://graph.microsoft.com/v1.0'

export type GraphErrorCode = 'graph_auth_failed' | 'graph_rate_limited' | 'graph_error'

/** Erro HTTP do Graph com código estável para a camada de sync/UI. */
export class GraphError extends Error {
  readonly code: GraphErrorCode
  readonly status: number

  constructor(code: GraphErrorCode, status: number, message?: string) {
    super(message ?? `Microsoft Graph: ${code} (HTTP ${status})`)
    this.name = 'GraphError'
    this.code = code
    this.status = status
  }
}

export interface GraphEmailAddress {
  address: string
  name?: string | null
}

export interface GraphAttachmentInput {
  filename: string
  /** Conteúdo já em base64; o chamador resolve path/Buffer antes. */
  contentBytes: string
  contentType?: string
  contentId?: string
}

export interface SendGraphMailInput {
  from: GraphEmailAddress
  to: GraphEmailAddress[]
  cc?: GraphEmailAddress[]
  bcc?: GraphEmailAddress[]
  subject: string
  text?: string
  html?: string
  attachments?: GraphAttachmentInput[]
}

export interface GraphMessageSummary {
  id: string
  internetMessageId: string | null
  conversationId: string | null
  subject: string | null
  from: GraphEmailAddress | null
  receivedDateTime: string | null
  isRead: boolean
  hasAttachments: boolean
  bodyPreview: string | null
}

export interface GraphMessageDetail extends GraphMessageSummary {
  to: GraphEmailAddress[]
  cc: GraphEmailAddress[]
  bcc: GraphEmailAddress[]
  sentDateTime: string | null
  /** Corpo em texto puro; derivado do HTML quando o Graph só devolve HTML. */
  bodyText: string | null
  bodyHtml: string | null
}

export interface ListGraphMessagesInput {
  top?: number
  /** Cursor persistido em `email_sync_state.delta_link`. */
  deltaLink?: string
  /** Retomada quando o teto de páginas é atingido. */
  nextLink?: string
  /** Teto de páginas seguidas numa chamada (default 20); ao atingir, retorna nextLink. */
  maxPages?: number
}

export interface ListGraphMessagesResult {
  messages: GraphMessageSummary[]
  nextLink: string | null
  deltaLink: string | null
}

export interface GraphClient {
  sendMail(input: SendGraphMailInput): Promise<void>
  listMessages(input?: ListGraphMessagesInput): Promise<ListGraphMessagesResult>
  getMessage(id: string): Promise<GraphMessageDetail>
}

export interface CreateGraphClientOptions {
  accessToken: string
  fetchImpl?: typeof fetch
  baseUrl?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(source: Record<string, unknown> | null, key: string): string | null {
  const value = source?.[key]
  return typeof value === 'string' ? value : null
}

function readBoolean(source: Record<string, unknown> | null, key: string): boolean {
  return source?.[key] === true
}

function parseAddress(value: unknown): GraphEmailAddress | null {
  const emailAddress = asRecord(asRecord(value)?.['emailAddress'])
  const address = readString(emailAddress, 'address')
  if (!address) return null
  return { address, name: readString(emailAddress, 'name') }
}

function parseAddressList(value: unknown): GraphEmailAddress[] {
  if (!Array.isArray(value)) return []
  const result: GraphEmailAddress[] = []
  for (const item of value) {
    const parsed = parseAddress(item)
    if (parsed) result.push(parsed)
  }
  return result
}

function toGraphRecipient(address: GraphEmailAddress): Record<string, unknown> {
  return {
    emailAddress: {
      address: address.address,
      ...(address.name ? { name: address.name } : {}),
    },
  }
}

function toGraphAttachment(attachment: GraphAttachmentInput): Record<string, unknown> {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: attachment.filename,
    contentType: attachment.contentType ?? 'application/octet-stream',
    contentBytes: attachment.contentBytes,
    ...(attachment.contentId ? { contentId: attachment.contentId } : {}),
  }
}

function buildSendMailPayload(input: SendGraphMailInput): Record<string, unknown> {
  // O Graph aceita um único corpo por mensagem: HTML vence quando presente.
  const html = input.html && input.html.trim() ? input.html : null
  const message: Record<string, unknown> = {
    subject: input.subject,
    body: html
      ? { contentType: 'HTML', content: html }
      : { contentType: 'Text', content: input.text ?? '' },
    from: toGraphRecipient(input.from),
    toRecipients: input.to.map(toGraphRecipient),
  }
  if (input.cc?.length) message['ccRecipients'] = input.cc.map(toGraphRecipient)
  if (input.bcc?.length) message['bccRecipients'] = input.bcc.map(toGraphRecipient)
  if (input.attachments?.length) {
    message['attachments'] = input.attachments.map(toGraphAttachment)
  }
  return { message, saveToSentItems: true }
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseSummary(value: unknown): GraphMessageSummary {
  const record = asRecord(value)
  return {
    id: readString(record, 'id') ?? '',
    internetMessageId: readString(record, 'internetMessageId'),
    conversationId: readString(record, 'conversationId'),
    subject: readString(record, 'subject'),
    from: parseAddress(record?.['from']),
    receivedDateTime: readString(record, 'receivedDateTime'),
    isRead: readBoolean(record, 'isRead'),
    hasAttachments: readBoolean(record, 'hasAttachments'),
    bodyPreview: readString(record, 'bodyPreview'),
  }
}

function parseDetail(value: unknown): GraphMessageDetail {
  const record = asRecord(value)
  const body = asRecord(record?.['body'])
  const contentType = (readString(body, 'contentType') ?? '').toLowerCase()
  const content = readString(body, 'content') ?? ''
  const isHtml = contentType === 'html'
  return {
    ...parseSummary(value),
    to: parseAddressList(record?.['toRecipients']),
    cc: parseAddressList(record?.['ccRecipients']),
    bcc: parseAddressList(record?.['bccRecipients']),
    sentDateTime: readString(record, 'sentDateTime'),
    bodyText: content ? (isHtml ? htmlToText(content) : content) : null,
    bodyHtml: isHtml && content ? content : null,
  }
}

function toGraphError(status: number, detail: string): GraphError {
  const code: GraphErrorCode =
    status === 401 || status === 403
      ? 'graph_auth_failed'
      : status === 429
        ? 'graph_rate_limited'
        : 'graph_error'
  let message: string | null = null
  try {
    const parsed = asRecord(JSON.parse(detail))
    const error = asRecord(parsed?.['error'])
    const raw = readString(error, 'message')
    if (raw) message = raw.replace(/\s+/g, ' ').trim().slice(0, 300)
  } catch {
    // Corpo não-JSON: mantém só o código/status.
  }
  return new GraphError(code, status, message ? `${code}: ${message}` : undefined)
}

const MESSAGE_SELECT = [
  'id',
  'internetMessageId',
  'conversationId',
  'subject',
  'from',
  'receivedDateTime',
  'isRead',
  'hasAttachments',
  'bodyPreview',
].join(',')

const DETAIL_SELECT = [
  MESSAGE_SELECT,
  'toRecipients',
  'ccRecipients',
  'bccRecipients',
  'sentDateTime',
  'body',
].join(',')

interface RequestOptions {
  method?: string
  body?: string
  headers?: Record<string, string>
}

export function createGraphClient(options: CreateGraphClientOptions): GraphClient {
  const fetchImpl = options.fetchImpl ?? fetch
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')

  async function requestJson(url: string, init: RequestOptions = {}): Promise<unknown> {
    const response = await fetchImpl(url, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${options.accessToken}`,
        Accept: 'application/json',
        ...init.headers,
      },
      body: init.body,
      // Conexão pendurada não pode travar o worker de sync para sempre.
      signal: AbortSignal.timeout(60_000),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw toGraphError(response.status, detail)
    }
    if (response.status === 204) return null
    const text = await response.text()
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new GraphError('graph_error', response.status, 'Resposta inválida do Microsoft Graph')
    }
  }

  return {
    async sendMail(input) {
      await requestJson(`${baseUrl}/me/sendMail`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSendMailPayload(input)),
      })
    },

    async listMessages(input = {}) {
      // Só a INBOX: /me/messages/delta cobre a caixa inteira e gravava
      // enviados/lixo/rascunhos como mensagens recebidas.
      const initial = new URL(`${baseUrl}/me/mailFolders/inbox/messages/delta`)
      initial.searchParams.set('$select', MESSAGE_SELECT)
      if (input.top !== undefined) initial.searchParams.set('$top', String(input.top))
      // nextLink/deltaLink já carregam select, top e cursor: reutilizar a URL exata.
      let url = input.nextLink ?? input.deltaLink ?? initial.toString()
      const maxPages = Math.max(1, input.maxPages ?? 20)
      const messages: GraphMessageSummary[] = []

      for (let page = 0; page < maxPages; page += 1) {
        const data = asRecord(await requestJson(url))
        const values = data?.['value']
        if (Array.isArray(values)) {
          for (const item of values) {
            // Delta devolve tombstones (@removed) sem os campos selecionados:
            // tratá-los como mensagem criaria linha fantasma e 404 no detalhe.
            if (asRecord(item)?.['@removed'] !== undefined) continue
            messages.push(parseSummary(item))
          }
        }
        const deltaLink = readString(data, '@odata.deltaLink')
        if (deltaLink) return { messages, nextLink: null, deltaLink }
        const nextLink = readString(data, '@odata.nextLink')
        if (!nextLink) return { messages, nextLink: null, deltaLink: null }
        if (page === maxPages - 1) return { messages, nextLink, deltaLink: null }
        url = nextLink
      }
      return { messages, nextLink: url, deltaLink: null }
    },

    async getMessage(id) {
      const url = new URL(`${baseUrl}/me/messages/${encodeURIComponent(id)}`)
      url.searchParams.set('$select', DETAIL_SELECT)
      return parseDetail(await requestJson(url.toString()))
    },
  }
}
