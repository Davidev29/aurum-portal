/**
 * Tipos e helpers puros da coleta NFS-e.
 *
 * Vivem fora dos componentes para serem reutilizados pela gestão de coletas
 * (`/nfse/coletas`), pela aba NFS-e da Central de notas (somente leitura) e
 * por testes unitários sem DOM.
 */

export type NfseDirecao = 'entrada' | 'saida' | 'indefinida'

export interface ColetaRow {
  id: string
  clientId?: string
  /** Nome da empresa dona da nota (listagem global). */
  clientName?: string | null
  chaveAcesso: string
  numero: string | null
  competencia: string | null
  emitenteNome: string | null
  emitenteDocumento: string | null
  valorCentavos: number | null
  situacao: string
  origem: string
  xmlRelativePath: string | null
  pdfRelativePath: string | null
  direcao?: NfseDirecao
  pdfOrigem?: 'oficial' | 'auxiliar' | null
  createdAt: string
}

export type ColetaFiltro = 'todas' | NfseDirecao

export interface ColetaPreviewData {
  mime: string
  bytesBase64: string
  truncated: boolean
  name: string
}

export interface ColetaContagens {
  todas: number
  entrada: number
  saida: number
  indefinida: number
}

/** Direção nula/ausente é sempre "indefinida" — nunca tratada como entrada. */
export function direcaoDaColeta(coleta: Pick<ColetaRow, 'direcao'>): NfseDirecao {
  return coleta.direcao ?? 'indefinida'
}

export function filtrarColetas(rows: ColetaRow[], filtro: ColetaFiltro): ColetaRow[] {
  if (filtro === 'todas') return rows
  return rows.filter((row) => direcaoDaColeta(row) === filtro)
}

export function contarColetas(rows: ColetaRow[]): ColetaContagens {
  const contagens: ColetaContagens = { todas: rows.length, entrada: 0, saida: 0, indefinida: 0 }
  for (const row of rows) contagens[direcaoDaColeta(row)] += 1
  return contagens
}

export const DIRECAO_LABEL: Record<NfseDirecao, string> = {
  entrada: 'Entrada (tomada)',
  saida: 'Saída (emitida)',
  indefinida: 'Indefinida',
}

export const FILTRO_VAZIO_LABEL: Record<ColetaFiltro, string> = {
  todas: 'Nenhuma nota na central',
  entrada: 'Nenhuma nota de entrada neste filtro',
  saida: 'Nenhuma nota de saída neste filtro',
  indefinida: 'Nenhuma nota indefinida neste filtro',
}
