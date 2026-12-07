import { eq } from 'drizzle-orm'
import { createMtlsFetch } from '../nfse/infrastructure/mtls-transport'
import {
  getCertificateRow,
  listCertificates,
  listCertificatesForClient,
} from '../db/repositories/certificates'
import type { VaultService } from '../vault/service'
import type { AppDatabase } from '../db/database'
import { clients } from '../db/schema'

function asVaultService(vault: unknown): VaultService | null {
  if (!vault || typeof vault !== 'object') return null
  const candidate = vault as Partial<VaultService>
  if (typeof candidate.openPfx !== 'function') return null
  if (typeof candidate.openPfxPassword !== 'function') return null
  return candidate as VaultService
}

export function resolveDfeTransport(
  db: AppDatabase,
  vault: unknown,
  companyId: string,
): { fetchImpl: typeof fetch; certificateId: string } | undefined {
  const v = asVaultService(vault)
  if (!v) return undefined

  let certs: ReturnType<typeof listCertificatesForClient> = []
  try {
    certs = listCertificatesForClient(db, companyId)
  } catch {
    certs = []
  }

  // Fallback inteligente: se o e-CNPJ está no cofre com o mesmo CNPJ (ou raiz 8 dígitos matriz/filial)
  // da empresa mas ainda não foi vinculado manualmente em certificate_clients, inclui como candidato.
  try {
    const clientRow = db.select().from(clients).where(eq(clients.id, companyId)).get()
    const cnpjDigits = (clientRow?.document ?? '').replace(/\D/g, '')
    if (cnpjDigits.length === 14) {
      const seenIds = new Set(certs.map((c) => c.id))
      const allCnpjCerts = listCertificates(db, { documentType: 'CNPJ', status: 'all' })
      for (const cert of allCnpjCerts) {
        if (seenIds.has(cert.id)) continue
        const certDoc = (cert.document ?? '').replace(/\D/g, '')
        if (
          certDoc === cnpjDigits ||
          (certDoc.length === 14 && certDoc.slice(0, 8) === cnpjDigits.slice(0, 8))
        ) {
          certs.push(cert)
          seenIds.add(cert.id)
        }
      }
    }
  } catch {
    // continua com os certificados diretamente vinculados
  }

  for (const c of certs ?? []) {
    if (!c?.id) continue
    let row
    try {
      row = getCertificateRow(db, c.id)
    } catch {
      continue
    }
    if (!row?.pfxEnc || !row?.pfxPasswordEnc) continue
    let pfx: Buffer | undefined
    let passphrase: string | undefined
    try {
      pfx = v.openPfx(row.id, row.pfxEnc)
      passphrase = v.openPfxPassword(row.id, row.pfxPasswordEnc)
    } catch {
      try {
        pfx?.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }
    if (!pfx || pfx.length === 0 || !passphrase) {
      try {
        pfx?.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }
    try {
      const fetchImpl = createMtlsFetch({ pfx, passphrase })
      return { fetchImpl, certificateId: row.id }
    } catch {
      try {
        pfx.fill(0)
      } catch {
        /* best-effort */
      }
      continue
    }
  }
  return undefined
}
