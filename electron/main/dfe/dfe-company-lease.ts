/**
 * Lease em processo por EMPRESA no módulo DF-e.
 *
 * O mesmo certificado A1 não pode ser usado por duas lanes ao mesmo tempo
 * (scan de chaves no SIGA × download no portal): a SEFAZ limita sessões por
 * contribuinte e dois logins simultâneos derrubam a sessão um do outro.
 *
 * O lease é curto e renovável, com TTL: se o processo travar, o TTL libera a
 * empresa em vez de bloquear para sempre. Ele NÃO substitui o lock durável da
 * fila (locked_until no banco) para recuperação após crash.
 */

const DEFAULT_TTL_MS = 5 * 60_000

const leases = new Map<string, number>()

export interface CompanyLeaseOptions {
  nowMs?: number
  ttlMs?: number
}

export function acquireCompanyLease(companyId: string, options: CompanyLeaseOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now()
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  const current = leases.get(companyId)
  if (current !== undefined && current > nowMs) return false
  leases.set(companyId, nowMs + ttlMs)
  return true
}

export function renewCompanyLease(companyId: string, options: CompanyLeaseOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now()
  const current = leases.get(companyId)
  if (current === undefined || current <= nowMs) return false
  leases.set(companyId, nowMs + (options.ttlMs ?? DEFAULT_TTL_MS))
  return true
}

export function releaseCompanyLease(companyId: string): void {
  leases.delete(companyId)
}

export function isCompanyLeaseActive(companyId: string, nowMs: number = Date.now()): boolean {
  const current = leases.get(companyId)
  return current !== undefined && current > nowMs
}

/**
 * Executa `fn` segurando o lease da empresa; devolve `null` quando outra lane
 * já é dona do lease (nunca espera, nunca duplica uso do certificado).
 * O lease é sempre liberado, inclusive em erro.
 */
export async function withCompanyLease<T>(
  companyId: string,
  fn: () => Promise<T>,
  options: CompanyLeaseOptions = {},
): Promise<T | null> {
  if (!acquireCompanyLease(companyId, options)) return null
  try {
    return await fn()
  } finally {
    releaseCompanyLease(companyId)
  }
}
