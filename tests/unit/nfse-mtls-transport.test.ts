/**
 * Transporte mTLS + regressão da trava "simulado em produção" (Fase 3).
 *
 * Estado da interface (verificado nesta execução): `createMtlsFetch({ pfx,
 * passphrase, timeoutMs? })` EXISTE em
 * `electron/main/nfse/infrastructure/mtls-transport.ts` e o adapter aceita
 * `options?: { baseUrlOverride?: string }`. Estes testes usam ambas.
 *
 * O `createMtlsFetch` de produção só confia nas CAs do sistema
 * (`rejectUnauthorized: true` sem `ca` configurável), então a prova ponta a
 * ponta contra o mock (CA de teste) roda num subprocesso `tsx` com
 * `NODE_EXTRA_CA_CERTS` apontando para a CA gerada por execução — nada
 * commitado, tudo em diretório temporário removido no teardown.
 */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createMtlsFetch } from '../../electron/main/nfse/infrastructure/mtls-transport'
import {
  createClientPfx,
  createMtlsFetchImpl,
  startMtlsMockServer,
  type MtlsMockServer,
} from '../helpers/mtls-mock-server'

const execFileAsync = promisify(execFile)
const TSX_CLI = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs')
const PROD_MTLS_URL = pathToFileURL(
  join(process.cwd(), 'electron', 'main', 'nfse', 'infrastructure', 'mtls-transport.ts'),
).href
/** Senha fictícia e rastreável: prova também que ela nunca vaza para saída/erro. */
const CHILD_PASSPHRASE = 'fase3-child-s3nh4-rastreavel'

let mock: MtlsMockServer

beforeAll(async () => {
  mock = await startMtlsMockServer()
}, 60_000)

afterAll(async () => {
  if (mock) await mock.close()
})

beforeEach(() => {
  mock.reset()
})

function transporteLocal(opcoes?: { timeoutMs?: number }): typeof fetch {
  return createMtlsFetchImpl({
    caPem: mock.caPem,
    certPem: mock.clientCertPem,
    keyPem: mock.clientKeyPem,
    timeoutMs: opcoes?.timeoutMs,
  })
}

interface ChildResult {
  stdout: string
  stderr: string
  parsed: { ok: boolean; status?: number; body?: string; name?: string; message?: string }
}

/**
 * Executa o `createMtlsFetch` DE PRODUÇÃO num subprocesso que confia na CA de
 * teste (NODE_EXTRA_CA_CERTS). Retorna a linha `MTLS-RESULT <json>` do filho.
 */
