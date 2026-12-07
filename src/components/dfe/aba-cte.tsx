'use client'
import { DfeDocumentsTable } from './dfe-documents-table'

export interface AbaDfeProps {
  clientId?: string
  isActive?: boolean
  emitterMode?: boolean
  onTotalCountChange?: (count: number) => void
  onRequestManualSync?: () => void
}

export function AbaCTe({
  clientId = 'all',
  isActive = true,
  onTotalCountChange,
  onRequestManualSync,
}: AbaDfeProps) {
  return (
    <DfeDocumentsTable
      companyId={clientId || 'all'}
      modelo="57"
      columns={['data', 'emitente', 'chave', 'valor', 'status', 'acoes']}
      enabled={isActive}
      onTotalCountChange={onTotalCountChange}
      onRequestManualSync={onRequestManualSync}
    />
  )
}

export default AbaCTe
