/**
 * Propriedade de documentos DF-e por empresa — fonte única.
 *
 * Regra do produto (isolamento por empresa):
 * - uma empresa "possui" o CNPJ/CPF do seu cadastro (`clients.document`);
 * - certificados só entram no conjunto por VÍNCULO EXPLÍCITO
 *   (`certificate_clients` ou o vínculo legado `certificates.client_id`) e,
 *   para cliente PJ, apenas quando o CNPJ do certificado é o mesmo do cliente
 *   ou de matriz/filial (mesma raiz-8) — vínculo explícito de matriz/filial;
 * - `<autXML>` NÃO dá propriedade: é permissão de acesso ao XML, não é polo
 *   do documento;
 * - a mesma raiz-8 de um certificado NÃO vinculado também não dá propriedade.
 *
 * Documentos recebidos por um certificado são atribuídos à empresa dona de um
 * dos polos (emitente/destinatário/tomador/remetente/expedidor/recebedor),
 * nunca à empresa do certificado que fez a consulta só por ele ter consultado.
 */
import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { certificateClients, certificates, clients } from '../db/schema'
import { certificateCnpjOf } from './dfe-transport'

export function onlyCnpjDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

export interface DfeCompanyOwnership {
  /** CNPJ/CPF exato do cadastro do cliente -> companyId (prioridade máxima). */
  byDocument: Map<string, string>
  /** CNPJ do cadastro ou de certificado explicitamente vinculado -> companyId. */
  byCnpj: Map<string, string>
  /** companyId -> CNPJs que a empresa pode considerar seus. */
  byCompany: Map<string, Set<string>>
  /** companyId -> CNPJs de certificados explicitamente vinculados. */
  certCnpjsByCompany: Map<string, Set<string>>
}

function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>()
  set.add(value)
  map.set(key, set)
}

/**
 * Carrega o mapa de propriedade da base. Barato por chamada (poucas empresas e
 * certificados), pensado para ser reutilizado durante uma ronda/sync.
 */
export function loadDfeCompanyOwnership(db: AppDatabase): DfeCompanyOwnership {
  const byDocument = new Map<string, string>()
  const byCnpj = new Map<string, string>()
  const byCompany = new Map<string, Set<string>>()
  const certCnpjsByCompany = new Map<string, Set<string>>()

  const clientRows = db.select({ id: clients.id, document: clients.document }).from(clients).all()
  const documentByClient = new Map<string, string>()
  for (const row of clientRows) {
    const d = onlyCnpjDigits(row.document)
    documentByClient.set(row.id, d)
    if (!d) continue
    byDocument.set(d, row.id)
    addToSet(byCompany, row.id, d)
    if (!byCnpj.has(d)) byCnpj.set(d, row.id)
  }

  const links: Array<{
    clientId: string | null
    document: string | null
    subjectDn: string | null
  }> = []
  try {
    links.push(
      ...db
        .select({
          clientId: certificateClients.clientId,
          document: certificates.document,
          subjectDn: certificates.subjectDn,
        })
        .from(certificateClients)
        .innerJoin(certificates, eq(certificates.id, certificateClients.certificateId))
        .all(),
    )
  } catch {
    // Tabela de vínculos indisponível: segue com o vínculo legado abaixo.
  }
  try {
    links.push(
      ...db
        .select({
          clientId: certificates.clientId,
          document: certificates.document,
          subjectDn: certificates.subjectDn,
        })
        .from(certificates)
        .all(),
    )
  } catch {
    // Tabela de certificados indisponível: o cadastro do cliente já basta.
  }

  // Ordem determinística quando o mesmo certificado está vinculado a mais de
  // uma empresa (matriz/filial): o CNPJ exato do cadastro vence depois em
  // `byDocument`; aqui só evitamos depender da ordem do banco.
  links.sort((a, b) => (a.clientId ?? '').localeCompare(b.clientId ?? ''))
  for (const link of links) {
    if (!link.clientId) continue
    const certCnpj = certificateCnpjOf(link)
    if (certCnpj.length !== 14) continue
    const clientDoc = documentByClient.get(link.clientId) ?? ''
    // Vínculo explícito só autoriza o próprio CNPJ ou matriz/filial (raiz-8).
    // Cliente sem CNPJ (ex.: sócio PF) é autorizado pelo vínculo em si.
    if (
      clientDoc.length === 14 &&
      certCnpj !== clientDoc &&
      certCnpj.slice(0, 8) !== clientDoc.slice(0, 8)
    ) {
      continue
    }
    addToSet(byCompany, link.clientId, certCnpj)
    addToSet(certCnpjsByCompany, link.clientId, certCnpj)
    if (!byCnpj.has(certCnpj)) byCnpj.set(certCnpj, link.clientId)
  }

  return { byDocument, byCnpj, byCompany, certCnpjsByCompany }
}

/** A empresa pode considerar este CNPJ/CPF como seu (cadastro ou vínculo explícito)? */
export function companyOwnsCnpj(
  ownership: DfeCompanyOwnership,
  companyId: string,
  cnpj: string | null | undefined,
): boolean {
  const d = onlyCnpjDigits(cnpj)
  if (!d) return false
  return ownership.byCompany.get(companyId)?.has(d) ?? false
}

/**
 * Empresa dona de um documento a partir dos polos. Preferência:
 * 1) a empresa da consulta, se ela é dona de algum polo (nunca reatribui o
 *    documento da própria empresa para outra);
 * 2) CNPJ exato do cadastro de algum polo, na ordem fornecida;
 * 3) CNPJ de certificado explicitamente vinculado a alguma empresa.
 * Sem dono cadastrado, retorna null (não arquivar sob quem consultou).
 */
export function resolveDfeOwnerCompanyId(
  ownership: DfeCompanyOwnership,
  parties: Array<string | null | undefined>,
  preferredCompanyId?: string,
): string | null {
  const digits = parties.map(onlyCnpjDigits).filter((d) => d.length === 11 || d.length === 14)
  if (preferredCompanyId && digits.some((d) => companyOwnsCnpj(ownership, preferredCompanyId, d))) {
    return preferredCompanyId
  }
  for (const d of digits) {
    const exact = ownership.byDocument.get(d)
    if (exact) return exact
  }
  for (const d of digits) {
    const linked = ownership.byCnpj.get(d)
    if (linked) return linked
  }
  return null
}
