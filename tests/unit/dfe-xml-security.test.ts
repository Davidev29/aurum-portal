import { createHash, createSign } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import forge from 'node-forge'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { beforeAll, describe, expect, it } from 'vitest'
import { parseProcNFe } from '../../electron/main/dfe/dfe-parser'
import { extractZipEntries } from '../../electron/main/dfe/dfe-saida-ingest'
import {
  assertSafeXml,
  canonicalizeXmlElement,
  cnpjFromCertificateCn,
  verifyDfeXmlSignature,
  verifyNfeXmlSignature,
} from '../../electron/main/dfe/dfe-xml-security'

/**
 * Segurança XML do DF-e: assinatura XMLDSig da NF-e (digest + RSA) e recusa de
 * DOCTYPE/ENTITY antes do parse. A C14N usada no teste é a MESMA exportada pelo
 * módulo de produção.
 */

const CNPJ_EMISSOR = '11222333000181'
const CNPJ_OUTRO = '99887766000155'

interface SigningMaterial {
  privateKeyPem: string
  certificateBase64: string
}

let material: SigningMaterial
let materialOutroCnpj: SigningMaterial

function gerarMaterial(cnpj: string | null): SigningMaterial {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 60_000)
  cert.validity.notAfter = new Date(Date.now() + 60 * 60_000)
  const subject = [
    {
      name: 'commonName',
      value: cnpj ? `EMPRESA TESTE LTDA:${cnpj}` : 'AUTORIDADE TESTE',
    },
    { name: 'countryName', value: 'BR' },
  ]
  cert.setSubject(subject)
  cert.setIssuer(subject)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const certPem = forge.pki.certificateToPem(cert)
  return {
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certificateBase64: certPem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''),
  }
}

beforeAll(() => {
  material = gerarMaterial(CNPJ_EMISSOR)
  materialOutroCnpj = gerarMaterial(CNPJ_OUTRO)
})

function chaveNFe(emitenteCnpj: string): string {
  const chave = `35` + `2612` + emitenteCnpj + `55` + `001` + `000000501` + `1` + `00000010` + `0`
  expect(chave).toHaveLength(44)
  return chave
}

function nfeXml(chave: string, emitenteCnpj: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe><infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>35</cUF><mod>55</mod><nNF>501</nNF></ide>` +
    `<emit><CNPJ>${emitenteCnpj}</CNPJ><xNome>EMPRESA TESTE LTDA</xNome></emit>` +
    `<dest><CNPJ>44555666000177</CNPJ></dest>` +
    `<total><ICMSTot><vNF>100.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe>` +
    `</nfeProc>`
  )
}

function firstByLocalName(root: XmlDocument | XmlElement, name: string): XmlElement | null {
  const list = root.getElementsByTagName('*')
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (!el) continue
    if ((el.localName || el.nodeName.split(':').pop() || '').toLowerCase() === name.toLowerCase()) {
      return el
    }
  }
  return null
}

/**
 * Assina a NF-e como um emissor real: digest C14N do infNFe, SignedInfo C14N
 * assinado com RSA-SHA1 (ou SHA-256) e certificado embutido no KeyInfo.
 */
function assinarNFe(
  xml: string,
  signing: SigningMaterial,
  hash: 'sha1' | 'sha256' = 'sha1',
): string {
  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  const infNFe = firstByLocalName(doc, 'infNFe')
  if (!infNFe) throw new Error('infNFe ausente no fixture')
  const id = infNFe.getAttribute('Id') ?? ''
  const digestAlgorithm =
    hash === 'sha1'
      ? 'http://www.w3.org/2000/09/xmldsig#sha1'
      : 'http://www.w3.org/2001/04/xmlenc#sha256'
  const signatureAlgorithm =
    hash === 'sha1'
      ? 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
      : 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
  const digest = createHash(hash).update(canonicalizeXmlElement(infNFe), 'utf8').digest('base64')
  const signatureXml =
    `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">` +
    `<SignedInfo>` +
    `<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>` +
    `<SignatureMethod Algorithm="${signatureAlgorithm}"/>` +
    `<Reference URI="#${id}">` +
    `<Transforms>` +
    `<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/>` +
    `<Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>` +
    `</Transforms>` +
    `<DigestMethod Algorithm="${digestAlgorithm}"/>` +
    `<DigestValue>${digest}</DigestValue>` +
    `</Reference></SignedInfo>` +
    `<SignatureValue>${'A'.repeat(172)}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${signing.certificateBase64}</X509Certificate></X509Data></KeyInfo>` +
    `</Signature>`

  const closing = '</infNFe>'
  const at = xml.indexOf(closing)
  if (at < 0) throw new Error('infNFe sem fechamento no fixture')
  const withSignature =
    xml.slice(0, at + closing.length) + signatureXml + xml.slice(at + closing.length)

  const signedDoc = new DOMParser().parseFromString(withSignature, 'text/xml')
  const signedInfo = firstByLocalName(signedDoc, 'SignedInfo')
  if (!signedInfo) throw new Error('SignedInfo ausente no fixture')
  const signer = createSign(hash)
  signer.update(canonicalizeXmlElement(signedInfo), 'utf8')
  const signatureValue = signer.sign(signing.privateKeyPem, 'base64')
  const signatureValueEl = firstByLocalName(signedDoc, 'SignatureValue')
  if (!signatureValueEl) throw new Error('SignatureValue ausente no fixture')
  signatureValueEl.textContent = signatureValue
  return new XMLSerializer().serializeToString(signedDoc)
}