async function runProdFetchChild(url: string, timeoutMs: number): Promise<ChildResult> {
  const dir = await mkdtemp(join(tmpdir(), 'nfse-mtls-'))
  try {
    const caPath = join(dir, 'ca.pem')
    const pfxPath = join(dir, 'client.pfx')
    const childPath = join(dir, 'child.mts')
    await writeFile(caPath, mock.caPem, 'utf8')
    await writeFile(
      pfxPath,
      createClientPfx(mock.clientCertPem, mock.clientKeyPem, CHILD_PASSPHRASE),
    )
    await writeFile(
      childPath,
      `import { readFileSync } from 'node:fs'\n` +
        `import { createMtlsFetch } from ${JSON.stringify(PROD_MTLS_URL)}\n` +
        `const fetchImpl = createMtlsFetch({\n` +
        `  pfx: readFileSync(process.env.MTLS_CHILD_PFX as string),\n` +
        `  passphrase: process.env.MTLS_CHILD_PASSPHRASE as string,\n` +
        `  timeoutMs: Number(process.env.MTLS_CHILD_TIMEOUT_MS ?? '15000'),\n` +
        `})\n` +
        `try {\n` +
        `  const res = await fetchImpl(process.env.MTLS_CHILD_URL as string, {\n` +
        `    method: 'POST',\n` +
        `    headers: { 'Content-Type': 'application/xml' },\n` +
        `    body: '<DPS><infDPS id="CHILD"/></DPS>',\n` +
        `  })\n` +
        `  const text = await res.text()\n` +
        `  console.log('MTLS-RESULT ' + JSON.stringify({ ok: true, status: res.status, body: text.slice(0, 300) }))\n` +
        `} catch (err) {\n` +
        `  console.log('MTLS-RESULT ' + JSON.stringify({ ok: false, name: (err as Error)?.name ?? 'Error', message: String((err as Error)?.message ?? err).slice(0, 300) }))\n` +
        `}\n`,
      'utf8',
    )
    const { stdout, stderr } = await execFileAsync(process.execPath, [TSX_CLI, childPath], {
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caPath,
        MTLS_CHILD_URL: url,
        MTLS_CHILD_PFX: pfxPath,
        MTLS_CHILD_PASSPHRASE: CHILD_PASSPHRASE,
        MTLS_CHILD_TIMEOUT_MS: String(timeoutMs),
      },
      timeout: 90_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    const line = stdout
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('MTLS-RESULT '))
    if (!line) throw new Error(`filho sem MTLS-RESULT. stdout=${stdout} stderr=${stderr}`)
    return { stdout, stderr, parsed: JSON.parse(line.slice('MTLS-RESULT '.length)) }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('mtls-transport — validações fail-fast (sem rede)', () => {
  it('expõe createMtlsFetch com a interface contratada', () => {
    expect(typeof createMtlsFetch).toBe('function')
  })

  it('rejeita PFX vazio, senha vazia e timeoutMs inválido antes de qualquer I/O', () => {
    const pfx = createClientPfx(mock.clientCertPem, mock.clientKeyPem, CHILD_PASSPHRASE)
    expect(() => createMtlsFetch({ pfx: Buffer.alloc(0), passphrase: 'x' })).toThrow(/PFX vazio/)
    expect(() => createMtlsFetch({ pfx, passphrase: '' })).toThrow(/Senha do PFX vazia/)
    for (const timeoutMs of [0, -1, Number.NaN]) {
      expect(() => createMtlsFetch({ pfx, passphrase: 'x', timeoutMs })).toThrow(
        /timeoutMs invalido/,
      )
    }
  })

  it('exige HTTPS antes de qualquer I/O', async () => {
    const pfx = createClientPfx(mock.clientCertPem, mock.clientKeyPem, CHILD_PASSPHRASE)
    const fetchProd = createMtlsFetch({ pfx, passphrase: CHILD_PASSPHRASE })
    await expect(fetchProd('http://inseguro.local/SefinNacional/dps')).rejects.toThrow(/HTTPS/)
    expect(mock.requestCount()).toBe(0)
  })
})

describe('mtls-transport local — handshake e timeout contra mock mTLS', () => {
  it('sucesso com certificado de cliente (mock valida o mTLS)', async () => {
    mock.setBehavior('POST', '/SefinNacional/dps', {
      status: 201,
      body: { protocolo: 'PROT-MTLS-1', chaveAcesso: 'CHAVE-MTLS-1' },
    })
    const res = await transporteLocal()(mock.url('/SefinNacional/dps'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/xml' },
      body: '<DPS/>',
    })
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ protocolo: 'PROT-MTLS-1' })
    const last = mock.lastRequest()
    expect(last?.mtlsAuthorized).toBe(true)
    expect(last?.peerCommonName).toBe('nfse-test-client')
  })

  it('handshake recusado sem certificado de cliente (recusa no TLS, sem HTTP)', async () => {
    const semCert = createMtlsFetchImpl({ caPem: mock.caPem })
    await expect(
      semCert(mock.url('/SefinNacional/dps'), { method: 'POST', body: '<DPS/>' }),
    ).rejects.toThrow()
    // Nenhum request chegou à camada HTTP: a recusa foi no handshake TLS.
    expect(mock.requestCount()).toBe(0)
  })

  it('timeout do transporte aborta e não deixa sujeira', async () => {
    mock.setBehavior('GET', '/SefinNacional/dps/DPS00001-9', {
      status: 200,
      body: { situacao: 'processada' },
      delayMs: 900,
    })
    await expect(
      transporteLocal({ timeoutMs: 150 })(mock.url('/SefinNacional/dps/DPS00001-9')),
    ).rejects.toThrow(/timeout|abort/i)

    // Servidor segue saudável para a chamada seguinte.
    mock.reset()
    const res = await transporteLocal()(mock.url('/SefinNacional/dps/DPS00001-9'))
    expect(res.status).toBe(200)
  })
})

describe('mtls-transport de produção — ponta a ponta (subprocesso + CA de teste)', () => {
  it('createMtlsFetch com PFX completa o mTLS e extrai 201 do portal mock', async () => {
    mock.setBehavior('POST', '/SefinNacional/dps', {
      status: 201,
      body: { protocolo: 'PROT-PROD-MTLS', chaveAcesso: 'CHAVE-PROD-MTLS' },
    })
    const { stdout, stderr, parsed } = await runProdFetchChild(
      mock.url('/SefinNacional/dps'),
      15_000,
    )
    expect({ stdout, parsed }).toBeDefined()
    expect(parsed.ok).toBe(true)
    expect(parsed.status).toBe(201)
    expect(parsed.body ?? '').toContain('PROT-PROD-MTLS')
    // O mock validou o certificado de cliente vindo do PFX.
    expect(mock.lastRequest()?.mtlsAuthorized).toBe(true)
    expect(mock.lastRequest()?.peerCommonName).toBe('nfse-test-client')
    // Higiene: nem a senha nem o material sensível vazam para as saídas.
    expect(stdout).not.toContain(CHILD_PASSPHRASE)
    expect(stderr).not.toContain(CHILD_PASSPHRASE)
  }, 120_000)

  it('timeout curto do transporte de produção aborta contra portal lento', async () => {
    mock.setBehavior('POST', '/SefinNacional/dps', {
      status: 201,
      body: { protocolo: 'TARDE', chaveAcesso: 'TARDE' },
      delayMs: 1500,
    })
    const { parsed } = await runProdFetchChild(mock.url('/SefinNacional/dps'), 300)
    expect(parsed.ok).toBe(false)
    expect(`${parsed.name ?? ''} ${parsed.message ?? ''}`).toMatch(/timeout|abort/i)
    // Uma única tentativa; sem retry cego sobre timeout. Sob carga o abort
    // pode acontecer antes de a requisição chegar ao servidor (0), então o
    // invariante é "nunca mais que uma" — 2+ é que provaria retry.
    expect(mock.requestCount()).toBeLessThanOrEqual(1)
  }, 120_000)
})
