import { createHash, createVerify, X509Certificate } from 'node:crypto'
import { DOMParser } from '@xmldom/xmldom'
import type {
  Attr as XmlAttr,
  Document as XmlDocument,
  Element as XmlElement,
  Node as XmlNode,
  ProcessingInstruction as XmlProcessingInstruction,
} from '@xmldom/xmldom'

/**
 * Segurança de XML no DF-e.
 *
 * 1. `assertSafeXml` recusa DOCTYPE/ENTITY antes de qualquer parse (billion
 *    laughs / expansão de entidade).
 * 2. `verifyNfeXmlSignature` confere a assinatura XMLDSig embutida na NF-e:
 *    digest do elemento referenciado, assinatura do SignedInfo com a chave
 *    pública do certificado, janela de validade e CNPJ do CN do certificado
 *    contra o emitente embutido na chave de acesso.
 *
 * A canonicalização é a C14N 1.0 inclusiva sem comentários, implementada aqui
 * sem dependência nova porque é o mesmo algoritmo usado pelo emissor ao
 * assinar (o SignedInfo/DigestValue só confere byte a byte com C14N).
 */

export type XmlSafety = { ok: true } | { ok: false; reason: 'doctype' | 'entity' }

export interface NfeSignatureResult {
  ok: boolean
  reason?: string
  /** CNPJ do CN do certificado (vazio quando o CN não traz CNPJ). */
  signerCnpj?: string
}

const XMLDSIG_NS = 'http://www.w3.org/2000/09/xmldsig#'
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/'
const C14N_INCLUSIVE = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'

/** Elementos DF-e cujo Id pode ser alvo de uma assinatura. */
const SIGNED_ELEMENTS = new Set(['infnfe', 'infevento', 'infcte', 'infcteos', 'infmdfe', 'infgtve'])

const DIGEST_ALGORITHMS: Record<string, string> = {
  'http://www.w3.org/2000/09/xmldsig#sha1': 'sha1',
  'http://www.w3.org/2001/04/xmlenc#sha256': 'sha256',
}

const SIGNATURE_ALGORITHMS: Record<string, string> = {
  'http://www.w3.org/2000/09/xmldsig#rsa-sha1': 'sha1',
  'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256': 'sha256',
}

const SUPPORTED_TRANSFORMS = new Set([
  'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
  C14N_INCLUSIVE,
])

/**
 * Recusa DTD e entidades declaradas antes de qualquer parse. Mensagens curtas;
 * o `reason` distingue DOCTYPE de ENTITY para log/quarentena.
 */
export function assertSafeXml(xml: string): XmlSafety {
  if (/<!DOCTYPE/i.test(xml)) return { ok: false, reason: 'doctype' }
  if (/<!ENTITY/i.test(xml)) return { ok: false, reason: 'entity' }
  return { ok: true }
}

// ---------------------------------------------------------------------------
// C14N 1.0 inclusiva, sem comentários (subconjunto suficiente para DF-e).
// ---------------------------------------------------------------------------

function escapeText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#xD;')
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/"/g, '&quot;')
    .replace(/\t/g, '&#x9;')
    .replace(/\n/g, '&#xA;')
    .replace(/\r/g, '&#xD;')
}

/** Namespaces em escopo (declarações dos ancestrais inclusive). */
function inScopeNamespaces(element: XmlElement): Map<string, string> {
  const chain: XmlElement[] = []
  let node: XmlNode | null = element
  while (node && node.nodeType === 1) {
    chain.push(node as XmlElement)
    node = node.parentNode
  }
  const map = new Map<string, string>()
  for (let i = chain.length - 1; i >= 0; i--) {
    const el = chain[i]!
    for (let a = 0; a < el.attributes.length; a++) {
      const attr = el.attributes.item(a)
      if (!attr) continue
      if (attr.name === 'xmlns') map.set('', attr.value)
      else if (attr.prefix === 'xmlns' || attr.namespaceURI === XMLNS_NS) {
        map.set(attr.localName ?? attr.name, attr.value)
      }
    }
  }
  return map
}

