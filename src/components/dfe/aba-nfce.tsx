'use client'
import { DfeDocumentsTable } from './dfe-documents-table'

export interface AbaDfeProps {
  clientId?: string
  isActive?: boolean
  emitterMode?: boolean
  onTotalCountChange?: (count: number) => void
  onRequestManualSync?: () => void
  acervoTotalCount?: number
}

export function AbaNFCe({
  clientId = 'all',
  isActive = true,
  onTotalCountChange,
  onRequestManualSync,
  acervoTotalCount,
}: AbaDfeProps) {
  return (
    <DfeDocumentsTable
      companyId={clientId || 'all'}
      modelo="65"
      columns={['data', 'emitente', 'chave', 'valor', 'status', 'acoes']}
      enabled={isActive}
      onTotalCountChange={onTotalCountChange}
      onRequestManualSync={onRequestManualSync}
      acervoTotalCount={acervoTotalCount}
    />
  )
}

export default AbaNFCe
