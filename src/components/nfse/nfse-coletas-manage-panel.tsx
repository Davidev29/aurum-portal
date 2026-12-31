'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { FileText, Import, RefreshCw, RotateCcw } from 'lucide-react'
import {
  useNfseColetas,
  useNfseColetasBuscar,
  useNfseColetasHealth,
  useNfseColetasImport,
  useNfseColetasRecuperarArquivos,
  useNfseColetasRemove,
} from '@/lib/nfse-queries'
import { nfseApi } from '@/lib/nfse-api'
import { errorMessage } from '@/lib/api'
import { baixarArquivoRelativo } from '@/lib/coletas-files'
import { setSearchParams } from '@/lib/hooks'
import { useClients, useSettings } from '@/lib/queries'
import { StorageRootWarning } from '@/components/files/storage-root-warning'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { EmptyState } from '@/components/ui/empty-state'
import { DfeCombobox } from '@/components/dfe/dfe-combobox'
import { ColetasTable } from '@/components/fiscal/coletas-table'
import { ColetasPreviewDialog } from '@/components/fiscal/coletas-preview-dialog'
import {
  FILTRO_VAZIO_LABEL,
  contarColetas,
  filtrarColetas,
  type ColetaFiltro,
  type ColetaPreviewData,
  type ColetaRow,
} from '@/lib/coletas-types'

/**
 * Host de escrita da coleta NFS-e: buscar no ADN, importar XML/PDF, remover do
 * índice e regenerar DANFSe auxiliar. Único lugar com mutations de coleta.
 */
