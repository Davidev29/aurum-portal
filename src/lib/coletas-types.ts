/**
 * Tipos e helpers puros da coleta NFS-e.
 *
 * Vivem fora dos componentes para serem reutilizados pela gestão de coletas
 * (`/nfse/coletas`), pela aba NFS-e da Central de notas (somente leitura) e
 * por testes unitários sem DOM.
 */

export type NfseDirecao = 'entrada' | 'saida' | 'indefinida'
export type ColetaTipoDocumento = 'nfse' | 'evento' | 'outro' | 'indeterminado'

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
  /** Tipo do documento no acervo; null = linha legada (assume NFS-e). */
  tipoDocumento?: ColetaTipoDocumento | null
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

/**
 * Só NFS-e é nota. Evento (cancelamento/substituição) e outros XML nunca
 * aparecem na Central, mesmo que uma linha antiga chegue ao renderer.
 * Linha legada (null) e indeterminada continuam visíveis.
 */
export function ehNotaFiscal(coleta: Pick<ColetaRow, 'tipoDocumento'>): boolean {
  return (
    coleta.tipoDocumento == null ||
    coleta.tipoDocumento === 'nfse' ||
    coleta.tipoDocumento === 'indeterminado'
  )
}

export function filtrarColetas(rows: ColetaRow[], filtro: ColetaFiltro): ColetaRow[] {
  const notas = rows.filter(ehNotaFiscal)
  if (filtro === 'todas') return notas
  return notas.filter((row) => direcaoDaColeta(row) === filtro)
}

export function contarColetas(rows: ColetaRow[]): ColetaContagens {
  const contagens: ColetaContagens = { todas: 0, entrada: 0, saida: 0, indefinida: 0 }
  for (const row of rows) {
    if (!ehNotaFiscal(row)) continue
    contagens.todas += 1
    contagens[direcaoDaColeta(row)] += 1
  }
  return contagens
}

export const DIRECAO_LABEL: Record<NfseDirecao, string> = {
  entrada: 'Entrada (tomada)',
  saida: 'Saída (prestada)',
  // "Sem direção" = é NFS-e, mas a participação do cliente não foi provada.
  // Nunca significa "documento desconhecido" (evento/DPS não é nota).
  indefinida: 'Sem direção',
}

export const FILTRO_VAZIO_LABEL: Record<ColetaFiltro, string> = {
  todas: 'Nenhuma nota na central',
  entrada: 'Nenhuma nota de entrada neste filtro',
  saida: 'Nenhuma nota de saída neste filtro',
  indefinida: 'Nenhuma nota sem direção neste filtro',
}
