'use client'

import { NfseReemitirClient } from '@/components/nfse/reemitir-client'
import { useSearchParam } from '@/lib/hooks'

export default function NfseReemitirPage() {
  const id = useSearchParam('id') ?? ''
  return <NfseReemitirClient id={id} />
}