// ZIP mínimo com entrada deflate: o tamanho declarado no cabeçalho pode mentir.
const CRC_TABLE = (() => {
  const table: number[] = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table.push(c >>> 0)
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function zipDeflate(entries: Array<{ name: string; data: Buffer; declaredSize?: number }>): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const compressed = deflateRawSync(entry.data)
    const crc = crc32(entry.data)
    const declared = entry.declaredSize ?? entry.data.length
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(declared, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    chunks.push(local, nameBuf, compressed)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x800, 8)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(compressed.length, 20)
    cd.writeUInt32LE(declared, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)

    offset += local.length + nameBuf.length + compressed.length
  }
  const cdStart = offset
  const cdSize = central.reduce((acc, b) => acc + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(cdStart, 16)
  return Buffer.concat([...chunks, ...central, eocd])
}

describe('DF-e XMLDSig — assinatura da NF-e', () => {
  const chave = chaveNFe(CNPJ_EMISSOR)

  it('aceita NF-e assinada com RSA-SHA1 e CNPJ do certificado igual ao da chave', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    const res = verifyNfeXmlSignature(assinada)
    expect(res).toMatchObject({ ok: true, signerCnpj: CNPJ_EMISSOR })
  })

  it('aceita RSA-SHA256 (digest SHA-256)', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material, 'sha256')
    expect(verifyNfeXmlSignature(assinada).ok).toBe(true)
  })

  it('rejeita infNFe adulterado (digest divergente)', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    const adulterada = assinada.replace('<vNF>100.00</vNF>', '<vNF>999.99</vNF>')
    const res = verifyNfeXmlSignature(adulterada)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('digest_divergente')
  })

  it('rejeita SignatureValue adulterado', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    const adulterada = assinada.replace(
      /(<SignatureValue>)([A-Za-z0-9+/=]+)(<\/SignatureValue>)/,
      (_m, open: string, value: string, close: string) =>
        `${open}${value.startsWith('A') ? 'B' : 'A'}${value.slice(1)}${close}`,
    )
    const res = verifyNfeXmlSignature(adulterada)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('assinatura_invalida')
  })

  it('rejeita SignedInfo adulterado (assinatura não cobre o novo conteúdo)', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    // Espaço extra dentro do SignedInfo: muda a C14N mas não o digest do infNFe.
    const adulterada = assinada.replace('<SignedInfo>', '<SignedInfo> ')
    const res = verifyNfeXmlSignature(adulterada)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('assinatura_invalida')
  })

  it('rejeita certificado cujo CNPJ no CN diverge da chave', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), materialOutroCnpj)
    const res = verifyNfeXmlSignature(assinada)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('certificado_cnpj_divergente')
  })

  it('sem Signature no XML é assinatura ausente', () => {
    expect(verifyNfeXmlSignature(nfeXml(chave, CNPJ_EMISSOR)).reason).toBe('assinatura_ausente')
  })

  it('extrai CNPJ do CN (formatos com e sem pontuação) sem inventar quando ausente', () => {
    expect(cnpjFromCertificateCn('EMPRESA LTDA:11222333000181')).toBe(CNPJ_EMISSOR)
    expect(cnpjFromCertificateCn('EMPRESA LTDA:11.222.333/0001-81')).toBe(CNPJ_EMISSOR)
    expect(cnpjFromCertificateCn('FULANO DE TAL')).toBeNull()
  })

  it('certificado AUTOASSINADO é aceito: o certificado embutido é a âncora (cadeia ICP-Brasil não validada) — comportamento documentado', () => {
    // Todos os materiais deste arquivo são autoassinados (issuer == subject).
    // A verificação confere digest + RSA + validade + CNPJ do CN; NÃO valida a
    // cadeia ICP-Brasil nem revogação. Este teste fixa o comportamento atual.
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    expect(verifyNfeXmlSignature(assinada)).toMatchObject({ ok: true })
  })

  it('CN sem CNPJ: aceito por padrão (documentado), recusado quando o chamador exige CNPJ (importação local)', () => {
    const materialSemCnpj = gerarMaterial(null)
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), materialSemCnpj)
    // Comportamento legado da distribuição: assinatura criptográfica vale.
    expect(verifyDfeXmlSignature(assinada)).toMatchObject({ ok: true, signerCnpj: '' })
    // Importação local (A2): o certificado é a âncora, então exige CNPJ no CN.
    expect(verifyDfeXmlSignature(assinada, { exigirCnpjNoCertificado: true })).toMatchObject({
      ok: false,
      reason: 'certificado_sem_cnpj',
    })
  })

  it('múltiplas Signature com uma inválida: o XML inteiro é recusado', () => {
    const assinada = assinarNFe(nfeXml(chave, CNPJ_EMISSOR), material)
    const bogus =
      `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">` +
      `<SignedInfo>` +
      `<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>` +
      `<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"/>` +
      `<Reference URI="#NFe${chave}">` +
      `<Transforms><Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/></Transforms>` +
      `<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"/>` +
      `<DigestValue>AAAA</DigestValue>` +
      `</Reference></SignedInfo>` +
      `<SignatureValue>AAAA</SignatureValue>` +
      `</Signature>`
    const duas = assinada.replace('</NFe>', `${bogus}</NFe>`)
    const res = verifyNfeXmlSignature(duas)
    expect(res.ok).toBe(false)
    expect(res.reason).toBe('digest_divergente')
  })
})

