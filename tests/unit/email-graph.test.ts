import { describe, expect, it } from 'vitest'
import {
  GraphError,
  createGraphClient,
  type GraphClient,
  type SendGraphMailInput,
} from '../../electron/main/email/graph'

interface RecordedRequest {
  url: string
  init: RequestInit | undefined
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** fetch falso: nenhum teste toca a rede. */
function createFetchMock(responders: Responder[]): {
  fetchImpl: typeof fetch
  requests: RecordedRequest[]
} {
  const requests: RecordedRequest[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request: RecordedRequest = { url: String(input), init }
    requests.push(request)
    const responder = responders.shift()
    if (!responder) throw new Error(`fetch inesperado: ${request.url}`)
    return responder(request)
  }
  return { fetchImpl, requests }
}

function headerOf(init: RequestInit | undefined, name: string): string | null {
  const headers = init?.headers
  if (!headers) return null
  if (headers instanceof Headers) return headers.get(name)
  if (Array.isArray(headers)) {
    const found = headers.find(([key]) => key?.toLowerCase() === name.toLowerCase())
    return found?.[1] ?? null
  }
  for (const [key, value] of Object.entries(headers as Record<string, string>)) {
    if (key.toLowerCase() === name.toLowerCase()) return value
  }
  return null
}

const baseUrl = 'https://graph.example.test/v1.0'

function createClient(
  responders: Responder[],
  accessToken = 'access-token-1',
): { client: GraphClient; requests: RecordedRequest[] } {
  const { fetchImpl, requests } = createFetchMock(responders)
  const client = createGraphClient({ accessToken, fetchImpl, baseUrl })
  return { client, requests }
}

function mailInput(overrides: Partial<SendGraphMailInput> = {}): SendGraphMailInput {
  return {
    from: { address: 'escritorio@aurumbit.com.br', name: 'Escritório' },
    to: [{ address: 'cliente@example.com', name: 'Cliente' }],
    subject: 'Documentos',
    text: 'Segue em anexo.',
    ...overrides,
  }
}

function summaryJson(id: string): Record<string, unknown> {
  return {
    id,
    internetMessageId: `<${id}@example.com>`,
    conversationId: `conv-${id}`,
    subject: `Assunto ${id}`,
    from: { emailAddress: { address: 'remetente@example.com', name: 'Remetente' } },
    receivedDateTime: '2026-01-02T03:04:05Z',
    isRead: false,
    hasAttachments: true,
    bodyPreview: 'prévia',
  }
}

interface GraphRecipientJson {
  emailAddress: { address: string; name?: string }
}

interface GraphMailPayload {
  saveToSentItems: boolean
  message: {
    subject: string
    body: { contentType: string; content: string }
    from: GraphRecipientJson
    toRecipients: GraphRecipientJson[]
    ccRecipients?: GraphRecipientJson[]
    bccRecipients?: GraphRecipientJson[]
    attachments?: Array<Record<string, unknown>>
  }
}

describe('e-mail — cliente Microsoft Graph', () => {
  it('envia pelo /me/sendMail com Bearer e corpo completo', async () => {
    const { client, requests } = createClient([() => new Response(null, { status: 202 })])
    await client.sendMail(
      mailInput({
        cc: [{ address: 'cc@example.com' }],
        bcc: [{ address: 'bcc@example.com' }],
        attachments: [
          {
            filename: 'documento.pdf',
            contentBytes: 'JVBERi0=',
            contentType: 'application/pdf',
          },
        ],
      }),
    )

    const request = requests[0]!
    expect(request.url).toBe(`${baseUrl}/me/sendMail`)
    expect(request.init?.method).toBe('POST')
    expect(headerOf(request.init, 'authorization')).toBe('Bearer access-token-1')
    expect(headerOf(request.init, 'content-type')).toBe('application/json')

    const payload = JSON.parse(String(request.init?.body)) as GraphMailPayload
    expect(payload.saveToSentItems).toBe(true)
    expect(payload.message.subject).toBe('Documentos')
    expect(payload.message.body).toEqual({ contentType: 'Text', content: 'Segue em anexo.' })
    expect(payload.message.from.emailAddress).toEqual({
      address: 'escritorio@aurumbit.com.br',
      name: 'Escritório',
    })
    expect(payload.message.toRecipients[0]?.emailAddress.address).toBe('cliente@example.com')
    expect(payload.message.ccRecipients?.[0]?.emailAddress.address).toBe('cc@example.com')
    expect(payload.message.bccRecipients?.[0]?.emailAddress.address).toBe('bcc@example.com')
    expect(payload.message.attachments?.[0]).toMatchObject({
      '@odata.type': '#microsoft.graph.fileAttachment',
      name: 'documento.pdf',
      contentType: 'application/pdf',
      contentBytes: 'JVBERi0=',
    })
  })

  it('prefere HTML quando texto e HTML são enviados', async () => {
    const { client, requests } = createClient([() => new Response(null, { status: 202 })])
    await client.sendMail(mailInput({ text: 'texto puro', html: '<p>html</p>' }))
    const payload = JSON.parse(String(requests[0]!.init?.body)) as GraphMailPayload
    expect(payload.message.body).toEqual({ contentType: 'HTML', content: '<p>html</p>' })
  })

  it.each([
    [401, 'graph_auth_failed'],
    [403, 'graph_auth_failed'],
    [429, 'graph_rate_limited'],
    [500, 'graph_error'],
  ])('mapeia HTTP %i para %s', async (status, code) => {
    const { client } = createClient([
      () => jsonResponse({ error: { code: 'X', message: 'falhou' } }, status),
    ])
    const error: unknown = await client.sendMail(mailInput()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(GraphError)
    expect(error).toMatchObject({ code, status })
  })

  it('segue nextLink até o deltaLink', async () => {
    const nextLink = 'https://graph.example.test/v1.0/me/messages/delta?$skiptoken=page-2'
    const deltaLink = 'https://graph.example.test/v1.0/me/messages/delta?$deltatoken=final'
    const { client, requests } = createClient([
      () => jsonResponse({ value: [summaryJson('m1')], '@odata.nextLink': nextLink }),
      () => jsonResponse({ value: [summaryJson('m2')], '@odata.deltaLink': deltaLink }),
    ])

    const result = await client.listMessages({ top: 10 })

    expect(result.messages.map((message) => message.id)).toEqual(['m1', 'm2'])
    expect(result.messages[0]?.from).toEqual({
      address: 'remetente@example.com',
      name: 'Remetente',
    })
    expect(result.nextLink).toBeNull()
    expect(result.deltaLink).toBe(deltaLink)
    expect(requests).toHaveLength(2)
    const first = new URL(requests[0]!.url)
    expect(first.pathname).toBe('/v1.0/me/mailFolders/inbox/messages/delta')
    expect(first.searchParams.get('$top')).toBe('10')
    expect(first.searchParams.get('$select')).toContain('internetMessageId')
    expect(requests[1]!.url).toBe(nextLink)
  })

  it('ignora tombstones (@removed) do delta', async () => {
    const deltaLink =
      'https://graph.example.test/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=final'
    const { client } = createClient([
      () =>
        jsonResponse({
          value: [summaryJson('m1'), { '@removed': { reason: 'deleted' }, id: 'm2' }],
          '@odata.deltaLink': deltaLink,
        }),
    ])
    const result = await client.listMessages({})
    expect(result.messages.map((message) => message.id)).toEqual(['m1'])
    expect(result.deltaLink).toBe(deltaLink)
  })

  it('usa o deltaLink persistido sem acrescentar parâmetros', async () => {
    const stored = 'https://graph.example.test/v1.0/me/messages/delta?$deltatoken=stored'
    const { client, requests } = createClient([
      () => jsonResponse({ value: [], '@odata.deltaLink': stored }),
    ])
    const result = await client.listMessages({ deltaLink: stored })
    expect(requests[0]!.url).toBe(stored)
    expect(result.messages).toEqual([])
    expect(result.deltaLink).toBe(stored)
  })

  it('devolve nextLink quando o teto de páginas é atingido', async () => {
    const nextLink = 'https://graph.example.test/v1.0/me/messages/delta?$skiptoken=page-2'
    const { client, requests } = createClient([
      () => jsonResponse({ value: [summaryJson('m1')], '@odata.nextLink': nextLink }),
    ])
    const result = await client.listMessages({ maxPages: 1 })
    expect(result.nextLink).toBe(nextLink)
    expect(result.deltaLink).toBeNull()
    expect(result.messages.map((message) => message.id)).toEqual(['m1'])
    expect(requests).toHaveLength(1)
  })

  it('busca a mensagem e separa corpo texto/html', async () => {
    const { client, requests } = createClient([
      () =>
        jsonResponse({
          id: 'm/1',
          internetMessageId: '<m1@example.com>',
          conversationId: 'conv-1',
          subject: 'Olá',
          from: { emailAddress: { address: 'a@example.com', name: 'A' } },
          toRecipients: [{ emailAddress: { address: 'b@example.com' } }],
          ccRecipients: [],
          bccRecipients: [],
          receivedDateTime: '2026-01-02T03:04:05Z',
          sentDateTime: '2026-01-02T03:04:00Z',
          isRead: true,
          hasAttachments: false,
          body: { contentType: 'html', content: '<p>Olá <b>mundo</b></p>' },
        }),
    ])

    const message = await client.getMessage('m/1')

    expect(requests[0]!.url).toContain('/me/messages/m%2F1')
    expect(message.id).toBe('m/1')
    expect(message.subject).toBe('Olá')
    expect(message.from).toEqual({ address: 'a@example.com', name: 'A' })
    expect(message.to).toEqual([{ address: 'b@example.com', name: null }])
    expect(message.isRead).toBe(true)
    expect(message.bodyHtml).toContain('<b>mundo</b>')
    expect(message.bodyText).toContain('mundo')
    expect(message.bodyText).not.toContain('<b>')
  })

  it('mantém corpo texto quando o Graph devolve contentType text', async () => {
    const { client } = createClient([
      () =>
        jsonResponse({
          id: 'm2',
          body: { contentType: 'text', content: 'linha 1\nlinha 2' },
        }),
    ])
    const message = await client.getMessage('m2')
    expect(message.bodyText).toBe('linha 1\nlinha 2')
    expect(message.bodyHtml).toBeNull()
  })

  it('mapeia 403 do getMessage para graph_auth_failed', async () => {
    const { client } = createClient([
      () => jsonResponse({ error: { message: 'sem permissão' } }, 403),
    ])
    await expect(client.getMessage('m1')).rejects.toMatchObject({
      code: 'graph_auth_failed',
      status: 403,
    })
  })
})
