import { NfseReemitirClient } from '@/components/nfse/reemitir-client'

export function generateStaticParams() {
  return [{ id: '_' }]
}

export default async function NfseReemitirPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return <NfseReemitirClient id={id} />
}