describe('DF-e XMLDSig — C14N inclusiva', () => {
  it('expande elemento vazio, ordena atributos e herda namespace do ancestral', () => {
    const doc = new DOMParser().parseFromString('<a xmlns="urn:x" z="1" a="2"><b/></a>', 'text/xml')
    expect(canonicalizeXmlElement(doc.documentElement!)).toBe(
      '<a xmlns="urn:x" a="2" z="1"><b></b></a>',
    )
    const child = doc.documentElement!.firstChild as XmlElement
    expect(canonicalizeXmlElement(child)).toBe('<b xmlns="urn:x"></b>')
  })

  it('vetor conhecido do W3C (C14N 1.0 §3.3): ordem namespace→atributo e atributo por namespace URI', () => {
    // Entrada do exemplo §3.3 da REC (elemento e5, sem o DOCTYPE/default attr).
    const xml =
      `<e5 a:attr="out" b:attr="sorted" attr2="all" attr="I'm"\n` +
      `      xmlns:b="http://www.ietf.org"\n` +
      `      xmlns:a="http://www.w3.org"\n` +
      `      xmlns="http://example.org"/>`
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    const e5 = firstByLocalName(doc, 'e5')!
    // Forma canônica publicada no §3.3 da especificação.
    expect(canonicalizeXmlElement(e5)).toBe(
      `<e5 xmlns="http://example.org" xmlns:a="http://www.w3.org" xmlns:b="http://www.ietf.org" attr="I'm" attr2="all" b:attr="sorted" a:attr="out"></e5>`,
    )
  })

  it('vetor conhecido do W3C (C14N 1.0 §3.2): todo o whitespace de conteúdo é preservado', () => {
    const xml =
      '<doc>\n' +
      '   <clean>   </clean>\n' +
      '   <dirty>   A   B   </dirty>\n' +
      '   <mixed>\n' +
      '      A\n' +
      '      <clean>   </clean>\n' +
      '      B\n' +
      '      <dirty>   A   B   </dirty>\n' +
      '      C\n' +
      '   </mixed>\n' +
      '</doc>'
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    // No exemplo §3.2 a forma canônica é idêntica à entrada.
    expect(canonicalizeXmlElement(doc.documentElement!)).toBe(xml)
  })

  it('escapa tab/quebra de linha em atributo e CR em texto (C14N §2.3)', () => {
    // Referências de caractere não são normalizadas no atributo; literais
    // viram espaço. Na saída canônica: #x9/#xA em atributo e #xD em texto.
    const doc = new DOMParser().parseFromString('<a x="1&#9;2&#10;3">t&#13;x</a>', 'text/xml')
    expect(canonicalizeXmlElement(doc.documentElement!)).toBe('<a x="1&#x9;2&#xA;3">t&#xD;x</a>')
  })
})