function isNamespaceAttribute(attr: XmlAttr): boolean {
  return attr.name === 'xmlns' || attr.prefix === 'xmlns' || attr.namespaceURI === XMLNS_NS
}

function canonicalizeNode(
  node: XmlNode,
  renderedAncestorNamespaces: Map<string, string>,
  out: string[],
): void {
  // Comentários não entram na C14N sem comentários.
  if (node.nodeType === 8) return

  if (node.nodeType === 3 || node.nodeType === 4) {
    out.push(escapeText(node.nodeValue ?? ''))
    return
  }

  if (node.nodeType === 7) {
    const pi = node as XmlProcessingInstruction
    out.push(`<?${pi.target}${pi.data ? ` ${pi.data}` : ''}?>`)
    return
  }

  if (node.nodeType !== 1) return

  const el = node as XmlElement
  const rendered = new Map(renderedAncestorNamespaces)

  const nsToRender: Array<{ prefix: string; uri: string }> = []
  for (const [prefix, uri] of inScopeNamespaces(el)) {
    if (prefix === 'xml') continue
    if (rendered.get(prefix) === uri) continue
    // xmlns="" só é significativo para desdeclarar um default namespace que
    // um ancestral já renderizou; sem isso a declaração é supérflua.
    if (prefix === '' && uri === '' && !rendered.has('')) continue
    nsToRender.push({ prefix, uri })
    rendered.set(prefix, uri)
  }
  nsToRender.sort((a, b) => {
    if (a.prefix === b.prefix) return 0
    if (a.prefix === '') return -1
    if (b.prefix === '') return 1
    return a.prefix < b.prefix ? -1 : 1
  })

  const attrs: XmlAttr[] = []
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes.item(i)
    if (attr && !isNamespaceAttribute(attr)) attrs.push(attr)
  }
  // C14N: atributos ordenados por namespace URI e depois por local name.
  attrs.sort((a, b) => {
    const na = a.namespaceURI ?? ''
    const nb = b.namespaceURI ?? ''
    if (na !== nb) return na < nb ? -1 : 1
    const la = a.localName ?? a.name
    const lb = b.localName ?? b.name
    return la === lb ? 0 : la < lb ? -1 : 1
  })

  const qname = el.nodeName
  out.push('<', qname)
  for (const ns of nsToRender) {
    out.push(
      ns.prefix
        ? ` xmlns:${ns.prefix}="${escapeAttribute(ns.uri)}"`
        : ` xmlns="${escapeAttribute(ns.uri)}"`,
    )
  }
  for (const attr of attrs) out.push(` ${attr.name}="${escapeAttribute(attr.value)}"`)
  out.push('>')
  for (let child = el.firstChild; child; child = child.nextSibling) {
    canonicalizeNode(child, rendered, out)
  }
  out.push(`</${qname}>`)
}

/**
 * C14N 1.0 inclusiva de um elemento (subconjunto do documento): o contexto de
 * namespaces dos ancestrais entra como se o elemento fosse a raiz.
 * Exportada para os testes assinarem com o MESMO algoritmo da verificação.
 */
export function canonicalizeXmlElement(element: XmlElement): string {
  const out: string[] = []
  canonicalizeNode(element, new Map(), out)
  return out.join('')
}

// ---------------------------------------------------------------------------
// Assinatura XMLDSig
// ---------------------------------------------------------------------------

function byLocalName(root: XmlDocument | XmlElement, name: string): XmlElement[] {
  const target = name.toLowerCase()
  const list = root.getElementsByTagName('*')
  const out: XmlElement[] = []
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (!el) continue
    const local = (el.localName || el.nodeName.split(':').pop() || '').toLowerCase()
    if (local === target) out.push(el)
  }
  return out
}

function directChildren(el: XmlElement, name: string): XmlElement[] {
  const target = name.toLowerCase()
  const out: XmlElement[] = []
  for (let child = el.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue
    const node = child as XmlElement
    const local = (node.localName || node.nodeName.split(':').pop() || '').toLowerCase()
    if (local === target) out.push(node)
  }
  return out
}

function firstChild(el: XmlElement, name: string): XmlElement | null {
  return directChildren(el, name)[0] ?? null
}

