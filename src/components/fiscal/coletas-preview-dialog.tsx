'use client'

import * as React from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  History,
  Maximize2,
  Minus,
  Plus,
  ReceiptText,
  ShieldCheck,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { PreviewLoadingAnimation } from '@/components/ui/preview-loading-animation'
import { NfseStateBadge } from '@/components/nfse/nfse-state-badge'
import { NfseImpostosDialog } from './nfse-impostos-dialog'
import { formatCnpjFull } from '@/lib/dfe-format'
import { baixarArquivoRelativo, lerArquivoRelativo } from '@/lib/coletas-files'
import { nfseApi } from '@/lib/nfse-api'
import {
  DIRECAO_LABEL,
  direcaoDaColeta,
  formatValorNfseCentavos,
  nfseEventoLabel,
  nfseEventoStatusDisplay,
  type ColetaPreviewData,
  type ColetaRow,
  type NfseDirecao,
  type NfseEventItem,
} from '@/lib/coletas-types'

type FormatoColeta = 'pdf' | 'xml'

/** Tempo mínimo da animação orgânica do XML (mesmo regime do modal DF-e). */
const PREVIEW_MIN_MS = 1100

/** Mesma linguagem visual do modal DF-e: selo de direção nunca é só cor. */
function direcaoBadgeVariant(direcao: NfseDirecao): 'success' | 'warning' | 'secondary' {
  return direcao === 'entrada' ? 'success' : direcao === 'saida' ? 'warning' : 'secondary'
}

