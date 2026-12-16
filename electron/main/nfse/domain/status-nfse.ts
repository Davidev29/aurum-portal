import type { NfseEventoSituacao } from './documento-nfse'

/**
 * Máquina de estados simples da situação de uma NFS-e:
 *
 * - `cancelada` é terminal: nenhum evento posterior regride o estado;
 * - `substituida` cede lugar a `cancelada`, nunca o contrário;
 * - evento sem efeito comprovado (manifestação, análise fiscal, indeferimento)
 *   nunca altera a situação.
 *
 * A situação "normal" da nota vem do ADN (`coletada`/`autorizada`) e pode ser
 * sobrescrita por evento; a re-coleta nunca regride estado terminal (ver
 * `situacaoFinal` no serviço de coleta).
 */
export function situacaoAposEvento(
  atual: string | null | undefined,
  efeito: NfseEventoSituacao | null,
): { situacao: string; mudou: boolean } {
  const base = atual ?? 'coletada'
  if (!efeito) return { situacao: base, mudou: false }
  if (base === 'cancelada') return { situacao: 'cancelada', mudou: false }
  return { situacao: efeito, mudou: base !== efeito }
}