function parseXmlDocument(xml: string): XmlDocument | null {
  try {
    const doc = new DOMParser().parseFromString(xml, 'text/xml')
    if (!doc || !doc.documentElement) return null
    if (doc.documentElement.nodeName === 'parsererror') return null
    if (doc.getElementsByTagName('parsererror').length) return null
    return doc
  } catch {
    return null
  }
}

function findElementById(doc: XmlDocument, id: string): XmlElement | null {
  const list = doc.getElementsByTagName('*')
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (!el) continue
    if (el.getAttribute('Id') === id || el.getAttribute('id') === id) return el
  }
  return null
}

/** Chave de acesso (44 dígitos) embutida no Id: NFe…, CTe…, ID<evento>… */
function chaveFromId(id: string): string | null {
  const digits = id.replace(/\D/g, '')
  return digits.length >= 44 ? digits.slice(-44) : null
}

/**
 * CNPJ do CN do certificado. CN típico ICP-Brasil: "RAZAO SOCIAL:12345678000199"
 * (também aceita o formato pontuado). Sem CNPJ no CN devolve null.
 */
export function cnpjFromCertificateCn(cn: string | null | undefined): string | null {
  if (!cn) return null
  const formatted = cn.match(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/)
  if (formatted) return formatted[0].replace(/\D/g, '')
  const plain = cn.match(/(?:^|\D)(\d{14})(?:\D|$)/)
  return plain?.[1] ?? null
}

function certificateCn(subject: string): string | null {
  const match = subject.match(/(?:^|\n)CN=([^\n]+)/)
  return match?.[1]?.trim() ?? null
}

