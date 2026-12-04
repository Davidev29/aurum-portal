/**
 * Contrato do SefinNacionalAdapter contra mock HTTPS com mTLS (Fase 3).
 *
 * Usa `baseUrlOverride` (SefinGatewayOptions) para apontar o adapter ao mock
 * local + `fetchImpl` real sobre TLS com certificado de cliente. Nenhum
 * segredo commitado: CA/certs gerados por execução no helper.
 *
 * Nota: `timeoutMs` de `SefinRequest` não é exposto pelos métodos públicos do
 * adapter — o timeout configurável vive no transporte injetado (como faz
 * `createMtlsFetch({ timeoutMs })` em produção). O teste de abort injeta um
 * transporte com timeout curto e prova que o adapter propaga sem retry.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  SEFIN_ENVIRONMENTS,
  SefinNacionalAdapter,
} from '../../electron/main/nfse/infrastructure/sefin-adapter'
import {
  createMtlsFetchImpl,
  startMtlsMockServer,
  type MtlsMockServer,
} from '../helpers/mtls-mock-server'

let mock: MtlsMockServer
/** fetchImpl real (TLS + cert de cliente) apontando ao mock via `baseUrlOverride`. */
let fetchImpl: typeof fetch

beforeAll(async () => {
  mock = await startMtlsMockServer()
  fetchImpl = createMtlsFetchImpl({
    caPem: mock.caPem,
    certPem: mock.clientCertPem,
    keyPem: mock.clientKeyPem,
  })
}, 60_000)

afterAll(async () => {
  if (mock) await mock.close()
})

beforeEach(() => {
  mock.reset()
})

function homologacao(impl: typeof fetch = fetchImpl): SefinNacionalAdapter {
  return new SefinNacionalAdapter('homologacao', impl, { baseUrlOverride: mock.baseUrl })
}

function assertNaoSimulado(raw: unknown) {
  expect(raw === null || typeof raw !== 'object' || !('simulado' in raw)).toBe(true)
}

