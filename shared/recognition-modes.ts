/**
 * Modos do motor lexical de reconhecimento (`AURUMBIT_RECOGNITION_LEXICAL`).
 *
 * - `off`: não calcula nada.
 * - `shadow`: calcula e GRAVA telemetria, mas fica invisível para o usuário.
 * - `advisory`: calcula, grava telemetria e mostra a sugestão rotulada, sem
 *   nunca alterar a decisão.
 *
 * A visibilidade é uma propriedade do modo, não um detalhe do handler: é o que
 * impede `shadow` e `advisory` de terem o mesmo efeito por acidente.
 */
export const RECOGNITION_LEXICAL_MODES = ['off', 'shadow', 'advisory'] as const
export type RecognitionLexicalMode = (typeof RECOGNITION_LEXICAL_MODES)[number]

/** Valor desconhecido ou ausente cai em `off` (kill-switch conservador). */
export function parseRecognitionLexicalMode(
  value: string | null | undefined,
): RecognitionLexicalMode {
  const normalized = (value ?? '').trim().toLowerCase()
  return normalized === 'shadow' || normalized === 'advisory' ? normalized : 'off'
}

/** `shadow` e `advisory` calculam; `off` não. */
export function lexicalModeComputes(mode: RecognitionLexicalMode): boolean {
  return mode !== 'off'
}

/** Só `advisory` mostra a sugestão na interface. */
export function lexicalModeVisible(mode: RecognitionLexicalMode): boolean {
  return mode === 'advisory'
}

/** `shadow` e `advisory` produzem telemetria de resultado. */
export function lexicalModeRecords(mode: RecognitionLexicalMode): boolean {
  return mode !== 'off'
}
