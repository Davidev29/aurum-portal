import { createHash } from 'node:crypto'
import forge from 'node-forge'
import { SignedXml } from 'xml-crypto'
import { DOMParser } from '@xmldom/xmldom'
import { select, select1 } from 'xpath'

/**
 * Assinatura XMLDSig enveloped do DPS (Fase 1 — caminho real).
 *
 * Perfil criptográfico (SEFIN / padrão documentos fiscais):
 * - enveloped-signature + digest SHA-256
 * - assinatura RSA-SHA256 (`rsa-sha256`)
 * - canonicalização exclusiva sem comentários (`exc-c14n`) na SignedInfo e na referência
 * - referência ao `Id` do `infDPS`; `<Signature>` inserida como irmã após o
 *   `infDPS` (mesmo layout NFe: `<DPS><infDPS/><Signature/></DPS>`)
 *
 * NUNCA logar chave/senha/PFX a partir deste módulo (nem em erros).
 */

export const DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#'
const RSA_SHA256 = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#'
const ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature'
const DIGEST_SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256'

export interface DpsPemMaterial {
  certPem: string
  keyPem: string
}

/**
 * Extrai certificado + chave privada de um PFX/P12 em memória (node-forge).
 * Não toca disco. A senha/material intermediário é limpo (best-effort) após o uso —
 * strings em JS são imutáveis, então a garantia é overwrite das referências
 * locais + `fill(0)` nos Buffers intermediários, nunca log.
 */
export function pfxToPem(pfx: Buffer, password: string): DpsPemMaterial {
  if (!Buffer.isBuffer(pfx) || pfx.length === 0) throw new Error('Arquivo PFX vazio')
  if (typeof password !== 'string') throw new Error('Senha do PFX invalida')
  const pfxCopy = Buffer.from(pfx)
  let pwd: string | null = password
  try {
    let p12: forge.pkcs12.Pkcs12Pfx
    try {
      const asn1 = forge.asn1.fromDer(forge.util.createBuffer(pfxCopy.toString('binary')))
      p12 = forge.pkcs12.pkcs12FromAsn1(asn1, pwd ?? '')
    } catch {
      throw new Error('Senha do PFX incorreta ou arquivo corrompido')
    }

    const certBagOid = forge.pki.oids.certBag as string
    const shroudedOid = forge.pki.oids.pkcs8ShroudedKeyBag as string
    const keyBagOid = forge.pki.oids.keyBag as string
    const pkcs8Oid = forge.pki.oids.pkcs8KeyBag as string

    const keyBags = [
      ...((p12.getBags({ bagType: shroudedOid })[shroudedOid] ?? []) as forge.pkcs12.Bag[]),
      ...((p12.getBags({ bagType: keyBagOid })[keyBagOid] ?? []) as forge.pkcs12.Bag[]),
      ...((p12.getBags({ bagType: pkcs8Oid })[pkcs8Oid] ?? []) as forge.pkcs12.Bag[]),
    ]
    const privateKey = (keyBags[0]?.key ?? null) as forge.pki.rsa.PrivateKey | null
    if (!privateKey) throw new Error('O PFX nao contem uma chave privada RSA utilizavel')

    const certBags = (p12.getBags({ bagType: certBagOid })[certBagOid] ?? []) as forge.pkcs12.Bag[]
    const certificates = certBags.map((bag) => bag.cert).filter(Boolean) as forge.pki.Certificate[]
    if (certificates.length === 0) throw new Error('O PFX nao contem certificados')

    // Certificado assinante = o que casa com a chave privada (módulo RSA).
    const subject =
      certificates.find(
        (cert) => (cert.publicKey as forge.pki.rsa.PublicKey)?.n?.compareTo(privateKey.n) === 0,
      ) ??
      certificates.find((cert) => !isCa(cert)) ??
      certificates[0]
    if (!subject) throw new Error('Nao foi possivel associar o certificado a chave privada')

    return {
      certPem: forge.pki.certificateToPem(subject),
      keyPem: forge.pki.privateKeyToPem(privateKey),
    }
  } finally {
    pfxCopy.fill(0)
    pwd = null
  }
}

function isCa(cert: forge.pki.Certificate): boolean {
  try {
    return (cert.getExtension('basicConstraints') as unknown as { cA?: boolean })?.cA === true
  } catch {
    return false
  }
}

