/**
 * UF (sigla) → código IBGE de 2 dígitos.
 *
 * Vive num módulo próprio porque três caminhos DF-e precisam do mesmo mapa:
 * distribuição de NF-e (`cUFAutor`), CT-e/MDF-e e a escolha do portal
 * estadual. Um hardcode de UF no envelope é sempre suspeito: o código tem de
 * vir do cadastro do cliente que está sendo consultado.
 */
const UF_IBGE: Record<string, string> = {
  AC: '12',
  AL: '27',
  AP: '16',
  AM: '13',
  BA: '29',
  CE: '23',
  DF: '53',
  ES: '32',
  GO: '52',
  MA: '21',
  MT: '51',
  MS: '50',
  MG: '31',
  PA: '15',
  PB: '25',
  PR: '41',
  PE: '26',
  PI: '22',
  RJ: '33',
  RN: '24',
  RS: '43',
  RO: '11',
  RR: '14',
  SC: '42',
  SP: '35',
  SE: '28',
  TO: '17',
}

/**
 * Código IBGE da UF. Fallback `'35'` (SP) preserva o comportamento histórico
 * dos envelopes CT-e/MDF-e quando o cadastro não tem UF; chamadores novos que
 * precisam distinguir "desconhecida" de SP devem checar a sigla antes.
 */
export function ufCodigoIbge(uf: string | null | undefined): string {
  const sig = (uf ?? '').trim().toUpperCase()
  return UF_IBGE[sig] ?? '35'
}

/** Código IBGE da UF ou `null` quando a sigla é vazia/desconhecida. */
export function ufCodigoIbgeOuNulo(uf: string | null | undefined): string | null {
  const sig = (uf ?? '').trim().toUpperCase()
  return UF_IBGE[sig] ?? null
}
