import NotaDetalheClient from './nota-detalhe-client'

export function generateStaticParams() {
  return [{ id: '_' }]
}

export default function NfseNotaDetalhePage() {
  return <NotaDetalheClient />
}
