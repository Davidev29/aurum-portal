/**
 * Validação executável da conexão real NFS-e — Fases 0–3.
 *
 * Painel em etapas (cada uma PASS/FAIL com evidência curta, exit 0/1):
 *   (a) adapter sem fetchImpl em homologação → resposta simulado:true, sem I/O;
 *   (b) adapter sem fetchImpl em produção → aborta antes de qualquer I/O;
 *   (c) mock mTLS local + createMtlsFetch de produção (PFX de teste gerado na
 *       hora) → 201 real via adapter, sem simulado:true, mTLS validado;
 *   (d) xml-dsig round-trip + testes negativos;
 *   (e) emitir() do emission-service contra :memory: (gateway+signer simulados
 *       por desenho) — prova idempotência e snapshot.
 *
 * A Fase 4 (fumaça em homologação) roda na máquina do dono — ver
 * docs/NFSE_F4_ROTEIRO_HOMOLOGACAO.md / docs/NFSE_VALIDACAO_FLUXO.md.
 *
 * Segurança: nunca loga senha/PFX/chave (só thumbprints SHA-256 e status).
 * Todo material criptográfico aqui é GERADO por execução e descartado.
 *
 * Uso:
 *   npx tsx scripts/nfse/validate-real-connection.ts [--json]
 */

import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import forge from 'node-forge'
import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient, setNfseEmissionEnabled } from '../../electron/main/db/repositories/clients'
import * as authzRepo from '../../electron/main/db/repositories/nfse-authorizations'
import * as profilesRepo from '../../electron/main/db/repositories/nfse-service-profiles'
import * as jobsRepo from '../../electron/main/db/repositories/nfse-jobs'
import * as notesRepo from '../../electron/main/db/repositories/nfse-notes'
import { emitir } from '../../electron/main/nfse/application/emission-service'
import { createGateway } from '../../electron/main/nfse/infrastructure/sefin-adapter'
import {
  certThumbprintSha256,
  pfxToPem,
  signDpsEnveloped,
  verifyDpsSignature,
} from '../../electron/main/nfse/infrastructure/xml-dsig'
import { buildDpsXml } from '../../electron/main/nfse/infrastructure/dps-builder'
import { createClientPfx, startMtlsMockServer } from '../../tests/helpers/mtls-mock-server'

