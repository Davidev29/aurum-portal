/**
 * Chave de acesso DF-e (44 dígitos) — formato e DV módulo-11, fonte única.
 *
 * O DV é o dígito verificador da chave: base de 43 dígitos ponderada da
 * direita para a esquerda com pesos 2..9; resto < 2 → DV 0, senão 11 - resto.
 * Antes desta fonte única só o parser do SIGA conferia o DV; os demais
 * caminhos aceitavam qualquer sequência de 44 dígitos.
 */

/** DV módulo-11 esperado para a base de 43 dígitos. */
export function dvEsperadoChave(base43: string): number {
  let soma = 0
  let peso = 2
  for (let i = base43.length - 1; i >= 0; i -= 1) {
    soma += Number(base43[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

/** Chave com exatamente 44 dígitos e DV módulo-11 válido. */
export function chaveDfeValida(chave: string | null | undefined): boolean {
  const digits = (chave ?? '').replace(/\D/g, '')
  if (!/^\d{44}$/.test(digits)) return false
  return dvEsperadoChave(digits.slice(0, 43)) === Number(digits[43])
}

/** Nome histórico do parser SIGA (mantido como alias no módulo de origem). */
export const chaveNFeDVValido = chaveDfeValida
