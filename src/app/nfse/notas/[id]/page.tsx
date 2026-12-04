import { Suspense } from 'react'
import NotaDetalheClient from './nota-detalhe-client'

export function generateStaticParams() {
  return [{ id: '_' }]
}

export default function NfseNotaDetalhePage() {
  return (
    <Suspense fallback={null}>
      <NotaDetalheClient />
    </Suspense>
  )
}
