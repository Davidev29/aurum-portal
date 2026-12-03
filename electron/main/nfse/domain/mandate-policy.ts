import { AppError } from '../../errors'
import type { AppDatabase } from '../../db/database'
import { listByClient } from '../../db/repositories/nfse-authorizations'
import { onlyDigits } from '@shared/validation'

/** Fail-closed: sem mandato vigente, sem emissão. Leitura a cada chamada (sem cache >60s). */
export function resolveMandate(
  db: AppDatabase,
  input: { clientId: string; certificateId: string; dhEmi: string; clientDocument?: string | null },
): { id: string; externalRef: string; evidenceHash: string | null } {
  if (!input.certificateId) throw new AppError('FORBIDDEN', 'Certificado obrigatorio')
  const auths = listByClient(db, input.clientId)
  const ref = input.dhEmi.slice(0, 10)
  const valid = auths.filter((a) => {
    if (a.provider !== 'RFB-NFSe' && a.provider !== 'SEFIN-NACIONAL') return false
    if (a.validFrom && ref < a.validFrom.slice(0, 10)) return false
    if (a.validTo && ref > a.validTo.slice(0, 10)) return false
    if (input.clientDocument && a.outorganteDocument) {
      if (onlyDigits(a.outorganteDocument) !== onlyDigits(input.clientDocument)) return false
    }
    return true
  })
  if (valid.length === 0) {
    throw new AppError('FORBIDDEN', 'MANDATO_VENCIDO: sem autorizacao vigente (RFB-NFSe)')
  }
  const chosen = valid.sort((a, b) =>
    String(b.validTo ?? '').localeCompare(String(a.validTo ?? '')),
  )[0]!
  return { id: chosen.id, externalRef: chosen.externalRef, evidenceHash: chosen.evidenceHash }
}
