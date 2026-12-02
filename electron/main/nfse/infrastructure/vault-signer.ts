import { createHash } from 'node:crypto'
import type { VaultService } from '../../vault/service'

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
