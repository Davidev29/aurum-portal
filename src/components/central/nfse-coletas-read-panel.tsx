'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { FileText, ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ScreenSkeleton } from '@/components/ui/primitives'
import { ColetasTable } from '@/components/fiscal/coletas-table'
import { ColetasPreviewDialog } from '@/components/fiscal/coletas-preview-dialog'
import { errorMessage } from '@/lib/api'
import {
  FILTRO_VAZIO_LABEL,
  contarColetas,
  filtrarColetas,
  type ColetaFiltro,
  type ColetaPreviewData,
  type ColetaRow,
} from '@/lib/coletas-types'
import { baixarDocumentoColeta, useCentralNfseColetas } from '@/lib/central/nfse-coletas-read'
import { useSettings } from '@/lib/queries'
import { StorageRootWarning } from '@/components/files/storage-root-warning'

/**
 * Aba NFS-e da Central de notas: consulta e conferência somente leitura das
 * NFS-e coletadas no ADN (ou importadas). Ações de escrita apontam para
 * `/nfse/coletas`.
 */
export function NfseColetasReadPanel({ clientId }: { clientId: string }) {
  const { data: settings } = useSettings()
  const hasRoot = Boolean(settings?.filesRoot)
  // A consulta é global por padrão: sem empresa selecionada, traz o acervo de
  // TODAS as empresas. O seletor da Central apenas estreita o escopo.
  const empresaFiltro = Boolean(clientId) && clientId !== 'all' ? clientId : null
  const { data, isLoading } = useCentralNfseColetas(empresaFiltro)
  const [coletaFiltro, setColetaFiltro] = React.useState<ColetaFiltro>('todas')
  const [previewColeta, setPreviewColeta] = React.useState<ColetaRow | null>(null)
  const [previewData, setPreviewData] = React.useState<ColetaPreviewData | null>(null)
  const [previewFormato, setPreviewFormato] = React.useState<'pdf' | 'xml'>('pdf')

  const todasColetas = (data ?? []) as ColetaRow[]
  const coletaRows = filtrarColetas(todasColetas, coletaFiltro)
  const contagens = contarColetas(todasColetas)
  const gerenciarHref = `/nfse/coletas${
    empresaFiltro ? `?clientId=${encodeURIComponent(empresaFiltro)}` : ''
  }`

  const baixar = async (relativePath: string | null, rotulo: string) => {
    if (!relativePath) {
      toast.info(`${rotulo} ainda não disponível para esta nota.`)
      return
    }
    try {
      await baixarDocumentoColeta(relativePath)
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  const visualizar = (coleta: ColetaRow, formato: 'pdf' | 'xml') => {
    const relativePath = formato === 'pdf' ? coleta.pdfRelativePath : coleta.xmlRelativePath
    if (!relativePath) {
      toast.info(
        formato === 'pdf'
          ? 'PDF ainda não arquivado. Abra "Coletas NFS-e" e use "Recuperar arquivos" para baixar do ADN.'
          : 'XML ainda não arquivado. Abra "Coletas NFS-e" e use "Recuperar arquivos" para baixar do ADN.',
      )
      return
    }
    // Abre na hora: o diálogo mostra a animação orgânica enquanto busca o
    // arquivo (sem esperar o IPC para só então montar a tela).
    setPreviewColeta(coleta)
    setPreviewData(null)
    setPreviewFormato(formato)
  }

  if (isLoading) {
    return <ScreenSkeleton variant="table" />
  }

  return (
    <>
      {!hasRoot ? <StorageRootWarning className="mb-3" /> : null}
      {coletaRows.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title={
            todasColetas.length === 0
              ? empresaFiltro
                ? 'Nenhuma NFS-e coletada para esta empresa'
                : 'Nenhuma NFS-e coletada'
              : FILTRO_VAZIO_LABEL[coletaFiltro]
          }
          description="Aparecem após coleta no ADN ou importação manual."
          action={
            <Link href={gerenciarHref}>
              <Button>
                <ListChecks className="h-4 w-4" />
                Gerenciar coletas NFS-e
              </Button>
            </Link>
          }
        />
      ) : (
        <ColetasTable
          rows={coletaRows}
          title="NFS-e · documentos fiscais coletados (ADN/importação) · PDF + XML no acervo"
          filter={coletaFiltro}
          onFilterChange={setColetaFiltro}
          counts={contagens}
          showCompany={!empresaFiltro}
          onPreview={(coleta, formato) => visualizar(coleta, formato)}
          onDownloadXml={(coleta) => void baixar(coleta.xmlRelativePath, 'XML')}
          onDownloadPdf={(coleta) => void baixar(coleta.pdfRelativePath, 'PDF')}
          toolbar={
            <Link href={gerenciarHref}>
              <Button variant="secondary" size="sm">
                <ListChecks className="h-4 w-4" />
                Gerenciar
              </Button>
            </Link>
          }
        />
      )}

      <ColetasPreviewDialog
        coleta={previewColeta}
        data={previewData}
        formato={previewFormato}
        onClose={() => {
          setPreviewColeta(null)
          setPreviewData(null)
        }}
      />
    </>
  )
}