export function NfseColetasManagePanel({ clientId }: { clientId?: string }) {
  const { data: clients } = useClients({ status: 'active' })
  const { data: settings } = useSettings()
  const hasRoot = Boolean(settings?.filesRoot)
  const { data: coletas } = useNfseColetas(clientId || null)
  const importar = useNfseColetasImport()
  const buscarTomadas = useNfseColetasBuscar()
  const recuperarArquivos = useNfseColetasRecuperarArquivos()
  const removerColeta = useNfseColetasRemove()
  const [buscando, setBuscando] = React.useState(false)
  const [recuperando, setRecuperando] = React.useState(false)
  const [nsuBusca, setNsuBusca] = React.useState('0')
  // Cursor da última coleta (retorno aditivo do serviço): a próxima coleta
  // retoma de `nsuFinal` no servidor — o campo manual só vale na 1ª coleta.
  const [ultimaColetaNsu, setUltimaColetaNsu] = React.useState<{
    nsuInicial: number
    nsuFinal: number
    hasMore: boolean
  } | null>(null)
  const [coletaFiltro, setColetaFiltro] = React.useState<ColetaFiltro>('todas')
  const [previewColeta, setPreviewColeta] = React.useState<ColetaRow | null>(null)
  const [previewData, setPreviewData] = React.useState<ColetaPreviewData | null>(null)
  const [previewFormato, setPreviewFormato] = React.useState<'pdf' | 'xml'>('pdf')

  const todasColetas = (coletas ?? []) as ColetaRow[]
  const coletaRows = filtrarColetas(todasColetas, coletaFiltro)
  const contagens = contarColetas(todasColetas)
  // Notas sem caminho de XML/PDF no índice (o serviço também detecta arquivo
  // ausente no disco na recuperação).
  const pendentesArquivo = React.useMemo(
    () =>
      todasColetas.filter(
        (row) =>
          (row.tipoDocumento == null ||
            row.tipoDocumento === 'nfse' ||
            row.tipoDocumento === 'indeterminado') &&
          (!row.xmlRelativePath || !row.pdfRelativePath),
      ).length,
    [todasColetas],
  )
  const { data: health } = useNfseColetasHealth()
  const emBackoff = health?.items.filter((item) => item.emBackoff).length ?? 0

  const importarColeta = async () => {
    if (!clientId) return
    try {
      const result = await importar.mutateAsync(clientId)
      if ((result as { canceled?: boolean })?.canceled) return
      toast.success(
        'Documento fiscal importado e arquivado na central de notas (Entradas/Saídas conforme classificação, com PDF+XML quando possível).',
      )
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  /** Busca automatizada de documentos no ADN Contribuintes (rota oficial). */
  const buscarNaSefin = async () => {
    if (!clientId || buscando) return
    setBuscando(true)
    try {
      const competencia = new Date().toISOString().slice(0, 7)
      const nsu = /^\d{1,18}$/.test(nsuBusca.trim()) ? Number(nsuBusca.trim()) : 0
      const result = (await buscarTomadas.mutateAsync({ clientId, competencia, nsu })) as {
        encontradas: number
        novas: number
        atualizadas: number
        simulado: boolean
        certificateLabel?: string | null
        ambiente?: string
        direcoes?: { entrada: number; saida: number; indefinida: number }
        // Retorno aditivo do cursor persistido (v37): o NSU manual acima só
        // vale na 1ª coleta; havendo cursor, `nsuInicial` é o cursor salvo.
        nsuInicial?: number
        nsuFinal?: number
        hasMore?: boolean
        ignoradosSemXml?: number
        ignoradosNaoNfse?: number
        eventosAplicados?: number
        eventosPendentes?: number
        eventosIgnorados?: number
        direcaoContagens?: { entrada: number; saida: number; indefinida: number }
      }
      if (typeof result.nsuFinal === 'number') {
        setUltimaColetaNsu({
          nsuInicial: result.nsuInicial ?? nsu,
          nsuFinal: result.nsuFinal,
          hasMore: result.hasMore === true,
        })
      }
      const cursorTexto =
        typeof result.nsuFinal === 'number'
          ? ` Cursor ADN até o NSU ${result.nsuFinal} (próxima coleta retoma daí)${
              result.hasMore ? ' — há mais no ADN: busque novamente para continuar.' : '.'
            }`
          : ''
      const ignoradosTexto = result.ignoradosSemXml
        ? ` ${result.ignoradosSemXml} item(ns) sem XML foram ignorados (cursor avançou por eles).`
        : ''
      const naoNfseTexto = result.ignoradosNaoNfse
        ? ` ${result.ignoradosNaoNfse} documento(s) que não são NFS-e (DPS/resumo) foram descartados.`
        : ''
      const eventosTexto =
        result.eventosAplicados || result.eventosPendentes
          ? ` ${result.eventosAplicados ?? 0} evento(s) aplicado(s) à nota${
              result.eventosPendentes
                ? `; ${result.eventosPendentes} aguardando a nota correspondente`
                : ''
            }.`
          : ''
      if (result.simulado) {
        toast.warning(
          'Nenhuma nota foi consultada no governo: o gateway está em modo simulado. Confira em Integração e flags se o transporte real está ligado e se há certificado A1 com PFX vinculado à empresa.',
        )
      } else if (result.encontradas === 0) {
        toast.info(
          `ADN (${result.ambiente ?? 'produção'}): nenhuma nota a partir do NSU ${result.nsuInicial ?? nsu}${
            result.certificateLabel ? ` — certificado: ${result.certificateLabel}` : ''
          }.${cursorTexto}${ignoradosTexto}${naoNfseTexto}${eventosTexto}`,
        )
      } else {
        const d = result.direcaoContagens ?? result.direcoes
        toast.success(
          `ADN (${result.ambiente ?? 'produção'}): ${result.encontradas} nota(s) — ${d?.entrada ?? 0} entrada(s), ${d?.saida ?? 0} saída(s)${
            d?.indefinida ? `, ${d.indefinida} sem direção` : ''
          }. ${result.novas} nova(s), ${result.atualizadas} atualizada(s). Arquivadas conforme a direção (Entradas/Saídas).${cursorTexto}${ignoradosTexto}${naoNfseTexto}${eventosTexto}`,
        )
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setBuscando(false)
    }
  }

  /**
   * Recupera XML/PDF de notas já coletadas sem arquivo (ex.: coletadas antes
   * de a pasta de arquivos existir): repagina o lote do ADN sem mover o
   * cursor de coleta. Idempotente — pode repetir se restarem pendências.
   */
  const recuperarNaSefin = async () => {
    if (!clientId || recuperando) return
    setRecuperando(true)
    try {
      const result = await recuperarArquivos.mutateAsync({ clientId })
      if (result.pendentesIniciais === 0) {
        toast.info('Nenhuma nota com XML/PDF ausente encontrada para esta empresa.')
      } else if (result.simulado) {
        toast.warning(
          'Recuperação em modo simulado: nenhum arquivo foi baixado. Confira o transporte real e o certificado A1 com PFX da empresa.',
        )
      } else if (result.xmlRecuperados > 0 || result.pdfRecuperados > 0) {
        const restanteTexto =
          result.restantes > 0
            ? ` Ainda restam ${result.restantes} nota(s) sem arquivo${
                result.hasMore ? ' — execute novamente para continuar.' : '.'
              }`
            : ' Todas as notas estão com XML e PDF no acervo.'
        toast.success(
          `Recuperação no ADN (${result.ambiente}): ${result.xmlRecuperados} XML e ${result.pdfRecuperados} PDF arquivado(s).${restanteTexto}`,
        )
      } else {
        toast.warning(
          `Recuperação no ADN (${result.ambiente}): ${result.pendentesIniciais} nota(s) examinada(s), nenhum arquivo novo arquivado — ${result.restantes} continuam sem XML/PDF${
            result.falhas > 0 ? ` (${result.falhas} falha(s) de item)` : ''
          }.`,
        )
      }
    } catch (caught) {
      toast.error(errorMessage(caught))
    } finally {
      setRecuperando(false)
    }
  }

  const baixarRelativo = async (relativePath: string | null, rotulo: string) => {
    if (!relativePath) {
      toast.info(`${rotulo} ainda não disponível para esta nota.`)
      return
    }
    try {
      await baixarArquivoRelativo(relativePath)
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  /**
   * Visualização interna (auditada) do PDF/XML da nota coletada.
   * Abre o modal na hora (animação orgânica durante a busca); o diálogo busca
   * o arquivo por conta própria. Só a regeneração do DANFSe volta como seed.
   */
  const visualizarColeta = async (coleta: ColetaRow, formato: 'pdf' | 'xml') => {
    if (formato === 'xml' && !coleta.xmlRelativePath) {
      toast.info('XML ainda não disponível para esta nota.')
      return
    }
    setPreviewColeta(coleta)
    setPreviewData(null)
    setPreviewFormato(formato)
    if (formato !== 'pdf') return
    // PDFs auxiliares antigos (versão "em branco") são regenerados com o
    // renderer atual (NT 008). PDFs oficiais do ADN são exibidos como estão
    // (o diálogo os lê do acervo por conta própria).
    const precisaRegenerar = !coleta.pdfRelativePath || coleta.pdfOrigem !== 'oficial'
    if (!precisaRegenerar) return
    try {
      const result = await nfseApi().coletas.regenerarPdf(coleta.id)
      coleta.pdfRelativePath = result.relativePath
      coleta.pdfOrigem = 'auxiliar'
      setPreviewData({
        mime: result.mime,
        bytesBase64: result.bytesBase64,
        truncated: false,
        name: result.name,
      })
    } catch (caught) {
      toast.error(errorMessage(caught))
      setPreviewColeta(null)
      setPreviewData(null)
    }
  }

  const removerTomada = async (id: string) => {
    try {
      await removerColeta.mutateAsync(id)
      toast.success('Nota tomada removida do índice (arquivos canônicos preservados).')
    } catch (caught) {
      toast.error(errorMessage(caught))
    }
  }

  const empresaSelector = (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
      <span className="text-xs font-semibold text-[var(--pv-muted)]">Empresa:</span>
      <div className="min-w-0 flex-1 sm:w-72 sm:flex-initial">
        <DfeCombobox
          ariaLabel="Empresa da gestão de coletas NFS-e"
          options={(clients ?? []).map((client) => ({
            id: client.id,
            name: client.name,
            document: client.document,
          }))}
          value={clientId ?? ''}
          onChange={(id) => setSearchParams({ clientId: id ? id : null }, 'replace')}
          allLabel="Todas as empresas"
          searchPlaceholder="Buscar empresa ou CNPJ…"
          hint={`${(clients ?? []).length} clientes cadastrados`}
          align="start"
        />
      </div>
    </div>
  )

  if (!clientId && todasColetas.length === 0) {
    return (
      <>
        {!hasRoot ? <StorageRootWarning className="mb-3" /> : null}
        {empresaSelector}
        <EmptyState icon={<FileText className="h-6 w-6" />} title="Nenhuma NFS-e coletada" />
      </>
    )
  }

  return (
    <>
      {!hasRoot ? <StorageRootWarning className="mb-3" /> : null}
      {empresaSelector}

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-[var(--pv-radius)] border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2 text-xs text-[var(--pv-muted)]">
        <Badge
          variant={
            health?.flags.dfeNfseEnabled && health?.flags.transporteReal ? 'success' : 'secondary'
          }
        >
          Worker NFS-e{' '}
          {health?.flags.dfeNfseEnabled && health?.flags.transporteReal ? 'ativo' : 'desligado'}
        </Badge>
        <span>Ambiente: {health?.ambiente ?? '—'}</span>
        <span>{health?.items.length ?? 0} cursor(es) NSU</span>
        {emBackoff > 0 ? <span>{emBackoff} em backoff</span> : null}
        {health && !health.flags.transporteReal ? <span>transporte real desligado</span> : null}
        {health?.items.find((item) => item.lastError)?.lastError ? (
          <span
            className="truncate"
            title={health.items.find((item) => item.lastError)?.lastError ?? ''}
          >
            último erro: {health.items.find((item) => item.lastError)?.lastError}
          </span>
        ) : null}
      </div>

      {coletaRows.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-6 w-6" />}
          title={FILTRO_VAZIO_LABEL[coletaFiltro]}
          description="Busque no ADN ou importe XML/PDF."
          action={
            clientId ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button onClick={() => void buscarNaSefin()}>
                  <RefreshCw className="h-4 w-4" />
                  Buscar no ADN
                </Button>
                <Button variant="secondary" onClick={() => void importarColeta()}>
                  <Import className="h-4 w-4" />
                  Importar arquivo
                </Button>
              </div>
            ) : (
              <span className="text-xs text-[var(--pv-muted)]">Selecione uma empresa acima.</span>
            )
          }
        />
      ) : (
        <ColetasTable
          rows={coletaRows}
          title="NFS-e coletadas · PDF + XML no acervo"
          filter={coletaFiltro}
          onFilterChange={setColetaFiltro}
          counts={contagens}
          showCompany={!clientId}
          onPreview={(coleta, formato) => void visualizarColeta(coleta, formato)}
          onDownloadXml={(coleta) => void baixarRelativo(coleta.xmlRelativePath, 'XML')}
          onDownloadPdf={(coleta) => void baixarRelativo(coleta.pdfRelativePath, 'PDF')}
          onRemove={(coleta) => void removerTomada(coleta.id)}
          toolbar={
            clientId ? (
              <>
                <label className="flex items-center gap-2 text-xs text-[var(--pv-muted)]">
                  NSU inicial (só 1ª coleta)
                  <Input
                    aria-label="NSU inicial (só 1ª coleta) (ADN)"
                    value={nsuBusca}
                    onChange={(e) => setNsuBusca(e.target.value.replace(/\D/g, '').slice(0, 18))}
                    inputMode="numeric"
                    className="h-9 w-28"
                  />
                </label>
                {ultimaColetaNsu ? (
                  <span className="text-xs text-[var(--pv-muted)]" role="status">
                    Cursor ADN: última coleta do NSU {ultimaColetaNsu.nsuInicial} até o{' '}
                    {ultimaColetaNsu.nsuFinal}
                    {ultimaColetaNsu.hasMore
                      ? ' — há mais no ADN, busque novamente para continuar.'
                      : ' — a próxima coleta retoma daí.'}
                  </span>
                ) : null}
                {pendentesArquivo > 0 ? (
                  <span className="text-xs font-medium text-[var(--pv-warning)]" role="status">
                    {pendentesArquivo} nota(s) sem XML/PDF
                  </span>
                ) : null}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void buscarNaSefin()}
                  disabled={buscando || buscarTomadas.isPending}
                >
                  <RefreshCw className="h-4 w-4" />
                  {buscando || buscarTomadas.isPending ? 'Buscando no ADN…' : 'Buscar no ADN'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void recuperarNaSefin()}
                  disabled={!hasRoot || recuperando || recuperarArquivos.isPending}
                  title={
                    !hasRoot
                      ? 'Configure a pasta de arquivos antes de recuperar'
                      : 'Baixa do ADN os XML/PDF ausentes (índice ou disco) sem mover o cursor de coleta'
                  }
                >
                  <RotateCcw className="h-4 w-4" />
                  {recuperando || recuperarArquivos.isPending
                    ? 'Recuperando arquivos…'
                    : 'Recuperar arquivos'}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void importarColeta()}>
                  <Import className="h-4 w-4" />
                  Importar
                </Button>
              </>
            ) : (
              <span className="text-xs text-[var(--pv-muted)]">
                Escolha uma empresa no seletor acima.
              </span>
            )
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