function verifyOneSignature(doc: XmlDocument, signature: XmlElement): NfeSignatureResult {
  const signedInfo = firstChild(signature, 'SignedInfo')
  if (!signedInfo) return { ok: false, reason: 'signedinfo_ausente' }

  const canonMethod = firstChild(signedInfo, 'CanonicalizationMethod')?.getAttribute('Algorithm')
  if (canonMethod && canonMethod !== C14N_INCLUSIVE) {
    return { ok: false, reason: 'canonicalizacao_nao_suportada' }
  }

  const signatureMethod = firstChild(signedInfo, 'SignatureMethod')?.getAttribute('Algorithm') ?? ''
  const signatureHash = SIGNATURE_ALGORITHMS[signatureMethod]
  if (!signatureHash) return { ok: false, reason: 'algoritmo_assinatura_nao_suportado' }

  const references = directChildren(signedInfo, 'Reference')
  if (references.length === 0) return { ok: false, reason: 'referencia_ausente' }

  let chave: string | null = null
  for (const reference of references) {
    const uri = reference.getAttribute('URI') ?? ''
    if (!uri.startsWith('#') || uri.length < 2) return { ok: false, reason: 'referencia_invalida' }
    const id = uri.slice(1)
    const target = findElementById(doc, id)
    if (!target) return { ok: false, reason: 'referencia_invalida' }
    const local = (target.localName || target.nodeName.split(':').pop() || '').toLowerCase()
    if (!SIGNED_ELEMENTS.has(local)) return { ok: false, reason: 'referencia_invalida' }
    // O alvo assinado precisa ser o primeiro elemento desse tipo: senão o
    // parser poderia ler um infNFe/infEvento NÃO assinado anterior.
    if (byLocalName(doc, local)[0] !== target) return { ok: false, reason: 'referencia_ambigua' }

    // Transformações aceitas: enveloped (no-op no layout DF-e, onde a
    // Signature é irmã do infNFe/infEvento) e C14N inclusiva, aplicada por
    // canonicalizeXmlElement.
    for (const transform of directChildren(reference, 'Transform')) {
      const algorithm = transform.getAttribute('Algorithm') ?? ''
      if (!SUPPORTED_TRANSFORMS.has(algorithm)) {
        return { ok: false, reason: 'transformacao_nao_suportada' }
      }
    }

    const digestMethod = firstChild(reference, 'DigestMethod')?.getAttribute('Algorithm') ?? ''
    const digestHash = DIGEST_ALGORITHMS[digestMethod]
    if (!digestHash) return { ok: false, reason: 'algoritmo_digest_nao_suportado' }

    const digestValue = (firstChild(reference, 'DigestValue')?.textContent ?? '').replace(
      /\s+/g,
      '',
    )
    const calculated = createHash(digestHash)
      .update(canonicalizeXmlElement(target), 'utf8')
      .digest('base64')
    if (!digestValue || calculated !== digestValue) {
      return { ok: false, reason: 'digest_divergente' }
    }
    chave ??= chaveFromId(id)
  }

  const signedInfoC14n = canonicalizeXmlElement(signedInfo)
  const signatureValue = (firstChild(signature, 'SignatureValue')?.textContent ?? '').replace(
    /\s+/g,
    '',
  )
  if (!signatureValue) return { ok: false, reason: 'assinatura_ausente' }
  const signatureBytes = Buffer.from(signatureValue, 'base64')

  const certElements = byLocalName(signature, 'X509Certificate')
  if (certElements.length === 0) return { ok: false, reason: 'certificado_ausente' }

  let certificate: X509Certificate | null = null
  for (const certElement of certElements) {
    try {
      const der = Buffer.from((certElement.textContent ?? '').replace(/\s+/g, ''), 'base64')
      const candidate = new X509Certificate(der)
      const verifier = createVerify(signatureHash)
      verifier.update(signedInfoC14n, 'utf8')
      if (!verifier.verify(candidate.publicKey, signatureBytes)) continue
      certificate = candidate
      break
    } catch {
      // Certificado ilegível/chave incompatível: tenta o próximo.
    }
  }
  if (!certificate) return { ok: false, reason: 'assinatura_invalida' }

  const now = Date.now()
  const validFrom = Date.parse(certificate.validFrom)
  const validTo = Date.parse(certificate.validTo)
  if (
    !Number.isFinite(validFrom) ||
    !Number.isFinite(validTo) ||
    now < validFrom ||
    now > validTo
  ) {
    return { ok: false, reason: 'certificado_fora_da_validade' }
  }

  // CN sem CNPJ (ex.: certificado de PF sem e-CNPJ): a assinatura criptográfica
  // vale, mas NÃO inventamos um CNPJ. Com CNPJ no CN ele precisa bater com o
  // emitente embutido na chave (posições 6–20).
  const signerCnpj = cnpjFromCertificateCn(certificateCn(certificate.subject)) ?? ''
  if (signerCnpj) {
    if (!chave) return { ok: false, reason: 'chave_ausente' }
    if (chave.slice(6, 20) !== signerCnpj) {
      return { ok: false, reason: 'certificado_cnpj_divergente' }
    }
  }

  return { ok: true, signerCnpj }
}

/**
 * Verifica a(s) assinatura(s) XMLDSig de uma NF-e/DF-e completo.
 *
 * Suporta RSA-SHA1 (padrão NF-e) e RSA-SHA256, C14N 1.0 inclusiva e digest
 * SHA-1/SHA-256. A cadeia ICP-Brasil NÃO é validada (o certificado embutido é
 * a âncora): confere-se a assinatura, a janela de validade e o CNPJ do CN.
 */
export function verifyNfeXmlSignature(xml: string): NfeSignatureResult {
  const safety = assertSafeXml(xml)
  if (!safety.ok) {
    return {
      ok: false,
      reason: safety.reason === 'doctype' ? 'xml_com_doctype' : 'xml_com_entity',
    }
  }
  const doc = parseXmlDocument(xml)
  if (!doc) return { ok: false, reason: 'xml_invalido' }

  const allSignatures = byLocalName(doc, 'Signature')
  if (allSignatures.length === 0) return { ok: false, reason: 'assinatura_ausente' }
  const signatures = allSignatures.filter((el) => el.namespaceURI === XMLDSIG_NS)
  if (signatures.length === 0) return { ok: false, reason: 'assinatura_namespace_invalido' }

  let signerCnpj: string | undefined
  for (const signature of signatures) {
    const result = verifyOneSignature(doc, signature)
    if (!result.ok) return result
    if (signerCnpj === undefined) signerCnpj = result.signerCnpj
  }
  return { ok: true, signerCnpj: signerCnpj ?? '' }
}
