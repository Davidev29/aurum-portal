import type { EmailAuthResults, ParsedEmailIntent } from './types'

/**
 * Normaliza a resposta do cliente: minúsculas, sem acento, espaços colapsados
 * e pontuação final removida. Mesmo contrato do plano (§9).
 */
export function normalizeReplyText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
}

const YES = new Set(['sim', 'quero', 'pode enviar', 'pode mandar', 'yes'])
const NO = new Set(['nao', 'n', 'obrigado', 'deixa para la'])
const OPT_OUT = new Set([
  'sair',
  'parar',
  'descadastrar',
  'nao quero receber',
  'cancelar inscricao',
])

/**
 * Só tokens exatos contam. Qualquer outro texto curto é `ambiguous`; texto
 * longo é conversa normal (null) e nunca dispara ação.
 */
export function parseReplyIntent(text: string | null | undefined): ParsedEmailIntent | null {
  if (!text) return null
  const normalized = normalizeReplyText(text)
  if (!normalized) return null
  if (OPT_OUT.has(normalized)) return 'opt_out'
  if (YES.has(normalized)) return 'yes'
  if (NO.has(normalized)) return 'no'
  return normalized.length <= 40 ? 'ambiguous' : null
}

/**
 * Lê o PRIMEIRO header Authentication-Results (o do servidor receptor).
 * Nunca confia em header repassado pelo remetente.
 */
export function parseAuthenticationResults(
  raw: string | string[] | null | undefined,
): EmailAuthResults {
  const first = Array.isArray(raw) ? raw[0] : raw
  const value = (first ?? '').replace(/\s+/g, ' ')
  const token = (name: string): string | null =>
    new RegExp(`\\b${name}\\s*=\\s*([a-z0-9_-]+)`, 'i').exec(value)?.[1]?.toLowerCase() ?? null
  return {
    spf: token('spf'),
    dkim: token('dkim'),
    dmarc: token('dmarc'),
    dmarcFrom: /header\.from\s*=\s*([^;\s]+)/i.exec(value)?.[1]?.toLowerCase() ?? null,
    dkimDomain: /\bheader\.d\s*=\s*([^;\s]+)/i.exec(value)?.[1]?.toLowerCase() ?? null,
  }
}

/**
 * "Sim" automático só com DMARC pass (que já implica alinhamento) ou DKIM pass
 * com domínio alinhado ao remetente. Sem isso, a resposta vai para humano.
 */
export function canAutoAcceptReply(auth: EmailAuthResults, fromDomain: string | null): boolean {
  if (auth.dmarc === 'pass') return true
  if (auth.dkim === 'pass' && fromDomain && auth.dkimDomain === fromDomain) return true
  return false
}
