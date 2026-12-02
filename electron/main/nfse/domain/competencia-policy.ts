import { AppError } from '../../errors'

/**
 * Valida competencia fiscal (YYYY-MM) e regras de negocio basicas.
 */
export function validateCompetencia(input: {
  competencia: string
  dhEmi: string
  convenioActivationDate?: string | null
  inscricaoDate?: string | null
}): void {
  if (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(input.competencia)) {
    throw new AppError('VALIDATION', 'Competencia invalida (YYYY-MM)')
  }
  const dCompet = `${input.competencia}-01`
  // dCompet <= dhEmi
  if (dCompet > input.dhEmi.slice(0, 10)) {
    throw new AppError('VALIDATION', 'Competencia posterior a data de emissao')
  }
  if (input.convenioActivationDate && dCompet < input.convenioActivationDate.slice(0, 10)) {
    throw new AppError('VALIDATION', 'Competencia anterior a ativacao do convenio')
  }
  if (input.inscricaoDate && dCompet < input.inscricaoDate.slice(0, 10)) {
    throw new AppError('VALIDATION', 'Competencia anterior a inscricao municipal')
  }
}

export function competenciaFromDCompet(dCompet: string): string {
  return dCompet.slice(0, 7)
}