describe('sefin-adapter — contrato via transporte real (mock mTLS)', () => {
  it('bases oficiais de ambiente permanecem as documentadas', () => {
    expect(new SefinNacionalAdapter('homologacao').baseUrl).toBe(
      SEFIN_ENVIRONMENTS.homologacao.sefin,
    )
    expect(SEFIN_ENVIRONMENTS.producao.sefin).toBe('https://sefin.nfse.gov.br')
  })

  it('baseUrlOverride desvia o tráfego ao mock sem mudar o default oficial', () => {
    expect(homologacao().baseUrl).toBe(mock.baseUrl)
    expect(new SefinNacionalAdapter('homologacao', fetchImpl).baseUrl).toBe(
      SEFIN_ENVIRONMENTS.homologacao.sefin,
    )
  })

  it('201 extrai protocolo e chaveAcesso do JSON', async () => {
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 201,
      body: { protocolo: 'PROT-TESTE-1', chaveAcesso: 'CHAVE-TESTE-1' },
    })
    const res = await homologacao().emitirDps('<DPS/>', {
      ambiente: 'homologacao',
      idempotencyKey: 'idem-1',
      thumbprint: 'THUMB-1',
    })
    expect(res.status).toBe(201)
    expect(res.protocolo).toBe('PROT-TESTE-1')
    expect(res.chaveAcesso).toBe('CHAVE-TESTE-1')
    assertNaoSimulado(res.raw)
  })

  it('400 vira erro tratado, sem retry cego', async () => {
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 400,
      body: { codigo: 'E001', mensagem: 'DPS invalido' },
    })
    const res = await homologacao().emitirDps('<DPS/>', { ambiente: 'homologacao' })
    expect(res.status).toBe(400)
    expect(res.protocolo).toBeNull()
    expect(res.chaveAcesso).toBeNull()
    expect(mock.requestCount()).toBe(1)
    assertNaoSimulado(res.raw)
  })

  it('500 vira erro tratado, sem retry cego', async () => {
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 500,
      body: { codigo: 'E500', mensagem: 'falha interna do portal' },
    })
    const res = await homologacao().emitirDps('<DPS/>', { ambiente: 'homologacao' })
    expect(res.status).toBe(500)
    expect(mock.requestCount()).toBe(1)
    assertNaoSimulado(res.raw)
  })

  it('timeout do transporte aborta limpo (propaga, 1 tentativa, servidor segue saudável)', async () => {
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 201,
      body: { protocolo: 'TARDE-DEMAIS', chaveAcesso: 'CHAVE-TARDE' },
      delayMs: 800,
    })
    const curto = createMtlsFetchImpl({
      caPem: mock.caPem,
      certPem: mock.clientCertPem,
      keyPem: mock.clientKeyPem,
      timeoutMs: 150,
    })
    await expect(
      homologacao(curto).emitirDps('<DPS/>', { ambiente: 'homologacao' }),
    ).rejects.toThrow(/timeout|abort/i)
    // Uma única tentativa chegou ao portal (sem retry cego sobre abort).
    expect(mock.requestCount()).toBe(1)

    // "Limpo": a chamada seguinte, sem pressa, funciona normalmente.
    mock.reset()
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 201,
      body: { protocolo: 'PROT-DEPOIS', chaveAcesso: 'CHAVE-DEPOIS' },
    })
    const depois = await homologacao().emitirDps('<DPS/>', { ambiente: 'homologacao' })
    expect(depois.status).toBe(201)
    expect(depois.protocolo).toBe('PROT-DEPOIS')
  })

  it('envia headers de idempotência e thumbprint + corpo intacto (gzip+base64 JSON)', async () => {
    const xml = '<DPS><infDPS id="X"/></DPS>'
    mock.setBehavior('POST', '/SefinNacional/nfse', {
      status: 201,
      body: { protocolo: 'PROT', chaveAcesso: 'CHAVE' },
    })
    const res = await homologacao().emitirDps(xml, {
      ambiente: 'homologacao',
      idempotencyKey: 'IDEM-HEADER-123',
      thumbprint: 'THUMB-HEADER-ABC',
    })
    expect(res.status).toBe(201)
    const last = mock.lastRequest()
    expect(last?.method).toBe('POST')
    expect(last?.path).toBe('/SefinNacional/nfse')
    expect(last?.headers['idempotency-key']).toBe('IDEM-HEADER-123')
    expect(last?.headers['x-cert-thumbprint']).toBe('THUMB-HEADER-ABC')
    expect(last?.headers['content-type']).toContain('application/json')
    const parsed = JSON.parse(last?.body ?? '{}') as { dpsXmlGZipB64?: string }
    expect(typeof parsed.dpsXmlGZipB64).toBe('string')
    // Verifica que o XML original está no payload gzip+base64
    const { gunzipSync } = await import('node:zlib')
    const decoded = gunzipSync(Buffer.from(parsed.dpsXmlGZipB64!, 'base64')).toString('utf8')
    expect(decoded).toBe(xml)
    expect(last?.mtlsAuthorized).toBe(true)
  })

  it('paths espelham o contrato do adapter (status, consulta, eventos)', async () => {
    const gw = homologacao()
    await gw.consultarStatus('CHAVE-ABC-123')
    expect(mock.lastRequest()?.method).toBe('GET')
    expect(mock.lastRequest()?.path).toBe('/SefinNacional/nfse/CHAVE-ABC-123')

    await gw.consultarDps('DPS00001-42')
    expect(mock.lastRequest()?.path).toBe('/SefinNacional/dps/DPS00001-42')

    await gw.cancelar('CHAVE-ABC-123', 'duplicidade')
    expect(mock.lastRequest()?.method).toBe('POST')
    expect(mock.lastRequest()?.path).toBe('/SefinNacional/nfse/CHAVE-ABC-123/eventos')
    expect(JSON.parse(mock.lastRequest()?.body ?? '{}')).toMatchObject({
      tipo: '101101',
      motivo: 'duplicidade',
    })

    await gw.registrarEvento('CHAVE-ABC-123', '101106', { descricao: ' extravio ' })
    expect(mock.lastRequest()?.path).toBe('/SefinNacional/nfse/CHAVE-ABC-123/eventos')
    expect(JSON.parse(mock.lastRequest()?.body ?? '{}')).toMatchObject({ tipo: '101106' })
  })

  it('nenhuma resposta via fetchImpl carrega simulado:true', async () => {
    const gw = homologacao()
    const respostas = [
      await gw.emitirDps('<DPS/>', { ambiente: 'homologacao' }),
      await gw.consultarStatus('CHAVE-X'),
      await gw.consultarDps('DPS00001-1'),
      await gw.cancelar('CHAVE-X', 'motivo'),
      await gw.registrarEvento('CHAVE-X', '101106', {}),
    ]
    for (const res of respostas) assertNaoSimulado(res.raw)
  })
})

describe('sefin-adapter — regressões fail-closed', () => {
  it('homologação sem fetchImpl permanece simulada, marcada e sem I/O', async () => {
    const before = mock.requestCount()
    const gw = new SefinNacionalAdapter('homologacao', undefined, {
      baseUrlOverride: mock.baseUrl,
    })
    const res = await gw.emitirDps('<DPS/>', { ambiente: 'homologacao' })
    expect(res.status).toBe(201)
    expect(res.raw).toMatchObject({ simulado: true, url: expect.stringContaining(mock.baseUrl) })
    expect(mock.requestCount()).toBe(before)
  })

  it('produção sem fetchImpl aborta antes de qualquer I/O (os 5 métodos)', async () => {
    const before = mock.requestCount()
    const gw = new SefinNacionalAdapter('producao')
    const chamadas = [
      () => gw.emitirDps('<DPS/>', { ambiente: 'producao' }),
      () => gw.consultarStatus('CHAVE-X'),
      () => gw.consultarDps('DPS00001-1'),
      () => gw.cancelar('CHAVE-X', 'motivo'),
      () => gw.registrarEvento('CHAVE-X', '101106', {}),
    ]
    for (const chamar of chamadas) {
      const erro = await chamar().then(
        () => null,
        (e: unknown) => e as { code?: string; message?: string },
      )
      expect(erro).not.toBeNull()
      expect(erro?.code).toBe('UNAVAILABLE')
      expect(String(erro?.message)).toMatch(/fail-closed|indisponivel/i)
    }
    expect(mock.requestCount()).toBe(before)
  })
})
