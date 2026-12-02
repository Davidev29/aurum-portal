'use client'

import { NfseReemitirClient } from '@/components/nfse/reemitir-client'
import { useSearchParam } from '@/lib/hooks'

export default function NfseReemitirPage() {
  const id = useSearchParam('id') ?? ''
  const clientId = useSearchParam('clientId') ?? ''
  const emitter = useSearchParam('emitter') === '1'
  return <NfseReemitirClient id={id} clientId={clientId} emitter={emitter} />
}
