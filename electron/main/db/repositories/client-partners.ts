import { eq, inArray, isNull } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { ClientPartner, ClientPartnerInput } from '../../../../shared/types'
import { isValidCPF, onlyDigits } from '../../../../shared/validation'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { clientPartners, clients, certificates, type ClientPartnerRow } from '../schema'
import { createClient, findClientByDocument } from './clients'
import { getCertificateRow, linkClientToCertificate } from './certificates'

function mapPartner(db: AppDatabase, row: ClientPartnerRow): ClientPartner {
  const company = db.select().from(clients).where(eq(clients.id, row.companyId)).get()
  const partner = db.select().from(clients).where(eq(clients.id, row.partnerId)).get()
  const certificate = row.certificateId
    ? db.select().from(certificates).where(eq(certificates.id, row.certificateId)).get()
    : null
  return {
    id: row.id,
    companyId: row.companyId,
    companyName: company?.name ?? '',
    partnerId: row.partnerId,
    partnerName: partner?.name ?? '',
    document: partner?.document ?? '',
    certificateId: row.certificateId,
    certificateLabel: certificate?.label ?? null,
    status: row.unlinkedAt ? 'unlinked' : 'active',
    unlinkedAt: row.unlinkedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Sócios cadastrados. Sem `companyId` devolve todos os vínculos da instalação.
 * Por padrão só vínculos ativos; `includeUnlinked` inclui o histórico de
 * sócios desvinculados (flag visível no modal da empresa).
 */
export function listPartners(
  db: AppDatabase,
  companyId?: string,
  options?: { includeUnlinked?: boolean },
): ClientPartner[] {
  const rows = companyId
    ? db.select().from(clientPartners).where(eq(clientPartners.companyId, companyId)).all()
    : db.select().from(clientPartners).all()
  return rows
    .filter((row) => options?.includeUnlinked || !row.unlinkedAt)
    .map((row) => mapPartner(db, row))
    .sort((a, b) => a.partnerName.localeCompare(b.partnerName, 'pt-BR'))
}

/** IDs dos clientes PF que são sócio ATIVO de alguém — usado para ocultá-los da lista principal. */
export function listPartnerClientIds(db: AppDatabase): string[] {
  return [
    ...new Set(
      db
        .select({ partnerId: clientPartners.partnerId })
        .from(clientPartners)
        .where(isNull(clientPartners.unlinkedAt))
        .all()
        .map((row) => row.partnerId),
    ),
  ]
}

export function findPartnerByDocument(db: AppDatabase, document: string): ClientPartner | null {
  const digits = onlyDigits(document)
  if (digits.length !== 11) return null
  const client = findClientByDocument(db, digits)
  if (!client) return null
  const row = db.select().from(clientPartners).where(eq(clientPartners.partnerId, client.id)).get()
  return row ? mapPartner(db, row) : null
}

export function findPartnerByClientId(db: AppDatabase, clientId: string): ClientPartner | null {
  const row = db.select().from(clientPartners).where(eq(clientPartners.partnerId, clientId)).get()
  return row ? mapPartner(db, row) : null
}

export interface LinkPartnerResult {
  partner: ClientPartner
  createdClient: boolean
}

/**
 * Vincula um CPF como sócio de uma PJ.
 *
 * - Reaproveita o cliente PF pelo CPF; se não existir, cria com nome do
 *   certificado A1 escolhido (ou o nome digitado pelo operador).
 * - O cliente PF passa a ser ocultado da listagem principal (ver `listClients`).
 * - Com certificado existente, registra o A1 no vínculo e o vincula também à
 *   empresa — é o que faz o "importar depois pelo mesmo CPF" casar com a PJ.
 */
export function linkPartner(db: AppDatabase, input: ClientPartnerInput): LinkPartnerResult {
  const company = db.select().from(clients).where(eq(clients.id, input.companyId)).get()
  if (!company) throw new AppError('NOT_FOUND', 'Empresa nao encontrada')
  if (company.type !== 'PJ') {
    throw new AppError('VALIDATION', 'Sócio só pode ser vinculado a uma empresa (CNPJ)')
  }

  const document = onlyDigits(input.document)
  if (document.length !== 11 || !isValidCPF(document)) {
    throw new AppError('VALIDATION', 'CPF do sócio invalido')
  }
  if (!input.consent) {
    throw new AppError('FORBIDDEN', 'Consentimento obrigatorio para vincular o sócio')
  }

  let holderName = input.name?.trim() ?? ''
  let certificateId: string | null = input.certificateId?.trim() || null
  if (certificateId) {
    const certificate = getCertificateRow(db, certificateId)
    if (certificate.documentType !== 'CPF' || onlyDigits(certificate.document ?? '') !== document) {
      throw new AppError(
        'VALIDATION',
        'O certificado selecionado nao pertence ao CPF informado para o sócio',
      )
    }
    holderName = holderName || certificate.holderName
    certificateId = certificate.id
  }
  if (!holderName) holderName = `Sócio ${document}`

  let client = findClientByDocument(db, document)
  // Um CPF pode ser sócio de várias empresas ao mesmo tempo. Na mesma empresa:
  // vínculo ativo é duplicidade; vínculo desvinculado é reativado (histórico).
  const sameCompany = client
    ? db
        .select()
        .from(clientPartners)
        .where(eq(clientPartners.partnerId, client.id))
        .all()
        .find((row) => row.companyId === company.id)
    : undefined
  if (sameCompany && !sameCompany.unlinkedAt) {
    throw new AppError('CONFLICT', 'Este CPF já é sócio desta empresa')
  }

  let createdClient = false
  if (!client) {
    client = createClient(db, {
      type: 'PF',
      name: holderName,
      document,
      consent: true,
    })
    createdClient = true
  }

  const now = new Date().toISOString()
  if (sameCompany) {
    db.update(clientPartners)
      .set({
        unlinkedAt: null,
        certificateId: certificateId ?? sameCompany.certificateId,
        updatedAt: now,
      })
      .where(eq(clientPartners.id, sameCompany.id))
      .run()
    if (certificateId) {
      linkClientToCertificate(db, certificateId, company.id, true)
      linkClientToCertificate(db, certificateId, client.id, true)
    }
    const reactivated = db
      .select()
      .from(clientPartners)
      .where(eq(clientPartners.id, sameCompany.id))
      .get()
    return { partner: mapPartner(db, reactivated!), createdClient }
  }

  const row: ClientPartnerRow = {
    id: randomUUID(),
    companyId: company.id,
    partnerId: client.id,
    certificateId,
    unlinkedAt: null,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(clientPartners).values(row).run()

  if (certificateId) {
    // O A1 do sócio passa a atender a empresa — vínculo explícito e auditável,
    // com o mesmo consentimento registrado no cadastro do sócio.
    linkClientToCertificate(db, certificateId, company.id, true)
    linkClientToCertificate(db, certificateId, client.id, true)
  }

  return { partner: mapPartner(db, row), createdClient }
}

/**
 * Desvincula sem apagar: marca `unlinked_at` e o vínculo vira histórico da
 * empresa (sócio desvinculado). A pasta dentro da empresa é mantida.
 */
export function unlinkPartner(db: AppDatabase, id: string): ClientPartner {
  const current = db.select().from(clientPartners).where(eq(clientPartners.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Vínculo de sócio nao encontrado')
  if (current.unlinkedAt) return mapPartner(db, current)
  const now = new Date().toISOString()
  db.update(clientPartners)
    .set({ unlinkedAt: now, updatedAt: now })
    .where(eq(clientPartners.id, id))
    .run()
  const updated = db.select().from(clientPartners).where(eq(clientPartners.id, id)).get()
  return mapPartner(db, updated!)
}

/**
 * Registra o A1 recém-importado no vínculo do sócio com o mesmo CPF.
 * Sempre atualiza para o certificado mais recente — a coluna "Sócios" e o
 * modal refletem o titular ativo da cadeia de renovação.
 */
export function attachCertificateToPartner(
  db: AppDatabase,
  document: string | null,
  certificateId: string,
): boolean {
  const digits = onlyDigits(document ?? '')
  if (digits.length !== 11) return false
  const client = findClientByDocument(db, digits)
  if (!client) return false
  const rows = db
    .select()
    .from(clientPartners)
    .where(eq(clientPartners.partnerId, client.id))
    .all()
    .filter((row) => !row.unlinkedAt)
  if (rows.length === 0) return false
  const now = new Date().toISOString()
  db.update(clientPartners)
    .set({ certificateId, updatedAt: now })
    .where(
      inArray(
        clientPartners.id,
        rows.map((row) => row.id),
      ),
    )
    .run()
  return true
}
