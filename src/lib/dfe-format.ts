/**
 * Formatadores compartilhados de DF-e.
 *
 * Vivem fora dos componentes/diálogos para que um simples `formatCnpjFull`
 * não arraste o módulo do diálogo de preview de PDF (600+ linhas) para cada
 * consumidor. A formatação é idêntica à versão original.
 */

/** Rótulo de negócio do evento DF-e (tpEvento), com fallback para a descrição. */
export function dfeEventoLabel(
  tpEvento: string | null | undefined,
  descricao?: string | null,
): string {
  const mapa: Record<string, string> = {
    '110110': 'Carta de Correção',
    '110111': 'Cancelamento',
    '110112': 'Cancelamento por substituição',
    '110130': 'Comprovante de Entrega',
    '110140': 'EPEC',
    '110750': 'Conciliação Financeira',
    '210200': 'Confirmação da Operação',
    '210210': 'Ciência da Operação',
    '210220': 'Desconhecimento da Operação',
    '210240': 'Operação não Realizada',
  }
  const tp = String(tpEvento ?? '').trim()
  return mapa[tp] ?? descricao?.trim() ?? (tp ? `Evento ${tp}` : 'Evento')
}

/** Status de absorção do evento na linguagem da tela (nunca só a cor). */
export function dfeEventoStatusDisplay(status: string | null | undefined): {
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

export function formatCnpjFull(value: string | null | undefined): string {
  if (!value) return '—'
  const digits = value.replace(/\D+/g, '')
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`
  }
  return value
}
