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
 * - `COLETANDO` é o status de uma chave já coletada (documento previsto
 *   do SIGA, aguardando o XML no portal) e pode evoluir para RESUMO/
 *   AGUARDANDO_CIENCIA quando o ingest traz o XML;
 * - RESUMO nunca rebaixa um documento já mais completo/manifestado.
 */
export function resolverStatusPersistido(
  existente: string | null | undefined,
  recebido: string | null | undefined,
): string {
  const atual = existente ?? null
  const novo = recebido ?? null
  if (!atual) return novo ?? 'RESUMO'
  if (DFE_STATUS_TERMINAIS.has(atual)) return atual
  if (atual === 'COLETANDO') {
    return novo ?? atual
  }
  if (!novo) return atual
  if (novo === 'RESUMO' && atual !== 'RESUMO') return atual
  return novo
}