describe('DF-e XML inseguro — DOCTYPE/ENTITY', () => {
  it('falha antes do parse e não expande entidade', () => {
    const chave = chaveNFe(CNPJ_EMISSOR)
    const bomb =
      `<?xml version="1.0"?>` +
      `<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>` +
      `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe>` +
      `<infNFe Id="NFe${chave}"><emit><CNPJ>${CNPJ_EMISSOR}</CNPJ>` +
      `<xNome>&lol2;</xNome></emit></infNFe></NFe></nfeProc>`
    expect(assertSafeXml(bomb)).toEqual({ ok: false, reason: 'doctype' })
    expect(assertSafeXml('<x><!ENTITY foo "bar"></x>')).toEqual({ ok: false, reason: 'entity' })
    expect(parseProcNFe(bomb)).toBeNull()
    expect(verifyNfeXmlSignature(bomb).ok).toBe(false)
  })

  it('recusa ENTITY declarada mesmo SEM DOCTYPE (antes do parse)', () => {
    const xml = '<a><!ENTITY x "y"></a>'
    expect(assertSafeXml(xml)).toEqual({ ok: false, reason: 'entity' })
    expect(verifyDfeXmlSignature(xml).reason).toBe('xml_com_entity')
  })
})

describe('DF-e ZIP — zip bomb', () => {
  it('ignora entrada cujo deflate real passa do teto e mantém as demais', () => {
    const zip = zipDeflate([
      { name: 'bomb.xml', data: Buffer.alloc(4096, 0x41), declaredSize: 32 },
      { name: 'ok.xml', data: Buffer.from('<x/>') },
    ])
    // Teto pequeno: o cabeçalho mente (32 bytes), o inflate real tem 4 KB.
    const entries = extractZipEntries(zip, 1024)
    expect(entries.map((entry) => entry.name)).toEqual(['ok.xml'])
  })
})