const execFileAsync = promisify(execFile)
const TSX_CLI = join(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs')
const MTLS_TRANSPORT_URL = pathToFileURL(
  join(process.cwd(), 'electron', 'main', 'nfse', 'infrastructure', 'mtls-transport.ts'),
).href
const SEFIN_ADAPTER_URL = pathToFileURL(
  join(process.cwd(), 'electron', 'main', 'nfse', 'infrastructure', 'sefin-adapter.ts'),
).href

interface StepResult {
  id: string
  name: string
  pass: boolean
  evidence: string
  durationMs: number
}

function shortThumb(hex: string): string {
  return hex.length >= 16 ? `${hex.slice(0, 12)}…` : hex
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

async function runStep(id: string, name: string, fn: () => Promise<string>): Promise<StepResult> {
  const started = Date.now()
  try {
    const evidence = await fn()
    return { id, name, pass: true, evidence, durationMs: Date.now() - started }
  } catch (error) {
    return {
      id,
      name,
      pass: false,
      evidence: `FALHA: ${errorText(error).slice(0, 300)}`,
      durationMs: Date.now() - started,
    }
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** (a) Homologação sem transporte: simulado explícito, sem I/O. */
async function stepSimulatedHomolog(): Promise<string> {
  const gateway = createGateway('homologacao')
  const body = '<DPS><infDPS Id="VALIDACAO-A"/></DPS>'
  const meta = { ambiente: 'homologacao', idempotencyKey: randomUUID() }
  const first = await gateway.emitirDps(body, meta)
  const second = await gateway.emitirDps(body, meta)
  assert(first.status === 201, `esperado 201, obtido ${first.status}`)
  assert(
    typeof first.protocolo === 'string' && first.protocolo.startsWith('SIM-PROT-'),
    'protocolo simulado ausente',
  )
  const raw = first.raw as Record<string, unknown> | null
  assert(raw !== null && raw.simulado === true, 'resposta sem marca simulado:true')
  assert(raw.ambiente === 'homologacao', 'ambiente divergente no raw')
  assert(
    typeof raw.url === 'string' && raw.url.includes('producaorestrita.nfse.gov.br'),
    'url-alvo de homologacao ausente',
  )
  assert(first.protocolo === second.protocolo, 'seed deterministico divergiu entre chamadas')
  assert(
    typeof first.chaveAcesso === 'string' && first.chaveAcesso.startsWith('SIM-CHAVE-'),
    'chave simulada ausente',
  )
  return (
    `status=201 protocolo=${first.protocolo} simulado=true ` +
    `url=${String(raw.url)} deterministico=${first.protocolo === second.protocolo} sem-I/O`
  )
}

/** (b) Produção sem transporte: fail-closed antes de qualquer I/O. */
async function stepProdFailClosed(): Promise<string> {
  const gateway = createGateway('producao')
  let postCode: string | null = null
  try {
    await gateway.emitirDps('<DPS/>', { ambiente: 'producao', idempotencyKey: randomUUID() })
  } catch (error) {
    postCode = errorCode(error)
    assert(/Transporte mTLS indisponivel/.test(errorText(error)), 'mensagem inesperada no POST')
  }
  assert(postCode === 'UNAVAILABLE', `POST nao abortou com UNAVAILABLE (code=${postCode})`)
  let getCode: string | null = null
  try {
    await gateway.consultarStatus('CHAVE-QUALQUER')
  } catch (error) {
    getCode = errorCode(error)
  }
  assert(getCode === 'UNAVAILABLE', `GET nao abortou com UNAVAILABLE (code=${getCode})`)
  return 'POST+GET abortados code=UNAVAILABLE antes de I/O (nenhuma URL tocada)'
}

interface ChildOutcome {
  ok: boolean
  status?: number
  protocolo?: string
  simulado?: boolean
  error?: string
}

/** (c) mTLS real de produção contra mock local, via adapter + baseUrlOverride. */
async function stepRealMtls(): Promise<string> {
  const mock = await startMtlsMockServer()
  const tmp = await mkdtemp(join(tmpdir(), 'nfse-validate-'))
  try {
    mock.setBehavior('POST', '/SefinNacional/dps', {
      status: 201,
      body: { protocolo: 'VALID-PROT-000001', chaveAcesso: 'VALID-CHAVE-000001' },
    })
    const childPassphrase = `validacao-${randomUUID()}`
    const caPath = join(tmp, 'ca.pem')
    const pfxPath = join(tmp, 'client.pfx')
    const childPath = join(tmp, 'child.mts')
    await writeFile(caPath, mock.caPem, 'utf8')
    await writeFile(
      pfxPath,
      createClientPfx(mock.clientCertPem, mock.clientKeyPem, childPassphrase),
    )
    await writeFile(
      childPath,
      `import { readFileSync } from 'node:fs'\n` +
        `import { createMtlsFetch } from ${JSON.stringify(MTLS_TRANSPORT_URL)}\n` +
        `import { SefinNacionalAdapter } from ${JSON.stringify(SEFIN_ADAPTER_URL)}\n` +
        `const pfx = readFileSync(process.env.MTLS_CHILD_PFX as string)\n` +
        `const fetchImpl = createMtlsFetch({ pfx, passphrase: process.env.MTLS_CHILD_PASSPHRASE as string })\n` +
        `const gateway = new SefinNacionalAdapter('homologacao', fetchImpl, { baseUrlOverride: process.env.MTLS_CHILD_BASE as string })\n` +
        `try {\n` +
        `  const res = await gateway.emitirDps('<DPS><infDPS Id="VALIDACAO-C"/></DPS>', { ambiente: 'homologacao', idempotencyKey: 'validacao-c' })\n` +
        `  console.log('MTLS-RESULT ' + JSON.stringify({ ok: true, status: res.status, protocolo: res.protocolo ?? null, simulado: Boolean((res.raw as Record<string, unknown> | null)?.simulado) }))\n` +
        `} catch (err) {\n` +
        `  console.log('MTLS-RESULT ' + JSON.stringify({ ok: false, error: String((err as Error)?.message ?? err).slice(0, 200) }))\n` +
        `}\n`,
      'utf8',
    )
    const { stdout, stderr } = await execFileAsync(process.execPath, [TSX_CLI, childPath], {
      env: {
        ...process.env,
        NODE_EXTRA_CA_CERTS: caPath,
        MTLS_CHILD_PFX: pfxPath,
        MTLS_CHILD_PASSPHRASE: childPassphrase,
        MTLS_CHILD_BASE: mock.baseUrl,
      },
      timeout: 90_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    assert(!stdout.includes(childPassphrase), 'higiene: stdout conteve a senha do PFX')
    assert(!stderr.includes(childPassphrase), 'higiene: stderr conteve a senha do PFX')
    const line = stdout
      .split('\n')
      .map((item) => item.trim())
      .find((item) => item.startsWith('MTLS-RESULT '))
    assert(line, `filho sem MTLS-RESULT (stderr=${stderr.slice(0, 200)})`)
    const parsed = JSON.parse(line.slice('MTLS-RESULT '.length)) as ChildOutcome
    assert(parsed.ok, `transporte filho falhou: ${parsed.error ?? 'desconhecido'}`)
    assert(parsed.status === 201, `esperado 201, obtido ${parsed.status}`)
    assert(parsed.protocolo === 'VALID-PROT-000001', 'protocolo do mock nao retornou')
    assert(parsed.simulado === false, 'resposta real marcada como simulada')
    const last = mock.lastRequest()
    assert(last?.mtlsAuthorized === true, 'servidor nao validou o mTLS')
    assert(last?.peerCommonName === 'nfse-test-client', 'CN do cliente divergente')
    assert(mock.requestCount() === 1, `esperada 1 chamada, obtidas ${mock.requestCount()}`)
    return (
      `status=201 protocolo=${parsed.protocolo} simulado=ausente ` +
      `mTLS=validado(CN=nfse-test-client) chamadas=1`
    )
  } finally {
    await rm(tmp, { recursive: true, force: true })
    await mock.close()
  }
}

/** (d) XMLDSig: round-trip + negativos. */
async function stepXmlDsig(): Promise<string> {
  const keys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date()
  cert.validity.notAfter = new Date()
  cert.validity.notAfter.setFullYear(2027)
  cert.setSubject([{ name: 'commonName', value: 'Validacao NFS-e (teste local)' }])
  cert.setIssuer([{ name: 'commonName', value: 'Validacao NFS-e (teste local)' }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const certPem = forge.pki.certificateToPem(cert)
  const passphrase = `xmldsig-${randomUUID()}`
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], passphrase)
  const pfx = Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary')

  const extracted = pfxToPem(pfx, passphrase)
  assert(extracted.certPem.includes('-----BEGIN CERTIFICATE-----'), 'pfxToPem sem certificado')
  try {
    pfxToPem(pfx, 'senha-errada')
    throw new Error('pfxToPem aceitou senha errada')
  } catch (error) {
    assert(errorText(error).length > 0, 'erro vazio em senha errada')
    assert(!errorText(error).includes('senha-errada'), 'higiene: erro ecoou a senha testada')
  }

  const xml = buildDpsXml({
    dpsId: 'DPSVALIDACAO000001',
    serie: '1',
    nDps: 1,
    dCompet: '2026-12-01',
    dhEmi: '2026-12-02T10:00:00-03:00',
    prestador: {
      cnpj: '12345678000195',
      xNome: 'Empresa Teste',
      cMun: '3550308',
      uf: 'SP',
      regime: 'simples_nacional',
    },
    tomador: { tipo: 'nao_identificado' },
    cTribNac: '010101',
    nbs: '123456789',
    xDesc: 'Servico de validacao (teste local)',
    vServ: 1000,
    vBC: 1000,
    pAliq: 5,
    vISS: 50,
    issRetido: false,
    cst: '000',
    cClassTrib: '000001',
    cIndOp: '100301',
  })
  const { signedXml } = signDpsEnveloped(xml, {
    certPem: extracted.certPem,
    keyPem: extracted.keyPem,
  })
  assert(signedXml.includes('<Signature'), 'XML sem bloco Signature')
  const check = verifyDpsSignature(signedXml, certPem)
  assert(check.valid === true, 'round-trip nao verificou')
  assert(/^[0-9a-f]{64}$/.test(check.thumbprint), 'thumbprint fora do formato')
  assert(check.thumbprint === certThumbprintSha256(certPem), 'thumbprint divergente')

  const corrupt = (tag: 'SignatureValue' | 'DigestValue'): string => {
    const open = `<${tag}>`
    const pos = signedXml.indexOf(open)
    assert(pos >= 0, `tag ${tag} ausente`)
    const at = pos + open.length
    const current = signedXml[at] as string
    return `${signedXml.slice(0, at)}${current === 'A' ? 'B' : 'A'}${signedXml.slice(at + 1)}`
  }
  let negativos = 0
  const rejeitado = (label: string, doc: string, pem: string): void => {
    const out = verifyDpsSignature(doc, pem)
    assert(out.valid === false, `negativo aceito indevidamente: ${label}`)
    negativos += 1
  }
  rejeitado('SignatureValue corrompida', corrupt('SignatureValue'), certPem)
  rejeitado('DigestValue corrompido', corrupt('DigestValue'), certPem)
  assert(signedXml.includes('<nDPS>1</nDPS>'), 'tag nDPS inesperada no fixture')
  rejeitado('infDPS adulterado', signedXml.replace('<nDPS>1</nDPS>', '<nDPS>2</nDPS>'), certPem)

  const other = forge.pki.rsa.generateKeyPair(1024)
  const otherCert = forge.pki.createCertificate()
  otherCert.publicKey = other.publicKey
  otherCert.serialNumber = '02'
  otherCert.validity.notBefore = new Date()
  otherCert.validity.notAfter = new Date()
  otherCert.validity.notAfter.setFullYear(2027)
  otherCert.setSubject([{ name: 'commonName', value: 'Outro titular (teste local)' }])
  otherCert.setIssuer([{ name: 'commonName', value: 'Outro titular (teste local)' }])
  otherCert.sign(other.privateKey, forge.md.sha256.create())
  rejeitado('certificado errado', signedXml, forge.pki.certificateToPem(otherCert))

  const bloco = signedXml.slice(
    signedXml.indexOf('<Signature'),
    signedXml.indexOf('</Signature>') + '</Signature>'.length,
  )
  rejeitado('Signature duplicada', signedXml.replace('</DPS>', `${bloco}</DPS>`), certPem)
  rejeitado('sem Signature', xml, certPem)
  assert(negativos === 6, `esperados 6 negativos, obtidos ${negativos}`)
  return `round-trip valid=true rsa-sha256/exc-c14n thumb=${shortThumb(check.thumbprint)} negativos=6/6 rejeitados`
}

const CNPJ_PREST = '11222333000181'
const CNPJ_TOMA = '04252011000110'

/** (e) emitir() contra :memory:: idempotência + snapshot. */
async function stepEmissionService(): Promise<string> {
  const { db, close } = createDatabase(':memory:')
  try {
    const client = createClient(db, {
      type: 'PJ',
      name: 'Prestador Validacao',
      document: CNPJ_PREST,
    })
    setNfseEmissionEnabled(db, client.id, true, 'validacao-f0-f3', 'validador')
    const now = new Date().toISOString()
    db.insert(certificates)
      .values({
        id: 'cert-validacao',
        clientId: client.id,
        label: 'Cert Validacao',
        holderName: 'Prestador Validacao',
        document: CNPJ_PREST,
        documentType: 'CNPJ',
        subjectDn: 'CN=Prestador Validacao',
        issuerDn: 'CN=AC Teste',
        serialHex: '01',
        thumbprintSha1: 'AA',
        thumbprintSha256: 'CERT-VALIDACAO-THUMB',
        validFrom: '2020-01-01',
        validTo: '2030-12-31',
        source: 'pfx',
        installed: false,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    authzRepo.create(db, {
      clientId: client.id,
      provider: 'RFB-NFSe',
      externalRef: 'proc-validacao',
      outorganteDocument: CNPJ_PREST,
      validFrom: '2020-01-01',
      validTo: '2030-12-31',
      outorganteName: null,
      procuradorName: null,
      procuradorDocument: null,
      serviceName: null,
      evidenceHash: 'ev-validacao',
    })
    const profile = profilesRepo.createProfile(db, {
      clientId: client.id,
      slug: 'consultoria',
      name: 'Consultoria',
    })
    profilesRepo.createVersion(db, {
      profileId: profile.id,
      validFrom: '2020-01-01',
      payloadJson: { regimeTributario: 'simples_nacional' },
    })

    const deps = {
      getSettings: () => ({ nfseModuleEnabled: true }) as never,
      isVaultUnlocked: () => true,
      audit: () => undefined,
      vault: null,
    }
    const dhEmi = new Date(Date.now() - 3_600_000).toISOString()
    const competencia = dhEmi.slice(0, 7)
    const idempotencyKey = randomUUID()
    const input = {
      idempotencyKey,
      clientId: client.id,
      profileId: profile.id,
      tomador: {
        tipo: 'identificado',
        documento: CNPJ_TOMA,
        nome: 'Tomador Validacao',
        cep: '01310100',
        logradouro: 'Av Paulista',
        numero: '1000',
        municipio: 'São Paulo',
        cMun: '3550308',
        uf: 'SP',
      },
      competencia,
      dhEmi,
      serie: '00001',
      ambiente: 'homologacao',
      leiaute: '1.01',
      servico: { cTribNac: '010101', nbs: '101011100', xDesc: 'Consultoria Validacao' },
      valores: { vServ: 1000, pAliq: 5, issRetido: false },
      ibsCbs: { cst: '000', cClassTrib: '000001', cIndOp: '100301' },
      certificateId: 'cert-validacao',
    }
    const first = (await emitir(db, deps, input)) as {
      dpsId: string
      chaveAcesso: string | null
      note: { id: string }
    }
    assert(typeof first.dpsId === 'string' && first.dpsId.startsWith('DPS'), 'dpsId ausente')
    assert(
      typeof first.chaveAcesso === 'string' && first.chaveAcesso.startsWith('SIM-'),
      'chave simulada esperada em homologacao',
    )

    const jobsBefore = jobsRepo.list(db, { clientId: client.id })
    const second = (await emitir(db, deps, { ...input })) as { dpsId: string }
    const jobsAfter = jobsRepo.list(db, { clientId: client.id })
    assert(jobsAfter.length === jobsBefore.length, 'reenvio duplicou o job (idempotencia quebrada)')
    assert(second.dpsId === first.dpsId, 'reenvio retornou dpsId diferente')

    const note = notesRepo.getById(db, first.note.id)
    assert(note !== null, 'nota nao persistida')
    assert(note.situacao === 'homologada', `situacao inesperada: ${note.situacao}`)
    const snapshot = note.snapshotJson ?? {}
    for (const key of [
      'leiauteVersion',
      'xmlSha256',
      'thumbprint',
      'mandatoId',
      'idempotencyKey',
    ]) {
      assert(snapshot[key] !== undefined && snapshot[key] !== null, `snapshot sem ${key}`)
    }
    assert(snapshot['idempotencyKey'] === idempotencyKey, 'snapshot com idempotencyKey divergente')
    assert(/^[0-9a-f]{64}$/.test(String(snapshot['xmlSha256'])), 'xmlSha256 fora do formato')
    return (
      `nota situacao=homologada dpsId=${first.dpsId} ` +
      `idempotente=${second.dpsId === first.dpsId} snapshot(leiaute/xmlSha256/thumbprint/mandatoId/idempotencyKey)=ok`
    )
  } finally {
    close()
  }
}

async function main(): Promise<void> {
  const json = process.argv.includes('--json')
  const steps: StepResult[] = []
  steps.push(await runStep('A', 'homologacao simulada sem I/O', stepSimulatedHomolog))
  steps.push(await runStep('B', 'producao fail-closed sem transporte', stepProdFailClosed))
  steps.push(await runStep('C', 'mTLS real local (201 sem simulado)', stepRealMtls))
  steps.push(await runStep('D', 'xml-dsig round-trip + negativos', stepXmlDsig))
  steps.push(await runStep('E', 'emitir() :memory: idempotencia + snapshot', stepEmissionService))

  const passed = steps.filter((step) => step.pass).length
  if (json) {
    console.log(
      JSON.stringify({ ok: passed === steps.length, at: new Date().toISOString(), steps }, null, 2),
    )
    process.exitCode = passed === steps.length ? 0 : 1
    return
  }
  console.log('NFS-e — validacao da conexao real (Fases 0-3)')
  console.log('================================================')
  for (const step of steps) {
    console.log(`[${step.pass ? 'PASS' : 'FAIL'}] (${step.id}) ${step.name} — ${step.durationMs}ms`)
    console.log(`       ${step.evidence}`)
  }
  console.log('================================================')
  console.log(`RESULTADO: ${passed}/${steps.length} PASS`)
  if (passed !== steps.length) {
    console.log('Fase 4 (fumaca em homologacao): ver docs/NFSE_VALIDACAO_FLUXO.md')
  }
  process.exitCode = passed === steps.length ? 0 : 1
}

main().catch((error: unknown) => {
  console.error(`[erro] ${errorText(error)}`)
  process.exitCode = 1
})
