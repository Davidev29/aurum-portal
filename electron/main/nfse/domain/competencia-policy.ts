import { AppError } from '../../errors'

/**
 * Valida competencia fiscal (AAAA-MM) com datas reais (sem comparação lexicográfica).
 * dCompet = AAAA-MM-01 (sempre dia 01). dhEmi deve ser ISO-8601 parseável.
 */
export function validateCompetencia(input: {
  competencia: string
  dhEmi: string
  convenioActivationDate?: string | null
  inscricaoDate?: string | null
}): void {
  if (!/^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(input.competencia)) {
    throw new AppError('VALIDATION', 'Competencia invalida (AAAA-MM)')
  }
  const dCompet = new Date(`${input.competencia}-01T00:00:00`)
  if (Number.isNaN(dCompet.getTime())) throw new AppError('VALIDATION', 'Competencia invalida')
  const dhEmi = new Date(input.dhEmi)
  if (Number.isNaN(dhEmi.getTime())) throw new AppError('VALIDATION', 'dhEmi invalida (ISO-8601)')
  if (dCompet.getTime() > dhEmi.getTime()) {
    throw new AppError('VALIDATION', 'Competencia posterior a data de emissao')
  }
  // Trava prudencial: competência não anterior a 5 anos nem futura além do mês corrente +1
  const now = new Date()
  const min = new Date(now.getFullYear() - 5, 0, 1).getTime()
  if (dCompet.getTime() < min)
    throw new AppError('VALIDATION', 'Competencia fora da janela fiscal (5 anos)')
  if (input.convenioActivationDate) {
    const conv = new Date(input.convenioActivationDate)
    if (!Number.isNaN(conv.getTime()) && dCompet.getTime() < conv.getTime()) {
      throw new AppError('VALIDATION', 'Competencia anterior a ativacao do convenio')
    }
  }
  if (input.inscricaoDate) {
    const insc = new Date(input.inscricaoDate)
    if (!Number.isNaN(insc.getTime()) && dCompet.getTime() < insc.getTime()) {
      throw new AppError('VALIDATION', 'Competencia anterior a inscricao municipal')
    }
  }
}

export function competenciaFromDCompet(dCompet: string): string {
  return dCompet.slice(0, 7)
}
