'use client'

import * as React from 'react'
import Link from 'next/link'
import { ArrowLeft, Inbox, ListChecks } from 'lucide-react'
import { AppShell } from '@/components/app-shell'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { NfseColetasManagePanel } from '@/components/nfse/nfse-coletas-manage-panel'
import { useClient } from '@/lib/queries'
import { useSearchParam } from '@/lib/hooks'

/**
 * Gestão das coletas NFS-e (buscar no ADN, importar XML/PDF, remover do
 * índice, regenerar DANFSe). A consulta somente leitura vive na Central de
 * notas fiscais (`/central-notas-fiscais?tipo=nfse`).
 */
export default function NfseColetasPage() {
  const clientId = useSearchParam('clientId') ?? ''
  const { data: client } = useClient(clientId || null)

  return (
    <AppShell>
      <PageHeader
        eyebrow="Módulo NFS-e · Coleta de documentos fiscais"
        title={client?.name ?? 'Coletas NFS-e'}
        description="Busca por NSU no ADN Contribuintes, importação manual de XML/PDF e acervo canônico com DANFSe."
        icon={<Inbox className="h-5 w-5" />}
        actions={
          <>
            <Link href="/central-notas-fiscais?tipo=nfse">
              <Button variant="secondary">
                <ArrowLeft className="h-4 w-4" />
                Voltar à Central
              </Button>
            </Link>
            {clientId ? (
              <Link
                href={`/central-notas-fiscais?clientId=${encodeURIComponent(clientId)}&tipo=nfse`}
              >
                <Button>
                  <ListChecks className="h-4 w-4" />
                  Abrir na Central
                </Button>
              </Link>
            ) : null}
          </>
        }
      />
      <NfseColetasManagePanel clientId={clientId} />
    </AppShell>
  )
}
