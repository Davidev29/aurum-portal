import { AppError } from '../../errors'

export const SUBSTITUTION_MOTIVES = [
  'erro_emissao',
  'servico_nao_prestado',
  'valor_incorreto',
  'tomador_incorreto',
  'outro',
] as const

export type SubstitutionMotive = (typeof SUBSTITUTION_MOTIVES)[number]

export function validateSubstitutionMotive(motive: string): SubstitutionMotive {
  if (!SUBSTITUTION_MOTIVES.includes(motive as SubstitutionMotive)) {
    throw new AppError('VALIDATION', 'Motivo de substituicao invalido')
  }
  return motive as SubstitutionMotive
}

/** Campos imutaveis apos emissao (identidade da DPS). */
export const IMMUTABLE_DPS_FIELDS = ['dpsId', 'serie', 'nDps', 'dhEmi', 'cLocEmi'] as const

export function assertImmutableFields(
  original: Record<string, unknown>,
  replacement: Record<string, unknown>,
): void {
  for (const field of IMMUTABLE_DPS_FIELDS) {
    if (
      original[field] !== undefined &&
      replacement[field] !== undefined &&
      original[field] !== replacement[field]
    ) {
      throw new AppError('VALIDATION', `Campo imutavel alterado: ${field}`)
    }
  }
}
