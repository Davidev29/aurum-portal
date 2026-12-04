import { Suspense } from 'react'
import NotaDetalheClient from '../notas/[id]/nota-detalhe-client'

export default function NfseNotaDetalheQueryPage() {
  return (
    <Suspense fallback={null}>
      <NotaDetalheClient />
    </Suspense>
  )
}
