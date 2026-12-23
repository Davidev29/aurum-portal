import type { AppDatabase } from '../db/database'
import { adquirir, estado, liberar, renovar } from './repositories/dfe-leases'

/**
 * Lease por EMPRESA no módulo DF-e, agora só uma fachada do lease DURÁVEL
 * (`dfe_leases`, dimensão `empresa`).
 *
 * O mesmo certificado A1 não pode ser usado por duas lanes ao mesmo tempo
 * (scan de chaves no SIGA × download no portal): a SEFAZ limita sessões por
 * contribuinte e dois logins simultâneos derrubam a sessão um do outro.
 *
 * Não existe mais o Map em processo como segunda verdade: a exclusão é a mesma
 * linha que o orquestrador usa (mesma dimensão/chave), com token de fencing,
 * TTL e recuperação após crash. O estado local guarda apenas dono+token da
 * aquisição desta execução para renovar/liberar corretamente.
 */

const DEFAULT_TTL_MS = 5 * 60_000
export const LEASE_EMPRESA_TTL_MS = DEFAULT_TTL_MS

interface LeaseDetido {
  dono: string
  token: number
}

const detidosPorBanco = new WeakMap<AppDatabase, Map<string, LeaseDetido>>()
let sequencia = 0

function detidos(db: AppDatabase): Map<string, LeaseDetido> {
  let mapa = detidosPorBanco.get(db)
  if (!mapa) {
    mapa = new Map()
    detidosPorBanco.set(db, mapa)
  }
  return mapa
}

function proximoDono(): string {
  sequencia += 1
  return `dfe-${process.pid}-${sequencia}`
}

export interface CompanyLeaseOptions {
  nowMs?: number
  ttlMs?: number
  /** Dono explícito (teste/fencing); default único por aquisição. */
  dono?: string
}

function agoraIso(options: CompanyLeaseOptions): string {
  return new Date(options.nowMs ?? Date.now()).toISOString()
}

export function acquireCompanyLease(
  db: AppDatabase,
  companyId: string,
  options: CompanyLeaseOptions = {},
): boolean {
  const agora = agoraIso(options)
  const mapa = detidos(db)
  const detido = mapa.get(companyId)
  if (detido) {
    // Só consideramos ocupado se a linha durável ainda é NOSSA e está viva;
    // se o TTL venceu (dono anterior morreu), a aquisição nova é legítima.
    const row = estado(db, 'empresa', companyId)
    const vivo =
      !!row && row.dono === detido.dono && row.token === detido.token && row.expiresEm > agora
    if (vivo) return false
    mapa.delete(companyId)
  }
  const dono = options.dono ?? proximoDono()
  const r = adquirir(db, {
    dimensao: 'empresa',
    chave: companyId,
    dono,
    agoraIso: agora,
    ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
  })
  if (!r.ok) return false
  mapa.set(companyId, { dono, token: r.token })
  return true
}

export function renewCompanyLease(
  db: AppDatabase,
  companyId: string,
  options: CompanyLeaseOptions = {},
): boolean {
  const mapa = detidos(db)
  const atual = mapa.get(companyId)
  if (!atual) return false
  const ok = renovar(db, {
    dimensao: 'empresa',
    chave: companyId,
    dono: atual.dono,
    token: atual.token,
    agoraIso: agoraIso(options),
    ttlMs: options.ttlMs ?? DEFAULT_TTL_MS,
  })
  if (!ok) mapa.delete(companyId)
  return ok
}

export function releaseCompanyLease(db: AppDatabase, companyId: string): void {
  const mapa = detidos(db)
  const atual = mapa.get(companyId)
  if (!atual) return
  liberar(db, { dimensao: 'empresa', chave: companyId, dono: atual.dono, token: atual.token })
  mapa.delete(companyId)
}

export function isCompanyLeaseActive(
  db: AppDatabase,
  companyId: string,
  nowMs: number = Date.now(),
): boolean {
  const row = estado(db, 'empresa', companyId)
  return !!row && Date.parse(row.expiresEm) > nowMs
}

/**
 * Executa `fn` segurando o lease da empresa; devolve `null` quando outra lane
 * já é dona do lease (nunca espera, nunca duplica uso do certificado).
 * O lease é sempre liberado, inclusive em erro.
 */
export async function withCompanyLease<T>(
  db: AppDatabase,
  companyId: string,
  fn: () => Promise<T>,
  options: CompanyLeaseOptions = {},
): Promise<T | null> {
  if (!acquireCompanyLease(db, companyId, options)) return null
  try {
    return await fn()
  } finally {
    releaseCompanyLease(db, companyId)
  }
}