/** Extrai o Id do `<infDPS Id="...">`. */
export function extractInfDpsId(xml: string): string {
  const match = /<infDPS\b[^>]*\bId="([^"]+)"/.exec(xml)
  const id = match?.[1]
  if (!id) throw new Error('XML DPS sem infDPS com atributo Id')
  return id
}

/**
 * Assina o DPS (enveloped). Retorna o XML com bloco `<Signature>` auditável.
 * Falha fechada: qualquer problema lança (nunca devolve XML "assinado" falso).
 */
export function signDpsEnveloped(
  xml: string,
  opts: { certPem: string; keyPem: string },
): { signedXml: string } {
  if (!xml || !xml.includes('<infDPS')) throw new Error('XML DPS invalido para assinatura')
  if (!opts?.certPem || !opts?.keyPem) throw new Error('Material de assinatura incompleto')
  const id = extractInfDpsId(xml)
  try {
    // NOTA: não passar `idAttribute: 'Id'` — o default do xml-crypto já inclui
    // ['Id','ID','id'] e passar 'Id' de novo duplica a lista, fazendo a
    // verificação rejeitar o documento (falso "duplicate ID").
    const signer = new SignedXml()
    signer.privateKey = opts.keyPem
    signer.publicCert = opts.certPem
    signer.signatureAlgorithm = RSA_SHA256
    signer.canonicalizationAlgorithm = EXC_C14N
    signer.addReference({
      xpath: "//*[local-name(.)='infDPS']",
      transforms: [ENVELOPED, EXC_C14N],
      digestAlgorithm: DIGEST_SHA256,
      uri: `#${id}`,
    })
    signer.computeSignature(xml, {
      location: { reference: "//*[local-name(.)='infDPS']", action: 'after' },
    })
    const signedXml = signer.getSignedXml()
    if (!signedXml.includes('<Signature') || !signedXml.includes('<SignatureValue')) {
      throw new Error('Assinatura invalida (sem bloco Signature)')
    }
    return { signedXml }
  } catch (error) {
    if (error instanceof Error && /infDPS|invalido|incompleto|Signature/.test(error.message)) {
      throw error
    }
    throw new Error('Falha ao assinar DPS (XMLDSig)', { cause: error })
  }
}

function certPemToDer(certPem: string): Buffer {
  const body = certPem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) throw new Error('Certificado PEM invalido')
  return Buffer.from(body, 'base64')
}

/** Thumbprint SHA-256 (hex minúsculo, 64 chars) do certificado. */
export function certThumbprintSha256(certPem: string): string {
  return createHash('sha256').update(certPemToDer(certPem)).digest('hex')
}

/**
 * Verifica a assinatura enveloped contra o certificado informado.
 * Retorna `{ valid: false }` (sem lançar) para: ausência de Signature,
 * múltiplas Signatures, digest divergente ou SignatureValue inválido.
 * Lança apenas para certificado PEM malformado (erro do chamador).
 */
export function verifyDpsSignature(
  signedXml: string,
  certPem: string,
): { valid: boolean; thumbprint: string } {
  const thumbprint = certThumbprintSha256(certPem)
  try {
    if (!signedXml || !signedXml.includes('<Signature')) return { valid: false, thumbprint }
    const doc = new DOMParser().parseFromString(signedXml, 'text/xml')
    const nodes = select(`//*[local-name(.)='Signature' and namespace-uri(.)='${DSIG_NS}']`, doc)
    const list = (Array.isArray(nodes) ? nodes : [nodes]).filter(
      (n): n is Node => typeof n === 'object' && n !== null,
    )
    // Fail-closed anti-wrapping: exatamente 1 Signature.
    if (list.length !== 1 || !list[0]) return { valid: false, thumbprint }
    const verifier = new SignedXml({ publicCert: certPem })
    verifier.loadSignature(list[0])
    const valid = verifier.checkSignature(signedXml) === true
    return { valid, thumbprint }
  } catch {
    return { valid: false, thumbprint }
  }
}

/** Localiza o nó `<Signature>` (uso interno/testes). Retorna null se ausente. */
export function findSignatureNode(signedXml: string): Node | null {
  try {
    const doc = new DOMParser().parseFromString(signedXml, 'text/xml')
    const node = select1(`//*[local-name(.)='Signature' and namespace-uri(.)='${DSIG_NS}']`, doc)
    return typeof node === 'object' && node !== null ? node : null
  } catch {
    return null
  }
}
