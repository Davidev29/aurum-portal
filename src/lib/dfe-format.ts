/**
 * Formatadores compartilhados de DF-e.
 *
 * Vivem fora dos componentes/diálogos para que um simples `formatCnpjFull`
 * não arraste o módulo do diálogo de preview de PDF (600+ linhas) para cada
 * consumidor. A formatação é idêntica à versão original.
 */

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
