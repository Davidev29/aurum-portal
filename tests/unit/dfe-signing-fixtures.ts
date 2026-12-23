import { createHash, createSign } from 'node:crypto'
import forge from 'node-forge'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import type { Document as XmlDocument, Element as XmlElement } from '@xmldom/xmldom'
import { canonicalizeXmlElement } from '../../electron/main/dfe/dfe-xml-security'
import { dvEsperadoChave } from '../../electron/main/dfe/dfe-chave'

/**
 * Fixtures de assinatura XMLDSig para os testes DF-e.
 *
 * Gera certificado autoassinado (validade curta, CN com o CNPJ) e assina um
 * elemento DF-e com a MESMA C14N usada pela verificação de produção. Materiais
 * são cacheados por CNPJ: gerar RSA é caro e cada arquivo de teste roda em um
 * worker próprio.
 */

export interface SigningMaterial {
  privateKeyPem: string
  certificateBase64: string
}

const materiais = new Map<string, SigningMaterial>()

export function materialAssinatura(cnpj: string | null): SigningMaterial {
  const cacheKey = cnpj ?? 'sem-cnpj'
  const cacheado = materiais.get(cacheKey)
  if (cacheado) return cacheado
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 60_000)
  cert.validity.notAfter = new Date(Date.now() + 60 * 60_000)
  const subject = [
    { name: 'commonName', value: cnpj ? `EMPRESA TESTE LTDA:${cnpj}` : 'AUTORIDADE TESTE' },
    { name: 'countryName', value: 'BR' },
  ]
  cert.setSubject(subject)
  cert.setIssuer(subject)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const material: SigningMaterial = {
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certificateBase64: forge.pki
      .certificateToPem(cert)
      .replace(/-----[^-]+-----/g, '')
      .replace(/\s+/g, ''),
  }
  materiais.set(cacheKey, material)
  return material
}

/** Chave de 44 dígitos completando a base de 43 com o DV módulo-11. */
export function chaveComDv(base43: string): string {
  const base = (base43 ?? '').replace(/\D/g, '')
  if (base.length !== 43) {
    throw new Error(`base da chave precisa ter 43 dígitos (recebido ${base.length})`)
  }
  return `${base}${dvEsperadoChave(base)}`
}

function byLocalName(root: XmlDocument | XmlElement, name: string): XmlElement[] {
  const alvo = name.toLowerCase()
  const list = root.getElementsByTagName('*')
  const out: XmlElement[] = []
  for (let i = 0; i < list.length; i++) {
    const el = list.item(i)
    if (!el) continue
    if ((el.localName || el.nodeName.split(':').pop() || '').toLowerCase() === alvo) out.push(el)
  }
  return out
}

export interface AssinarDfeOptions {
  material?: SigningMaterial
  /** Elemento assinado (default infNFe). */
  elemento?: 'infNFe' | 'infEvento'
  /** Qual ocorrência assinar: 0 = primeira (evento), 1 = retEvento. */
  ocorrencia?: number
  hash?: 'sha1' | 'sha256'
}

let sequenciaPlaceholder = 0

/**
 * Assina a N-ésima ocorrência do elemento e insere a `<Signature>` como irmã
 * (layout DF-e), assinando o SignedInfo já no contexto de namespaces final.
 */
export function assinarElementoDfe(xml: string, options: AssinarDfeOptions = {}): string {
  const material = options.material ?? materialAssinatura(null)
  const elemento = options.elemento ?? 'infNFe'
  const ocorrencia = options.ocorrencia ?? 0
  const hash = options.hash ?? 'sha1'
  const digestAlgorithm =
    hash === 'sha1'
      ? 'http://www.w3.org/2000/09/xmldsig#sha1'
      : 'http://www.w3.org/2001/04/xmlenc#sha256'
  const signatureAlgorithm =
    hash === 'sha1'
      ? 'http://www.w3.org/2000/09/xmldsig#rsa-sha1'
      : 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'

  const doc = new DOMParser().parseFromString(xml, 'text/xml')
  const alvos = byLocalName(doc, elemento)
  const alvo = alvos[ocorrencia]
  if (!alvo) throw new Error(`fixture sem ${elemento}[${ocorrencia}]`)
  const id = alvo.getAttribute('Id') ?? ''
  if (!id) throw new Error(`fixture sem Id em ${elemento}[${ocorrencia}]`)
  const digest = createHash(hash).update(canonicalizeXmlElement(alvo), 'utf8').digest('base64')
  const placeholder = `__ASSINATURA_PENDENTE_${Date.now()}_${sequenciaPlaceholder++}__`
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
    `<SignatureValue>${placeholder}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${material.certificateBase64}</X509Certificate></X509Data></KeyInfo>` +
    `</Signature>`

  const closeTag = new RegExp(`</(?:\\w+:)?${elemento}>`, 'gi')
  let vistos = 0
  let inserirEm = -1
  for (let m = closeTag.exec(xml); m; m = closeTag.exec(xml)) {
    if (vistos === ocorrencia) {
      inserirEm = m.index + m[0].length
      break
    }
    vistos += 1
  }
  if (inserirEm < 0) throw new Error(`fixture sem fechamento de ${elemento}[${ocorrencia}]`)
  const comAssinatura = xml.slice(0, inserirEm) + signatureXml + xml.slice(inserirEm)

  const assinadoDoc = new DOMParser().parseFromString(comAssinatura, 'text/xml')
  const signatureValueEl = byLocalName(assinadoDoc, 'SignatureValue').find(
    (el) => el.textContent === placeholder,
  )
  if (!signatureValueEl) throw new Error('placeholder de SignatureValue não encontrado')
  const signatureEl = signatureValueEl.parentNode as XmlElement
  const signedInfo = byLocalName(signatureEl, 'SignedInfo')[0]
  if (!signedInfo) throw new Error('SignedInfo ausente na assinatura inserida')
  const signer = createSign(hash)
  signer.update(canonicalizeXmlElement(signedInfo), 'utf8')
  signatureValueEl.textContent = signer.sign(material.privateKeyPem, 'base64')
  return new XMLSerializer().serializeToString(assinadoDoc)
}
