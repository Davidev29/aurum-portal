import forge from 'node-forge'

/**
 * Material de assinatura extraído de um PFX/P12 em memória.
 *
 * ATENÇÃO: este módulo é compartilhado com o DF-e (`dfe-manifestacao-client.ts`
 * usa `pfxToPem`). A parte de assinatura XMLDSig da emissão NFS-e foi removida
 * junto com o backend de emissão (ADR 0019) — não reintroduza código de emissão
 * aqui. NUNCA logar chave/senha/PFX a partir deste módulo (nem em erros).
 */
export interface PemMaterial {
  certPem: string
  keyPem: string
}

/**
 * Extrai certificado + chave privada de um PFX/P12 em memória (node-forge).
 * Não toca disco. A senha/material intermediário é limpo (best-effort) após o uso —
 * strings em JS são imutáveis, então a garantia é overwrite das referências
 * locais + `fill(0)` nos Buffers intermediários, nunca log.
 */
export function pfxToPem(pfx: Buffer, password: string): PemMaterial {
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