function formatDataHora(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * Diálogo de prévia da NFS-e — mesmo padrão do modal DF-e (visualizador
 * PDF/XML com zoom + painel de detalhes + sanfona de eventos + rodapé de
 * downloads), orientado aos dados da coleta NFS-e.
 *
 * Estável por desenho: o snapshot da nota é congelado na abertura e os
 * arquivos são buscados UMA vez por formato (cache local do diálogo), sem
 * refetch pelo segundo plano enquanto o usuário confere a nota.
 */
export function ColetasPreviewDialog({
  coleta: coletaProp,
  data,
  formato,
  onClose,
}: {
  coleta: ColetaRow | null
  /** Seed opcional (ex.: PDF recém-regenerado na gestão) já carregado pelo pai. */
  data?: ColetaPreviewData | null
  formato?: FormatoColeta
  onClose: () => void
}) {
  const [tab, setTab] = React.useState<FormatoColeta>('pdf')
  const [zoom, setZoom] = React.useState(100)
  const [fitWidth, setFitWidth] = React.useState(false)
  const [canvasWidth, setCanvasWidth] = React.useState(0)
  const [copiedKey, setCopiedKey] = React.useState(false)
  const [copiedHash, setCopiedHash] = React.useState(false)
  const [eventosAberto, setEventosAberto] = React.useState(true)
  const [impostosAberto, setImpostosAberto] = React.useState(false)
  const [snapshotColeta, setSnapshotColeta] = React.useState<ColetaRow | null>(null)
  const [cache, setCache] = React.useState<{
    coletaId: string | null
    pdf: ColetaPreviewData | null
    xml: ColetaPreviewData | null
  }>({ coletaId: null, pdf: null, xml: null })
  const [carregando, setCarregando] = React.useState<FormatoColeta | null>(null)
  const [erro, setErro] = React.useState<string | null>(null)
  const [eventos, setEventos] = React.useState<NfseEventItem[]>([])
  const [eventosCarregando, setEventosCarregando] = React.useState(false)
  const canvasRef = React.useRef<HTMLDivElement | null>(null)
  const seedAplicadaRef = React.useRef<string | null>(null)

  // Snapshot congelado na abertura (mesmo regime do modal DF-e).
  React.useEffect(() => {
    if (!coletaProp) {
      setSnapshotColeta(null)
      return
    }
    if (snapshotColeta?.id !== coletaProp.id) setSnapshotColeta(coletaProp)
    // Só na abertura/troca de nota — ver DF-e.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coletaProp?.id])

  const coleta =
    coletaProp && snapshotColeta && snapshotColeta.id === coletaProp.id
      ? snapshotColeta
      : coletaProp
  const coletaId = coletaProp?.id ?? null

  // Reset ao abrir/trocar de nota.
  React.useEffect(() => {
    if (!coletaId) return
    setTab(formato ?? (coletaProp?.pdfRelativePath ? 'pdf' : 'xml'))
    setZoom(100)
    setFitWidth(false)
    setCopiedKey(false)
    setCopiedHash(false)
    setEventosAberto(true)
    setCache({ coletaId, pdf: null, xml: null })
    setErro(null)
    seedAplicadaRef.current = null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coletaId])

  // Seed vinda do pai (PDF recém-regenerado na gestão): entra no cache local.
  React.useEffect(() => {
    if (!data || !coletaId) return
    const chaveSeed = `${coletaId}:${data.name}:${data.bytesBase64.length}`
    if (seedAplicadaRef.current === chaveSeed) return
    seedAplicadaRef.current = chaveSeed
    const tipo: FormatoColeta =
      data.mime.includes('pdf') || /\.pdf$/i.test(data.name) ? 'pdf' : 'xml'
    setCache((prev) => (prev.coletaId === coletaId ? { ...prev, [tipo]: data } : prev))
    setTab(tipo)
  }, [data, coletaId])

  const caminhoDoFormato = React.useCallback(
    (f: FormatoColeta): string | null =>
      f === 'pdf' ? (coleta?.pdfRelativePath ?? null) : (coleta?.xmlRelativePath ?? null),
    [coleta?.pdfRelativePath, coleta?.xmlRelativePath],
  )

  // Busca UMA vez o formato ativo (cache local; imune a invalidações do fundo).
  React.useEffect(() => {
    if (!coletaId || !coleta) return
    const emCache = cache.coletaId === coletaId ? cache[tab] : null
    if (emCache) return
    const path = caminhoDoFormato(tab)
    if (!path) {
      setErro(
        tab === 'pdf'
          ? 'PDF ainda não arquivado para esta nota.'
          : 'XML ainda não disponível para esta nota.',
      )
      return
    }
    let cancelado = false
    setCarregando(tab)
    setErro(null)
    lerArquivoRelativo(path)
      .then((result) => {
        if (cancelado) return
        setCache((prev) => (prev.coletaId === coletaId ? { ...prev, [tab]: result } : prev))
      })
      .catch(() => {
        if (!cancelado) setErro('Não foi possível carregar o arquivo da nota.')
      })
      .finally(() => {
        if (!cancelado) setCarregando(null)
      })
    return () => {
      cancelado = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coletaId, tab, coleta?.pdfRelativePath, coleta?.xmlRelativePath])

  // Eventos absorvidos da nota (uma busca por abertura).
  React.useEffect(() => {
    if (!coletaId) {
      setEventos([])
      return
    }
    let cancelado = false
    setEventosCarregando(true)
    let buscar: Promise<NfseEventItem[]>
    try {
      const api = nfseApi()
      buscar =
        typeof api.coletas.events === 'function'
          ? (api.coletas.events(coletaId) as Promise<NfseEventItem[]>)
          : Promise.resolve([] as NfseEventItem[])
    } catch {
      buscar = Promise.resolve([] as NfseEventItem[])
    }
    Promise.resolve(buscar)
      .then((lista) => {
        if (!cancelado) setEventos(Array.isArray(lista) ? lista : [])
      })
      .catch(() => {
        if (!cancelado) setEventos([])
      })
      .finally(() => {
        if (!cancelado) setEventosCarregando(false)
      })
    return () => {
      cancelado = true
    }
  }, [coletaId])

  // Largura real do canvas para "ajustar à largura" (sem estimativas).
  React.useEffect(() => {
    if (!coletaId || typeof ResizeObserver === 'undefined') return
    const element = canvasRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      setCanvasWidth(entries[0]?.contentRect.width ?? 0)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [coletaId])

  const atual = cache.coletaId === coletaId ? cache[tab] : null
  const carregandoAtual = carregando === tab && !atual

  const previewUrl = React.useMemo(() => {
    if (!atual || atual.mime.includes('xml') || /\.xml$/i.test(atual.name)) return null
    try {
      const bytes = Uint8Array.from(atob(atual.bytesBase64), (c) => c.charCodeAt(0))
      return URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: atual.mime }))
    } catch {
      return null
    }
  }, [atual])

  React.useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
    },
    [previewUrl],
  )

  // XML em UTF-8 (atob sozinho corrompe acentos) e com aviso de corte.
  const xmlTexto = React.useMemo(() => {
    if (!atual || tab !== 'xml') return ''
    const bytes = Uint8Array.from(atob(atual.bytesBase64), (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8').decode(bytes)
  }, [atual, tab])
  const xmlCortado = xmlTexto.length > 20000

  React.useEffect(() => {
    if (!fitWidth || tab !== 'pdf' || canvasWidth <= 0) return
    const next = Math.round((canvasWidth / 794) * 100)
    setZoom(Math.min(200, Math.max(50, next)))
  }, [fitWidth, canvasWidth, tab])

  // A nota do PDF só fica VISÍVEL quando os dados do PDF estão carregados
  // (o iframe só é montado quando o previewUrl existe) e o load do iframe
  // disparou. Não há mais o tempo mínimo do PDF; o XML mantém a regra de
  // tempo mínimo (mesmo regime do DF-e).
  const [iframeProntoKey, setIframeProntoKey] = React.useState<string | null>(null)
  const [tempoXmlKey, setTempoXmlKey] = React.useState<string | null>(null)
  const chaveVisualPdf = `${coletaId ?? ''}:pdf:${atual?.name ?? ''}`
  const chaveVisualXml = `${coletaId ?? ''}:xml:${atual?.name ?? ''}`
  React.useEffect(() => {
    const t = window.setTimeout(() => setTempoXmlKey(chaveVisualXml), PREVIEW_MIN_MS)
    return () => window.clearTimeout(t)
  }, [chaveVisualXml])
  const pdfVisivel = iframeProntoKey === chaveVisualPdf
  const xmlVisivel = tempoXmlKey === chaveVisualXml

  if (!coleta) return null

  const direcao = direcaoDaColeta(coleta)
  const tipo = coleta.tipoDocumento ?? 'nfse'
  const descricaoTipo =
    tipo === 'evento'
      ? ' Este XML é um evento da NFS-e, não a nota. Não há DANFSe para ele.'
      : tipo === 'outro'
        ? ' Este XML não é uma NFS-e. Não há DANFSe para ele.'
        : tipo === 'indeterminado'
          ? ' O XML arquivado não pôde ser classificado; o conteúdo bruto está abaixo.'
          : ''
  const titulo =
    tipo === 'evento'
      ? `Evento da NFS-e${coleta.numero ? ` nº ${coleta.numero}` : ''}`
      : tipo === 'outro'
        ? 'Documento sem representação de nota'
        : tipo === 'indeterminado'
          ? `Documento não classificado${coleta.numero ? ` nº ${coleta.numero}` : ''}`
          : 'Visualização da Nota de Serviço'
  const pdfLabel =
    coleta.pdfOrigem === 'oficial'
      ? 'DANFSe oficial (ADN)'
      : coleta.pdfOrigem === 'auxiliar'
        ? 'DANFSe auxiliar'
        : '—'
  const isPdfTab = tab === 'pdf'

  const handleCopyKey = async () => {
    try {
      await navigator.clipboard.writeText(coleta.chaveAcesso)
      setCopiedKey(true)
      window.setTimeout(() => setCopiedKey(false), 2000)
    } catch {
      toast.error('Não foi possível copiar a chave de acesso')
    }
  }

  const handleCopyHash = async () => {
    if (!coleta.xmlSha256) return
    try {
      await navigator.clipboard.writeText(coleta.xmlSha256)
      setCopiedHash(true)
      window.setTimeout(() => setCopiedHash(false), 2000)
    } catch {
      toast.error('Não foi possível copiar o SHA-256')
    }
  }

  const baixar = async (path: string | null, rotulo: string) => {
    if (!path) {
      toast.info(`${rotulo} ainda não disponível para esta nota.`)
      return
    }
    try {
      await baixarArquivoRelativo(path)
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : 'Falha ao baixar o arquivo.')
    }
  }

  return (
    <>
      <Dialog
        open={coleta !== null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogContent className="flex h-[min(92vh,860px)] w-[calc(100vw-2rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 gap-1 border-b border-[var(--pv-border)] px-5 py-3 pr-14">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="default">NFS-e</Badge>
              <Badge variant={direcaoBadgeVariant(direcao)}>{DIRECAO_LABEL[direcao]}</Badge>
              <NfseStateBadge state={coleta.situacao} />
              <span className="text-[11px] font-medium text-[var(--pv-muted)]">
                Nº {coleta.numero ?? '—'}
                {coleta.competencia ? ` · Competência ${coleta.competencia}` : ''}
              </span>
            </div>
            <DialogTitle className="mt-0.5 flex items-center gap-2 text-base">
              <FileText className="h-4 w-4 text-[var(--pv-accent)]" />
              {titulo}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Conferência do documento fiscal.{descricaoTipo}
              {atual?.truncated ? ' Prévia limitada aos primeiros 10 MB.' : ''}
              {coleta.pdfOrigem === 'oficial' && isPdfTab
                ? ' DANFSe padrão nacional (ADN).'
                : coleta.pdfOrigem === 'auxiliar' && isPdfTab
                  ? ' DANFSe auxiliar (gerado localmente a partir do XML).'
                  : ''}
            </DialogDescription>
          </DialogHeader>

          <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,35%)] lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-1 xl:grid-cols-[minmax(0,1fr)_340px]">
            {/* Visualizador à esquerda */}
            <section
              aria-label="Visualizador da nota de serviço"
              className="flex min-h-0 min-w-0 flex-col lg:border-r lg:border-[var(--pv-border)]"
            >
              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--pv-border)] bg-[var(--pv-panel)] px-2">
                <div className="flex min-w-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant={tab === 'pdf' ? 'default' : 'secondary'}
                    className="h-7 px-2 text-[11px]"
                    disabled={!coleta.pdfRelativePath && cache.coletaId !== coletaId}
                    onClick={() => setTab('pdf')}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    PDF
                  </Button>
                  <Button
                    size="sm"
                    variant={tab === 'xml' ? 'default' : 'secondary'}
                    className="h-7 px-2 text-[11px]"
                    disabled={!coleta.xmlRelativePath && cache.coletaId !== coletaId}
                    onClick={() => setTab('xml')}
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    XML
                  </Button>
                </div>

                <div
                  className="flex items-center gap-0.5"
                  role="group"
                  aria-label="Controles de zoom"
                >
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={zoom <= 50 || !isPdfTab}
                    onClick={() => {
                      setFitWidth(false)
                      setZoom((v) => Math.max(50, v - 25))
                    }}
                    aria-label="Diminuir zoom"
                    title="Diminuir zoom"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </Button>
                  <button
                    type="button"
                    onClick={() => {
                      setFitWidth(false)
                      setZoom(100)
                    }}
                    className="min-w-12 rounded-md px-1.5 py-1 text-[11px] font-semibold tabular-nums text-[var(--pv-text)] hover:bg-[var(--pv-panel-2)] focus-visible:ring-2 focus-visible:ring-brand-500"
                    aria-label={`Zoom ${zoom}%. Restaurar 100%`}
                    title="Restaurar 100%"
                  >
                    {zoom}%
                  </button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={zoom >= 200 || !isPdfTab}
                    onClick={() => {
                      setFitWidth(false)
                      setZoom((v) => Math.min(200, v + 25))
                    }}
                    aria-label="Aumentar zoom"
                    title="Aumentar zoom"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant={fitWidth ? 'secondary' : 'ghost'}
                    disabled={!isPdfTab}
                    aria-pressed={fitWidth}
                    onClick={() => setFitWidth((v) => !v)}
                    aria-label="Ajustar à largura"
                    title={isPdfTab ? 'Ajustar à largura' : 'Indisponível fora do PDF'}
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div
                ref={canvasRef}
                className="pv-scroll relative min-h-0 flex-1 overflow-auto overscroll-contain bg-[var(--pv-inset)] p-3"
              >
                {carregandoAtual ? (
                  <PreviewLoadingAnimation
                    label={
                      tab === 'pdf'
                        ? 'Gerando pré-visualização da DANFSe…'
                        : 'Gerando pré-visualização do XML…'
                    }
                    className="h-full"
                  />
                ) : atual && tab === 'pdf' ? (
                  previewUrl ? (
                    <iframe
                      title={`DANFSe ${coleta.chaveAcesso}`}
                      src={previewUrl}
                      onLoad={() => setIframeProntoKey(chaveVisualPdf)}
                      style={{ zoom: zoom / 100 }}
                      className={`h-full min-h-[320px] w-full border-0 bg-white transition-opacity duration-150 ${pdfVisivel ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
                    />
                  ) : (
                    <div className="flex h-full min-h-[240px] items-center justify-center text-sm text-[var(--pv-muted)]">
                      {erro ?? 'PDF não pôde ser exibido.'}
                    </div>
                  )
                ) : atual && tab === 'xml' && !xmlVisivel ? (
                  <PreviewLoadingAnimation
                    label="Gerando pré-visualização do XML…"
                    className="h-full"
                  />
                ) : atual && tab === 'xml' ? (
                  <>
                    <pre
                      aria-label={tipo === 'evento' ? 'XML do evento' : 'XML do documento'}
                      className="min-h-[240px] overflow-auto rounded-lg bg-[var(--pv-panel)] p-4 font-mono leading-relaxed text-[var(--pv-text)]"
                      style={{ fontSize: `${(12 * zoom) / 100}px` }}
                    >
                      {xmlTexto.slice(0, 20000)}
                    </pre>
                    {xmlCortado ? (
                      <p className="mt-2 text-xs text-[var(--pv-muted)]">
                        Exibindo os primeiros 20.000 caracteres. Baixe o XML para ver o arquivo
                        completo.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <div className="flex h-full min-h-[240px] items-center justify-center text-sm text-[var(--pv-muted)]">
                    {erro ??
                      (tab === 'pdf'
                        ? 'PDF ainda não arquivado para esta nota.'
                        : 'XML ainda não disponível para esta nota.')}
                  </div>
                )}
              </div>
            </section>

            {/* Detalhes à direita do visualizador */}
            <aside
              aria-label="Detalhes da nota de serviço"
              className="pv-scroll min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain border-t border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 lg:border-t-0"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Status da nota
                </span>
                <NfseStateBadge state={coleta.situacao} />
              </div>

              <div className="mt-2.5 flex items-baseline justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                    Valor total
                  </p>
                  <p className="pv-num truncate text-xl font-bold text-[var(--pv-text)]">
                    {formatValorNfseCentavos(coleta.valorCentavos)}
                  </p>
                </div>
                <Badge variant="secondary" className="shrink-0">
                  {pdfLabel}
                </Badge>
              </div>

              <dl className="mt-3 space-y-2.5 border-t border-[var(--pv-border-subtle)] pt-3">
                <Detail label="Competência" value={coleta.competencia ?? '—'} />
                <div className="min-w-0">
                  <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                    Chave de acesso
                  </dt>
                  <dd className="mt-0.5 flex items-start gap-1.5">
                    <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed text-[var(--pv-text)]">
                      {coleta.chaveAcesso}
                    </code>
                    <button
                      type="button"
                      onClick={() => void handleCopyKey()}
                      className="shrink-0 rounded p-1 text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
                      aria-label="Copiar chave de acesso"
                      title="Copiar chave de acesso"
                    >
                      {copiedKey ? (
                        <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </dd>
                </div>
              </dl>

              <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Identificação fiscal
                </p>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                  <Detail label="Modelo" value="NFS-e" />
                  <Detail label="Direção" value={DIRECAO_LABEL[direcao]} />
                  <Detail label="Número" value={coleta.numero ?? '—'} />
                  <Detail label="Competência" value={coleta.competencia ?? '—'} />
                  <Detail
                    label="Origem"
                    value={coleta.origem === 'api' ? 'SEFIN (API)' : 'Importado'}
                  />
                  <Detail label="Situação SEFAZ" value={coleta.situacao} mono />
                  <Detail label="Coletada em" value={formatDataHora(coleta.createdAt)} />
                  <Detail label="Documento (PDF)" value={pdfLabel} />
                </dl>
              </div>

              <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => setImpostosAberto(true)}
                  aria-haspopup="dialog"
                  disabled={!coleta.xmlRelativePath}
                  title={
                    coleta.xmlRelativePath
                      ? 'Visualizar impostos da nota'
                      : 'XML ainda não disponível para esta nota'
                  }
                  className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-[var(--pv-panel-2)] focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ReceiptText className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" />
                    <span className="truncate text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                      Visualizar impostos
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)]" />
                </button>
              </div>

              <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Partes
                </p>
                <dl className="mt-2 space-y-2.5">
                  <Party
                    label="Prestador (emitente)"
                    name={coleta.emitenteNome}
                    cnpj={coleta.emitenteDocumento}
                  />
                  <Party label="Empresa do acervo" name={coleta.clientName} cnpj={null} />
                </dl>
              </div>

              <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => setEventosAberto((v) => !v)}
                  aria-expanded={eventosAberto}
                  aria-controls="nfse-eventos-lista"
                  className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-[var(--pv-panel-2)] focus-visible:ring-2 focus-visible:ring-brand-500"
                  title={eventosAberto ? 'Recolher eventos da nota' : 'Mostrar eventos da nota'}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <History className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" />
                    <span className="truncate text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                      Eventos da nota
                    </span>
                    {eventos.length ? <Badge variant="secondary">{eventos.length}</Badge> : null}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-[var(--pv-muted)] transition-transform ${eventosAberto ? 'rotate-180' : ''}`}
                    aria-hidden
                  />
                </button>
                {eventosAberto ? (
                  eventosCarregando ? (
                    <p className="mt-2 px-1 text-xs text-[var(--pv-muted)]" role="status">
                      Carregando eventos…
                    </p>
                  ) : eventos.length > 0 ? (
                    <ol
                      id="nfse-eventos-lista"
                      aria-label="Eventos da nota"
                      className="mt-2 space-y-2"
                    >
                      {eventos.map((evento) => {
                        const statusEvento = nfseEventoStatusDisplay(evento.status)
                        return (
                          <li
                            key={evento.id}
                            className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-2"
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-[var(--pv-text)]">
                                {nfseEventoLabel(evento.tpEvento, evento.descricaoEvento)}
                              </span>
                              <Badge variant={statusEvento.variant}>{statusEvento.label}</Badge>
                              {evento.efeito === 'cancelada' ? (
                                <Badge variant="danger">Cancelou a nota</Badge>
                              ) : evento.efeito === 'substituida' ? (
                                <Badge variant="warning">Substituiu a nota</Badge>
                              ) : null}
                            </div>
                            <p className="mt-1 text-[10px] text-[var(--pv-muted)]">
                              {formatDataHora(evento.dataEvento)} · Seq. {evento.nSeqEvento ?? '—'}
                              {evento.nsu ? ` · NSU ${evento.nsu}` : ''}
                            </p>
                            {evento.descricaoEvento ? (
                              <p className="mt-1 text-[11px] text-[var(--pv-text)]">
                                {evento.descricaoEvento}
                              </p>
                            ) : null}
                            {evento.temXml ? (
                              <p className="mt-0.5 text-[10px] text-[var(--pv-muted)]">
                                XML do evento preservado no acervo.
                              </p>
                            ) : null}
                          </li>
                        )
                      })}
                    </ol>
                  ) : (
                    <p id="nfse-eventos-lista" className="mt-2 px-1 text-xs text-[var(--pv-muted)]">
                      Nenhum evento registrado para esta nota.
                    </p>
                  )
                ) : null}
              </div>

              <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Integridade
                </p>
                <div className="mt-1.5 flex items-start gap-1.5">
                  <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--pv-success)]" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[11px] font-medium text-[var(--pv-success)]">
                      Verificado no repositório local
                    </p>
                    <p
                      className="mt-0.5 break-all font-mono text-[10px] text-[var(--pv-muted)]"
                      title={coleta.xmlSha256 ?? undefined}
                    >
                      {coleta.xmlSha256
                        ? `SHA-256 ${coleta.xmlSha256.slice(0, 16)}…${coleta.xmlSha256.slice(-8)}`
                        : 'SHA-256 não registrado'}
                    </p>
                  </div>
                  {coleta.xmlSha256 ? (
                    <button
                      type="button"
                      onClick={() => void handleCopyHash()}
                      className="shrink-0 rounded p-1 text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
                      aria-label="Copiar SHA-256"
                      title="Copiar SHA-256"
                    >
                      {copiedHash ? (
                        <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </button>
                  ) : null}
                </div>
              </div>
            </aside>
          </div>

          <DialogFooter className="mx-0 mb-0 shrink-0 gap-2 border-t border-[var(--pv-border)] bg-[var(--pv-panel-2)] px-5 py-3 sm:justify-between">
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--pv-muted)]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--pv-success)]" />
              <span className="truncate">
                Arquivo auditado no repositório local
                {coleta.xmlSha256 ? ` · SHA-256: ${coleta.xmlSha256.slice(0, 12)}…` : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!coleta.xmlRelativePath}
                onClick={() => void baixar(coleta.xmlRelativePath, 'XML')}
              >
                <FileCode2 className="h-4 w-4" />
                Baixar XML
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={!coleta.pdfRelativePath}
                onClick={() => void baixar(coleta.pdfRelativePath, 'PDF')}
              >
                <Download className="h-4 w-4" />
                Baixar PDF (DANFSe)
              </Button>
              <Button size="sm" onClick={onClose}>
                Fechar
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <NfseImpostosDialog
        open={impostosAberto}
        onOpenChange={setImpostosAberto}
        xmlPath={coleta?.xmlRelativePath ?? null}
        chaveAcesso={coleta?.chaveAcesso ?? ''}
      />
    </>
  )
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        {label}
      </dt>
      <dd
        className={`mt-0.5 break-words text-xs text-[var(--pv-text)] ${mono ? 'font-mono text-[11px]' : ''}`}
      >
        {value}
      </dd>
    </div>
  )
}

function Party({
  label,
  name,
  cnpj,
}: {
  label: string
  name: string | null | undefined
  cnpj: string | null | undefined
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
        {label}
      </dt>
      <dd className="mt-0.5 text-xs font-medium text-[var(--pv-text)] [overflow-wrap:anywhere]">
        {name || '—'}
      </dd>
      <dd className="font-mono text-[10px] text-[var(--pv-muted)]">{formatCnpjFull(cnpj)}</dd>
    </div>
  )
}
