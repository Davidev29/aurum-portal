import { beforeAll, describe, expect, it, vi } from 'vitest'
import { verify } from 'node:crypto'
import forge from 'node-forge'
import {
  assinarNonceComPfx,
  competenciaParaIntervaloSiget,
  DteClient,
  DteSigetError,
  montarPedidoNfeEmitidas,
  parseRetryAfter,
  SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS,
  SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS_CODIGO,
  SIGET_NFE_TIPO_EMITIDAS,
  SIGET_NFE_TIPO_EMITIDAS_CODIGO,
  SigetClient,
} from '../../electron/main/dfe/dte-siget-client'

const PFX_PASSWORD = 'senha-de-teste'

let pfx: Buffer
let certPem: string

beforeAll(() => {
  // PFX autoassinado só para exercitar a assinatura do nonce (sem validade legal).
  const keys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 60_000)
  cert.validity.notAfter = new Date(Date.now() + 60 * 60_000)
  const subject = [{ name: 'commonName', value: 'DTE TESTE:12345678909' }]
  cert.setSubject(subject)
  cert.setIssuer(subject)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  certPem = forge.pki.certificateToPem(cert)
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], PFX_PASSWORD, {
    algorithm: '3des',
  })
  pfx = Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary')
})

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
}

describe('DT-e/SIGET nativo — assinatura do nonce', () => {
  it('assina o nonce com a chave do PFX e devolve o certificado em DER base64', () => {
    const nonce = 'nonce-de-teste=='
    const signed = assinarNonceComPfx({ pfx, passphrase: PFX_PASSWORD }, nonce, 'SHA-256')

    expect(
      verify('sha256', Buffer.from(nonce), certPem, Buffer.from(signed.assinatura, 'base64')),
    ).toBe(true)
    // Sem cabeçalho PEM e com o mesmo DER do certificado.
    expect(signed.certificado).not.toContain('BEGIN')
    expect(Buffer.from(signed.certificado, 'base64').toString('binary')).toContain('DTE TESTE')
  })

  it('respeita o digest informado pelo servidor e rejeita algoritmo desconhecido', () => {
    const signed = assinarNonceComPfx({ pfx, passphrase: PFX_PASSWORD }, 'abc', 'SHA-1')
    expect(
      verify('sha1', Buffer.from('abc'), certPem, Buffer.from(signed.assinatura, 'base64')),
    ).toBe(true)
    expect(() =>
      assinarNonceComPfx({ pfx, passphrase: PFX_PASSWORD }, 'abc', 'MD5' as string),
    ).toThrow(DteSigetError)
  })

  it('senha errada vira erro tipado sem vazar material', () => {
    try {
      assinarNonceComPfx({ pfx, passphrase: 'errada' }, 'abc', 'SHA-256')
      expect.unreachable('deveria falhar')
    } catch (err) {
      expect(err).toBeInstanceOf(DteSigetError)
      expect((err as DteSigetError).stage).toBe('certificado')
      expect((err as Error).message).not.toContain(PFX_PASSWORD)
    }
  })
})

describe('DT-e/SIGET nativo — login e abertura do SIGET', () => {
  it('obtém nonce, autentica e abre o SIGET com o token devolvido', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      const path = new URL(String(url)).pathname
      if (path.endsWith('/obterNonce')) {
        return jsonResponse({
          resultado: { nonce: 'n1==', digestAlgorithm: 'SHA-256' },
          excecao: null,
        })
      }
      if (path.endsWith('/autenticarPorCertificadoDigital')) {
        return jsonResponse({
          resultado: {
            token: 'token-dte',
            empresas: [{ codigo: 10, cnpj: '11.222.333/0001-81', razaoSocial: 'EMPRESA X' }],
          },
          excecao: null,
        })
      }
      if (path.endsWith('/carregarAplicacao')) {
        return jsonResponse({
          resultado: { codigo: 200, url: 'http://siget.local/SigetPortal?token=token-siget' },
          excecao: null,
        })
      }
      return jsonResponse({}, { status: 404 })
    }) as unknown as typeof fetch

    const dte = new DteClient({ fetchImpl, baseUrl: 'https://dte.test/api' })
    const session = await dte.autenticar({ pfx, passphrase: PFX_PASSWORD })
    expect(session.token).toBe('token-dte')
    expect(session.empresas[0]).toMatchObject({ codigo: 10, cnpj: '11222333000181' })

    const siget = await dte.abrirSiget(session.token, 'http://siget.local/SigetPortal?destino=nfe')
    expect(siget).toEqual({
      url: 'http://siget.local/SigetPortal?token=token-siget',
      token: 'token-siget',
    })

    const authCall = calls.find((c) => c.url.endsWith('/autenticarPorCertificadoDigital'))
    expect(authCall?.init?.method).toBe('POST')
    const form = authCall?.init?.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('nonce')).toBe('n1==')
    expect(form.get('certificado')).toBeTruthy()
    expect(form.get('assinatura')).toBeTruthy()

    const sigetCall = calls.find((c) => c.url.endsWith('/carregarAplicacao'))
    expect(sigetCall?.init?.body).toBe('http://siget.local/SigetPortal?destino=nfe&token=token-dte')
  })

  it('exceção do DT-e vira erro tipado da etapa', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        resultado: null,
        excecao: { codigo: 'E001', mensagem: 'Certificado expirado' },
      }),
    ) as unknown as typeof fetch
    const dte = new DteClient({ fetchImpl, baseUrl: 'https://dte.test/api' })
    await expect(dte.obterNonce()).rejects.toMatchObject({
      stage: 'nonce',
      message: expect.stringContaining('Certificado expirado'),
    })
  })
})

