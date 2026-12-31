/**
 * Sorteio determinístico da auditoria pós-protocolo.
 *
 * A amostra NÃO é sorteada no reconhecimento: ali o documento ainda pode ir
 * para a Conferência. O sorteio acontece no evento de protocolo, quando o
 * documento efetivamente passou sem revisão humana, e é reproduzível meses
 * depois: `hash(documento, engine_version)` comparado à taxa.
 */
export const PROTOCOL_AUDIT_RATE_DEFAULT = 0.1

/** FNV-1a 32 bits → inteiro sem sinal (determinístico, sem dependência). */
export function auditHash(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** Valor 0..1 e hash curto usados no sorteio (mesma semente para ambos). */
export function protocolAuditScore(input: {
  sha256?: string | null
  fileId: string
  engineVersion: string
}): { score: number; hash: string } {
  const seed = `${input.sha256 ?? ''}|${input.fileId}|${input.engineVersion}`
  const hash = auditHash(seed)
  return { score: hash / 0x100000000, hash: hash.toString(16).padStart(8, '0') }
}

/** Mesma entrada + mesma versão + mesma taxa ⇒ mesma decisão, sempre. */
export function isProtocolAuditSampled(input: {
  sha256?: string | null
  fileId: string
  engineVersion: string
  rate: number
}): boolean {
  const rate = Number.isFinite(input.rate) ? Math.min(1, Math.max(0, input.rate)) : 0
  if (rate <= 0) return false
  if (rate >= 1) return true
  return protocolAuditScore(input).score < rate
}

/** Taxa efetiva para relatório: nº de linhas sorteadas / nº de protocolos. */
export function effectiveAuditRate(sampled: number, total: number): number {
  if (total <= 0) return 0
  return sampled / total
}

/**
 * Precisão@auto estimada da amostra de auditoria com peso inverso da
 * probabilidade de seleção (IPW). Cada linha carrega a taxa usada no sorteio:
 * sem ela o peso é desconhecido e a estimativa seria enviesada.
 */
export function weightedAuditPrecision(
  rows: Array<{ sampleRate: number; status: 'accepted' | 'corrected' | 'rejected' }>,
): { precision: number; audits: number } | null {
  if (rows.length === 0) return null
  let weightSum = 0
  let correctWeight = 0
  let audits = 0
  for (const row of rows) {
    if (!(row.sampleRate > 0)) continue
    const weight = 1 / row.sampleRate
    weightSum += weight
    audits += 1
    if (row.status === 'accepted') correctWeight += weight
  }
  if (weightSum <= 0) return null
  return { precision: correctWeight / weightSum, audits }
}
