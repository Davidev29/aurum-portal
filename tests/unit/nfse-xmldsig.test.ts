import { createHash } from 'node:crypto'
import forge from 'node-forge'
import { describe, expect, it } from 'vitest'
import { generateMasterKey } from '../../electron/main/vault/crypto'
import { VaultService } from '../../electron/main/vault/service'
import { buildDpsXml } from '../../electron/main/nfse/infrastructure/dps-builder'
import { signDpsXml, buildVaultSigner } from '../../electron/main/nfse/infrastructure/vault-signer'
import {
  certThumbprintSha256,
  pfxToPem,
  signDpsEnveloped,
  verifyDpsSignature,
} from '../../electron/main/nfse/infrastructure/xml-dsig'

// Senha FICTÍCIA gerada para o teste — nunca commitada, nunca reutilizada fora daqui.
const TEST_PFX_PASSWORD = 'senha-ficticia-xmldsig-teste-5813'

function makeTestPfx(): { pfx: Buffer; certPem: string } {
  const keys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date()
  cert.validity.notAfter = new Date()
  cert.validity.notAfter.setFullYear(2027)
  cert.setSubject([{ name: 'commonName', value: 'Empresa Teste Ficticia LTDA' }])
  cert.setIssuer([{ name: 'commonName', value: 'Empresa Teste Ficticia LTDA' }])
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], TEST_PFX_PASSWORD, {
    algorithm: '3des',
  })
  const pfx = Buffer.from(forge.asn1.toDer(p12Asn1).getBytes(), 'binary')
  return { pfx, certPem: forge.pki.certificateToPem(cert) }
}

function makeDpsXml(id = 'DPS230440021234567800019500001000000000000001'): string {
  return buildDpsXml({
    dpsId: id,
    serie: '1',
    nDps: 1,
    dCompet: '2026-12-01',
    dhEmi: '2026-12-02T10:00:00-03:00',
    prestador: {
      cnpj: '12345678000195',
      im: null,
      xNome: 'Empresa Teste',
      cMun: '3550308',
      uf: 'SP',
      regime: 'simples_nacional',
    },
    tomador: { tipo: 'nao_identificado' },
    cTribNac: '010101',
    cTribMun: null,
    nbs: '123456789',
    xDesc: 'Servico de teste',
    vServ: 1000,
    vBC: 1000,
    pAliq: 5,
    vISS: 50,
    issRetido: false,
    cst: '000',
    cClassTrib: '000001',
    cIndOp: '100301',
  })
}

/** Corrompe exatamente 1 byte dentro da tag indicada (mantém XML parseável). */
function corruptOneByte(xml: string, tag: 'SignatureValue' | 'DigestValue'): string {
  const open = `<${tag}>`
  const start = xml.indexOf(open)
  if (start < 0) throw new Error(`tag ${tag} ausente`)
  const pos = start + open.length
  const current = xml[pos] as string
  const replacement = current === 'A' ? 'B' : 'A'
  return xml.slice(0, pos) + replacement + xml.slice(pos + 1)
}

