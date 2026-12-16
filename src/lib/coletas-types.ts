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
  xmlSha256?: string | null
  pdfSha256?: string | null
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

/** Evento absorvido de uma NFS-e (cancelamento, substituição, manifestação…). */
export interface NfseEventItem {
  id: string
  tpEvento: string
  descricaoEvento: string | null
  nSeqEvento: string | null
  dataEvento: string | null
  /** pendente (sem nota-pai) | aplicado | ignorado (sem efeito fiscal). */
  status: string
  /** Efeito comprovado: cancelada/substituida ou nulo. */
  efeito: string | null
  nsu: string | null
  temXml: boolean
  createdAt: string
}

/** Rótulo de negócio do evento NFS-e (tpEvento), com fallback para a descrição. */
export function nfseEventoLabel(
  tpEvento: string | null | undefined,
  descricao?: string | null,
): string {
  const mapa: Record<string, string> = {
    '101101': 'Cancelamento',
    '101103': 'Análise Fiscal de Cancelamento',
    '105102': 'Cancelamento por Substituição',
    '105104': 'Cancelamento Deferido',
    '105105': 'Cancelamento Indeferido',
    '202201': 'Confirmação do Prestador',
    '202205': 'Rejeição do Prestador',
    '203202': 'Confirmação do Tomador',
    '203206': 'Rejeição do Tomador',
    '204203': 'Confirmação do Intermediário',
    '204207': 'Rejeição do Intermediário',
    '205204': 'Confirmação Tácita',
    '205208': 'Anulação da Rejeição',
    '305101': 'Cancelamento por Ofício',
    '305102': 'Bloqueio por Ofício',
    '305103': 'Desbloqueio por Ofício',
  }
  const tp = String(tpEvento ?? '').trim()
  return mapa[tp] ?? descricao?.trim() ?? (tp ? `Evento ${tp}` : 'Evento')
}

/** Status de absorção do evento NFS-e na linguagem da tela (nunca só a cor). */
export function nfseEventoStatusDisplay(status: string | null | undefined): {
  label: string
  variant: 'success' | 'warning' | 'secondary' | 'outline'
} {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'aplicado':
      return { label: 'Aplicado à nota', variant: 'success' }
    case 'pendente':
      return { label: 'Aguardando nota', variant: 'warning' }
    case 'ignorado':
      return { label: 'Informativo', variant: 'secondary' }
    default:
      return { label: status?.trim() || 'Registrado', variant: 'outline' }
  }
}

/** Valor da NFS-e em centavos -> "R$ 1.234,56"; ausente vira "—" (nunca R$ 0,00). */
export function formatValorNfseCentavos(centavos: number | null | undefined): string {
  if (centavos === null || centavos === undefined || !Number.isFinite(centavos)) return '—'
  return (centavos / 100).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  })
}

export const FILTRO_VAZIO_LABEL: Record<ColetaFiltro, string> = {
  todas: 'Nenhuma nota na central',
  entrada: 'Nenhuma nota de entrada neste filtro',
  saida: 'Nenhuma nota de saída neste filtro',
  indefinida: 'Nenhuma nota sem direção neste filtro',
}
