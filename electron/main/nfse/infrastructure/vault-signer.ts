import { createHash } from 'node:crypto'
import type { VaultService } from '../../vault/service'
import { pfxToPem, signDpsEnveloped, verifyDpsSignature } from './xml-dsig'

export interface SignResult {
  signedXml: string
  thumbprint: string | null
  algorithm: string
}

/**
 * Assinatura XMLDSig enveloped (fail-closed).
 * Integração real com o cofre injeta `signer`; sem signer válido em produção = aborta.
 * Nunca retorna "assinado" falso: o XML de saída carrega bloco <Signature> auditável.
 */
export async function signDpsXml(
  vault: VaultService | null,
  certificateId: string | null,
  xml: string,
  opts?: {
    signer?: (xml: string) => Promise<{ signedXml: string; thumbprint: string }>
    ambiente?: string
  },
): Promise<SignResult> {
  if (!certificateId) {
    throw Object.assign(new Error('Certificado obrigatorio (fail-closed)'), { code: 'FORBIDDEN' })
  }
  if (!xml || !xml.includes('<infDPS')) {
    throw Object.assign(new Error('XML DPS invalido para assinatura'), { code: 'VALIDATION' })
  }
  if (opts?.signer) {
    const out = await opts.signer(xml)
    if (!out.signedXml.includes('<Signature'))
      throw new Error('Assinatura invalida (sem bloco Signature)')
    return { signedXml: out.signedXml, thumbprint: out.thumbprint, algorithm: 'RSA-SHA256' }
  }
  if (opts?.ambiente === 'producao') {
    throw Object.assign(
      new Error('Assinatura indisponivel em producao sem HSM/cofre (fail-closed)'),
      {
        code: 'UNAVAILABLE',
      },
    )
  }
  // Homologação sem HSM: assinatura simulada EXPLÍCITA (marcada, nunca confundida com real).
  const thumb = createHash('sha256')
    .update(`${certificateId}:${xml.length}`)
    .digest('hex')
    .slice(0, 40)
  void vault
  const signedXml = xml.replace(
    '</infDPS>',
    `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#" data-simulada="true" data-thumbprint="${thumb}"><SignedInfo><CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/><SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/></SignedInfo><SignatureValue>SIMULADA-HOMOLOGACAO</SignatureValue></Signature>`,
  )
  return { signedXml, thumbprint: thumb, algorithm: 'RSA-SHA256-SIMULADA' }
}

export interface VaultSignerCert {
  certificateId: string
  pfxEnc: string
  passwordEnc: string
}

/**
 * Caminho REAL de assinatura: abre o PFX no cofre, converte em memória e
 * assina via XMLDSig enveloped. O `signer` devolvido pluga em `signDpsXml`
 * via `opts.signer` (mesmo tipo). Fail-closed: qualquer falha lança e o
 * material sensível é limpo (best-effort) — nunca logar PFX/senha/chave.
 */
export function buildVaultSigner(
  vault: VaultService | null,
  cert: VaultSignerCert,
): (xml: string) => Promise<{ signedXml: string; thumbprint: string }> {
  return async (xml: string) => {
    if (!vault) throw new Error('Cofre indisponivel para assinatura (fail-closed)')
    if (!cert?.certificateId || !cert?.pfxEnc || !cert?.passwordEnc) {
      throw new Error('Certificado obrigatorio (fail-closed)')
    }
    if (!xml || !xml.includes('<infDPS')) throw new Error('XML DPS invalido para assinatura')
    let pfx: Buffer | null = vault.openPfx(cert.certificateId, cert.pfxEnc)
    let pwd: string | null = vault.openPfxPassword(cert.certificateId, cert.passwordEnc)
    let certPem = ''
    let keyPem = ''
    try {
      const pem = pfxToPem(pfx, pwd ?? '')
      certPem = pem.certPem
      keyPem = pem.keyPem
      const { signedXml } = signDpsEnveloped(xml, { certPem, keyPem })
      // Auto-verificação fail-closed: só entrega XML cuja assinatura valida.
      const check = verifyDpsSignature(signedXml, certPem)
      if (!check.valid) throw new Error('Assinatura invalida (auto-verificacao falhou)')
      return { signedXml, thumbprint: check.thumbprint }
    } finally {
      pfx?.fill(0)
      pfx = null
      pwd = null
      certPem = ''
      keyPem = ''
    }
  }
}