describe('DT-e/SIGET nativo — API de pedidos de XML', () => {
  it('encodeia filtros, envia tokenAcesso e devolve quantidade', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(42)) as unknown as typeof fetch
    const siget = new SigetClient({
      token: 'tok',
      baseUrl: 'http://siget.test/SigetPortal',
      fetchImpl,
    })
    const quantidade = await siget.quantidadeArquivos({
      dtI: '01112026000000',
      dtF: '30112026000000',
    })
    expect(quantidade).toBe(42)
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!
    const parsed = new URL(String(url))
    expect(parsed.pathname).toBe('/SigetPortal/api/pedido-nfe/quantidade-arquivos')
    expect(parsed.searchParams.get('tipoNfe')).toBe(SIGET_NFE_TIPO_EMITIDAS)
    expect(parsed.searchParams.get('tipoOperacao')).toBe(SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS)
    expect(parsed.searchParams.get('dtI')).toBe('01112026000000')
    expect((init as RequestInit).headers).toMatchObject({ tokenAcesso: 'tok' })
  })

  it('posta o pedido em JSON e baixa o ZIP como Buffer', async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04])
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes('download-servlet')) return new Response(zipBytes)
      return jsonResponse({ ok: true })
    }) as unknown as typeof fetch
    const siget = new SigetClient({
      token: 'tok',
      baseUrl: 'http://siget.test/SigetPortal',
      fetchImpl,
    })
    const pedido = montarPedidoNfeEmitidas({
      competencia: '2026-11',
      quantidade: 10,
      valor: 12.5,
    })
    await siget.inserirPedido(pedido)
    const zip = await siget.baixarXml(99)
    expect(Buffer.isBuffer(zip)).toBe(true)
    expect([...zip]).toEqual([0x50, 0x4b, 0x03, 0x04])

    const calls = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls
    const postCall = calls.find(([url]) => !String(url).includes('download-servlet'))!
    expect(JSON.parse(String((postCall[1] as RequestInit).body))).toMatchObject({
      quantidadePedido: 10,
      valor: 12.5,
    })
    const downloadUrl = new URL(String(calls[1]![0]))
    expect(downloadUrl.searchParams.get('download')).toBe('getArquivosXml')
    expect(downloadUrl.searchParams.get('id')).toBe('99')
    expect(downloadUrl.searchParams.get('token-acesso')).toBe('tok')
  })

  it('429 vira erro tipado com Retry-After; 401 vira sessão expirada', async () => {
    const rateLimited = vi.fn(
      async () => new Response('', { status: 429, headers: { 'Retry-After': '15' } }),
    ) as unknown as typeof fetch
    const siget = new SigetClient({
      token: 'tok',
      baseUrl: 'http://siget.test',
      fetchImpl: rateLimited,
    })
    await expect(siget.pedidosFeitos()).rejects.toMatchObject({
      stage: 'pedidos-feitos',
      status: 429,
      retryAfterMs: 15_000,
    })

    const unauthorized = vi.fn(
      async () => new Response('', { status: 401 }),
    ) as unknown as typeof fetch
    const siget2 = new SigetClient({
      token: 'tok',
      baseUrl: 'http://siget.test',
      fetchImpl: unauthorized,
    })
    await expect(siget2.valorTaxa(1)).rejects.toMatchObject({ status: 401 })
  })
})

describe('DT-e/SIGET nativo — intervalo e payload', () => {
  it('converte competência para ddMMyyyyHHmmss, inclusive fevereiro bissexto', () => {
    expect(competenciaParaIntervaloSiget('2026-11')).toEqual({
      dtI: '01112026000000',
      dtF: '30112026000000',
    })
    expect(competenciaParaIntervaloSiget('2024-02')).toEqual({
      dtI: '01022024000000',
      dtF: '29022024000000',
    })
    expect(() => competenciaParaIntervaloSiget('2026-13')).toThrow()
  })

  it('monta o lote de emitidas com os códigos oficiais', () => {
    const pedido = montarPedidoNfeEmitidas({
      competencia: '2026-12',
      quantidade: 3,
      valor: 0,
    })
    expect(pedido).toMatchObject({
      quantidadePedido: 3,
      valor: 0,
      lotes: [
        {
          tipoNfe: SIGET_NFE_TIPO_EMITIDAS,
          tipoOperacao: SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS,
          tipoNfeCodigo: SIGET_NFE_TIPO_EMITIDAS_CODIGO,
          tipoOperacaoCodigo: SIGET_NFE_OPERACAO_SAIDAS_TERCEIROS_CODIGO,
          dtI: '01122026000000',
          dtF: '31122026000000',
          quantidadePedido: 3,
        },
      ],
    })
  })

  it('interpreta Retry-After em segundos e em data HTTP', () => {
    const now = Date.parse('2026-12-15T12:00:00Z')
    expect(parseRetryAfter('30', now)).toBe(30_000)
    expect(parseRetryAfter('Tue, 15 Dec 2026 12:00:10 GMT', now)).toBe(10_000)
    expect(parseRetryAfter(null, now)).toBeNull()
    expect(parseRetryAfter('lixo', now)).toBeNull()
  })
})
