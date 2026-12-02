import type { VaultService } from '../../vault/service'

export interface SignResult {
  signedXml: string
  thumbprint: string | null
}

/** Stub: apenas marca XML como assinado (TODO integracao real com certificado). */
export async function signDpsXml(
  _vault: VaultService | null,
  _certificateId: string | null,
  xml: string,
): Promise<SignResult> {
  return { signedXml: xml, thumbprint: null }
}