describe('nfse xmldsig — caminho real (Fase 1)', () => {
  it('pfxToPem extrai cert+chave em memoria; senha errada falha sem vazar segredo', () => {
    const { pfx } = makeTestPfx()
    const pem = pfxToPem(pfx, TEST_PFX_PASSWORD)
    expect(pem.certPem).toContain('-----BEGIN CERTIFICATE-----')
    expect(pem.keyPem).toContain('PRIVATE KEY')
    expect(() => pfxToPem(pfx, 'senha-errada')).toThrow()
    try {
      pfxToPem(pfx, 'senha-errada')
      expect.unreachable()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      expect(message).not.toContain('senha-errada')
      expect(message).not.toContain(TEST_PFX_PASSWORD)
    }
  })

  it('round-trip: assina DPS e verifica OK (RSA-SHA256, exc-c14n, ref ao Id)', () => {
    const { pfx, certPem } = makeTestPfx()
    const xml = makeDpsXml()
    const { certPem: extracted, keyPem } = pfxToPem(pfx, TEST_PFX_PASSWORD)
    const { signedXml } = signDpsEnveloped(xml, { certPem: extracted, keyPem })

    expect(signedXml).toContain('<Signature')
    expect(signedXml).toContain('http://www.w3.org/2001/04/xmldsig-more#rsa-sha256')
    expect(signedXml).toContain('http://www.w3.org/2001/10/xml-exc-c14n#')
    expect(signedXml).toContain('http://www.w3.org/2001/04/xmlenc#sha256')
    expect(signedXml).toContain('URI="#DPS230440021234567800019500001000000000000001"')
    expect(signedXml).toContain('<X509Certificate>')

    const result = verifyDpsSignature(signedXml, certPem)
    expect(result.valid).toBe(true)
    expect(result.thumbprint).toMatch(/^[0-9a-f]{64}$/)
    // Thumbprint = SHA-256 do DER do certificado.
    expect(result.thumbprint).toBe(certThumbprintSha256(certPem))
    const der = Buffer.from(certPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
    expect(result.thumbprint).toBe(createHash('sha256').update(der).digest('hex'))
  })

  it('NEGATIVO: 1 byte corrompido na SignatureValue ou DigestValue invalida', () => {
    const { pfx, certPem } = makeTestPfx()
    const { certPem: extracted, keyPem } = pfxToPem(pfx, TEST_PFX_PASSWORD)
    const { signedXml } = signDpsEnveloped(makeDpsXml(), { certPem: extracted, keyPem })

    expect(verifyDpsSignature(corruptOneByte(signedXml, 'SignatureValue'), certPem).valid).toBe(
      false,
    )
    expect(verifyDpsSignature(corruptOneByte(signedXml, 'DigestValue'), certPem).valid).toBe(false)
  })

  it('NEGATIVO: conteudo do infDPS adulterado invalida a assinatura', () => {
    const { pfx, certPem } = makeTestPfx()
    const { certPem: extracted, keyPem } = pfxToPem(pfx, TEST_PFX_PASSWORD)
    const { signedXml } = signDpsEnveloped(makeDpsXml(), { certPem: extracted, keyPem })
    const tampered = signedXml.replace('<nDPS>1</nDPS>', '<nDPS>2</nDPS>')
    expect(tampered).not.toBe(signedXml)
    expect(verifyDpsSignature(tampered, certPem).valid).toBe(false)
  })

  it('NEGATIVO: XML sem Signature ou com Signature duplicada falha fechado', () => {
    const { certPem } = makeTestPfx()
    expect(verifyDpsSignature(makeDpsXml(), certPem).valid).toBe(false)
    const { pfx } = makeTestPfx()
    const { certPem: extracted, keyPem } = pfxToPem(pfx, TEST_PFX_PASSWORD)
    const { signedXml } = signDpsEnveloped(makeDpsXml(), { certPem: extracted, keyPem })
    const signatureBlock = signedXml.slice(
      signedXml.indexOf('<Signature'),
      signedXml.indexOf('</Signature>') + '</Signature>'.length,
    )
    const doubled = signedXml.replace('</DPS>', `${signatureBlock}</DPS>`)
    expect(verifyDpsSignature(doubled, certPem).valid).toBe(false)
  })

  it('buildVaultSigner: assina via cofre real e pluga no hook de signDpsXml', async () => {
    const { pfx } = makeTestPfx()
    const vault = new VaultService(generateMasterKey())
    const sealed = vault.sealPfx('cert-teste', pfx, TEST_PFX_PASSWORD)
    const signer = buildVaultSigner(vault, {
      certificateId: 'cert-teste',
      pfxEnc: sealed.pfxEnc,
      passwordEnc: sealed.passwordEnc,
    })
    const xml = makeDpsXml()
    const out = await signer(xml)
    expect(out.signedXml).toContain('<Signature')
    expect(out.thumbprint).toMatch(/^[0-9a-f]{64}$/)

    // Plugado no hook existente: algoritmo real (não simulado).
    const viaHook = await signDpsXml(vault, 'cert-teste', xml, { signer, ambiente: 'homologacao' })
    expect(viaHook.algorithm).toBe('RSA-SHA256')
    expect(viaHook.thumbprint).toBe(out.thumbprint)
    expect(viaHook.signedXml).toContain('<Signature')
    expect(viaHook.signedXml).not.toContain('SIMULADA')
  })

  it('buildVaultSigner fail-closed sem cofre ou sem certificado', async () => {
    const { pfx } = makeTestPfx()
    const vault = new VaultService(generateMasterKey())
    const sealed = vault.sealPfx('cert-teste', pfx, TEST_PFX_PASSWORD)
    const xml = makeDpsXml()
    await expect(
      buildVaultSigner(null, {
        certificateId: 'cert-teste',
        pfxEnc: sealed.pfxEnc,
        passwordEnc: sealed.passwordEnc,
      })(xml),
    ).rejects.toThrow()
    await expect(
      buildVaultSigner(vault, { certificateId: '', pfxEnc: '', passwordEnc: '' })(xml),
    ).rejects.toThrow()
  })
})
