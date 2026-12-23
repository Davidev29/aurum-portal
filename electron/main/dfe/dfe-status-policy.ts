/**
 * Política de status dos documentos DF-e (NF-e/NFC-e, CT-e/CT-e OS, MDF-e).
 *
 * Eventos são documentos próprios: só alteram o status do documento quando há
 * efeito comprovado por código de evento (allowlist), nunca por texto livre.
 * `CANCELADO`/`DENEGADO` são terminais: nem evento posterior nem re-coleta
 * regridem o estado.
 */

export type DfeEventoEfeito = 'cancelado' | null

/** Status que nenhum evento ou nova coleta pode regredir. */
export const DFE_STATUS_TERMINAIS: ReadonlySet<string> = new Set(['CANCELADO', 'DENEGADO'])

/**
 * Efeito fiscal do evento, por código:
 * - 110111 = Cancelamento (NF-e, CT-e, MDF-e);
 * - 110112 = Cancelamento por substituição (NFC-e e, quando houver, NF-e).
 * Carta de correção (110110), manifestações (210xxx) e demais não alteram o
 * status do documento.
 */
export function efeitoDoEvento(
  tpEvento: string | null | undefined,
  modelo?: string | null,
): DfeEventoEfeito {
  const tp = String(tpEvento ?? '').trim()
  if (tp === '110111') return 'cancelado'
  if (tp === '110112' && (!modelo || modelo === '55' || modelo === '65')) return 'cancelado'
  return null
}

/** Status do documento após um evento. `mudou` indica escrita necessária. */
export function statusAposEvento(
  atual: string | null | undefined,
  efeito: DfeEventoEfeito,
): { status: string; mudou: boolean } {
  const base = atual ?? 'RESUMO'
  if (efeito !== 'cancelado') return { status: base, mudou: false }
  if (DFE_STATUS_TERMINAIS.has(base)) return { status: base, mudou: false }
  return { status: 'CANCELADO', mudou: base !== 'CANCELADO' }
}

/**
 * Status efetivo na persistência de um documento:
 * - terminal (CANCELADO/DENEGADO) nunca regride (re-coleta não “descancela” a nota);
 * - a completude é MONOTÔNICA: `COLETANDO < RESUMO < AGUARDANDO_CIENCIA < COMPLETO`.
 *   Uma re-coleta de chaves do SIGA não pode rebaixar para COLETANDO um documento
 *   que já tem XML completo (era o que fazia a nota baixada "desaparecer").
 */
const RANK_COMPLETUDE: Record<string, number> = {
  COLETANDO: 0,
  RESUMO: 1,
  // Manifestação registrada (sem XML completo): mesmo patamar de
  // AGUARDANDO_CIENCIA. NUNCA abaixo de COMPLETO (D1: MANIFESTADO rebaixava
  // uma nota já baixada).
  MANIFESTADO: 2,
  AGUARDANDO_CIENCIA: 2,
  COMPLETO: 3,
}

/**
 * Status pedido por um XML completo já validado (parse): cancelamento e
 * denegação vêm do próprio documento; o resto é COMPLETO. A regra de não
 * regressão fica em `resolverStatusPersistido` (aplicada na persistência).
 */
export function statusDeXmlCompleto(statusXml: string | null | undefined): string {
  const s = (statusXml ?? '').trim().toUpperCase()
  if (s === 'CANCELADO') return 'CANCELADO'
  if (s === 'DENEGADO') return 'DENEGADO'
  return 'COMPLETO'
}

export function resolverStatusPersistido(
  existente: string | null | undefined,
  recebido: string | null | undefined,
): string {
  const atual = existente ?? null
  const novo = recebido ?? null
  if (!atual) return novo ?? 'RESUMO'
  if (DFE_STATUS_TERMINAIS.has(atual)) return atual
  if (!novo) return atual
  // Terminal recebido vence a escala (CANCELADO/DENEGADO não estão nela).
  if (DFE_STATUS_TERMINAIS.has(novo)) return novo
  const rankAtual = RANK_COMPLETUDE[atual]
  const rankNovo = RANK_COMPLETUDE[novo]
  // Status recebido fora da escala conhecida nunca rebaixa um estado
  // conhecido (D1: MANIFESTADO chegava como "desconhecido" e substituía
  // COMPLETO). Estados novos precisam entrar na escala acima.
  if (rankNovo === undefined && rankAtual !== undefined) return atual
  if (rankAtual !== undefined && rankNovo !== undefined && rankNovo < rankAtual) return atual
  return novo
}
