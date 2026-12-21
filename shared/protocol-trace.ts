/**
 * Código público de rastreio do protocolo: `AUR-XXXXXX-000`.
 *
 * - `XXXXXX`: 6 caracteres do alfabeto sem ambiguidade visual (0/O, 1/I/L);
 * - `000`: sequência global de 3 dígitos, persistida no Main (reinicia em 999).
 *
 * O código é gravado em `protocol_records.trace_code` e nunca muda depois.
 */
export const PROTOCOL_TRACE_PREFIX = 'AUR'

export const PROTOCOL_TRACE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/**
 * O backfill da migração v59 usa hex do rowid (`[0-9A-F]`), por isso a
 * validação aceita qualquer alfanumérico; a geração nova usa o alfabeto acima.
 */
export const PROTOCOL_TRACE_PATTERN = /^AUR-[A-Z0-9]{6}-\d{3}$/

/** Corpo aleatório de 6 caracteres; `random` é injetável para testes. */
export function protocolTraceBody(random: () => number = Math.random): string {
  let body = ''
  for (let index = 0; index < 6; index += 1) {
    const slot = Math.floor(random() * PROTOCOL_TRACE_ALPHABET.length)
    body += PROTOCOL_TRACE_ALPHABET[Math.min(slot, PROTOCOL_TRACE_ALPHABET.length - 1)]
  }
  return body
}

/** Monta o código final; a sequência é truncada em 3 dígitos (000–999). */
export function formatProtocolTrace(body: string, sequence: number): string {
  const safe = Math.abs(Math.trunc(sequence)) % 1000
  return `${PROTOCOL_TRACE_PREFIX}-${body}-${String(safe).padStart(3, '0')}`
}

/** true quando o código tem o formato AUR-XXXXXX-000. */
export function isProtocolTraceCode(value: string | null | undefined): boolean {
  return PROTOCOL_TRACE_PATTERN.test((value ?? '').trim().toUpperCase())
}
