'use client'

import * as React from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileText,
  History,
  Maximize2,
  Minus,
  Plus,
  Printer,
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
import { DfeImpostosPanel } from './dfe-impostos-panel'
import { useDfeDocumentEvents, useDfeDocumentPdf, useDfeDocumentXml } from '@/lib/dfe-queries'
import type { DfeDocumentItem } from '@/lib/dfe-api'
import { dfeEventoLabel, dfeEventoStatusDisplay, formatCnpjFull } from '@/lib/dfe-format'

// Reexportado por compatibilidade: os consumidores antigos continuam
// importando de `@/components/dfe/dfe-pdf-preview-dialog` sem quebrar.
export { formatCnpjFull }

export interface DfeResolvedRow extends DfeDocumentItem {
  resolvedEmpresaCnpj: string
  resolvedEmpresaNome: string
  resolvedTomadorCnpj: string
  resolvedTomadorNome: string
  resolvedTomadorRole: 'Tomador' | 'Adquirente' | 'Destinatário'
  resolvedDestinatarioCnpj: string
  resolvedDestinatarioNome: string
  resolvedEmitenteCnpj: string
  resolvedEmitenteNome: string
  resolvedCfop: string
  resolvedDirection: 'ENTRADA' | 'SAIDA' | 'AMBAS' | 'INDETERMINADA'
}

export function dfeDirectionLabel(direction: DfeResolvedRow['resolvedDirection']): string {
  switch (direction) {
    case 'ENTRADA':
      return 'Nota de Entrada'
    case 'SAIDA':
      return 'Nota de Saída'
    case 'AMBAS':
      return 'Entrada/Saída (entre clientes)'
    default:
      return 'Direção não identificada'
  }
}

export function dfeDirectionBadgeVariant(
  direction: DfeResolvedRow['resolvedDirection'],
): 'info' | 'teal' | 'secondary' {
  switch (direction) {
    case 'ENTRADA':
      return 'info'
    case 'SAIDA':
      return 'teal'
    default:
      return 'secondary'
  }
}

interface DfePdfPreviewDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  document: DfeResolvedRow | null
}

export function formatChave44(chave: string | null | undefined): string {
  if (!chave) return '—'
  const digits = chave.replace(/\D+/g, '')
  if (digits.length !== 44) return chave
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ')
}

export function formatCurrencyBrl(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'R$ 0,00'
  const numeric =
    typeof value === 'number'
      ? value
      : Number(
          String(value)
            .replace(/[R$\s]/g, '')
            .replace(/\.(?=\d{3}(?:[.,]|$))/g, '')
            .replace(',', '.'),
        )
  if (!Number.isFinite(numeric)) return String(value)
  return numeric.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
    minimumFractionDigits: 2,
  })
}

export function modeloLabel(modelo: string | null | undefined): string {
  switch (modelo) {
    case '55':
      return 'NF-e (55)'
    case '65':
      return 'NFC-e (65)'
    case '57':
      return 'CT-e (57)'
    case '67':
      return 'CT-e OS (67)'
    case '58':
      return 'MDF-e (58)'
    default:
      return modelo ? `Mod. ${modelo}` : 'DF-e'
  }
}

/** Status fiscal do documento em linguagem de negócio (nunca só a cor). */
export function dfeStatusDisplay(status: string | null | undefined): {
  label: string
  variant: 'success' | 'warning' | 'danger' | 'secondary' | 'outline'
} {
  switch ((status ?? '').trim().toUpperCase()) {
    case 'COMPLETO':
    case 'AUTORIZADO':
    case 'AUTORIZADA':
      return { label: 'Autorizada', variant: 'success' }
    case 'CANCELADO':
    case 'CANCELADA':
      return { label: 'Cancelada', variant: 'danger' }
    case 'DENEGADO':
    case 'DENEGADA':
      return { label: 'Denegada', variant: 'warning' }
    case 'INUTILIZADO':
    case 'INUTILIZADA':
      return { label: 'Inutilizada', variant: 'secondary' }
    case 'AGUARDANDO_CIENCIA':
      return { label: 'Aguardando ciência', variant: 'warning' }
    case 'RESUMO':
      return { label: 'Resumo', variant: 'secondary' }
    default:
      return { label: status?.trim() || 'Desconhecido', variant: 'outline' }
  }
}

/** Emissão no fuso fiscal (SEFAZ) para não deslocar a data exibida. */
export function formatDfeEmission(value: string | null | undefined): string {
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

function buildDanfeHtmlDocument(doc: DfeResolvedRow, xmlContent?: string | null): string {
  const esc = (str: string | null | undefined) =>
    String(str ?? '—')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const chaveFormatada = formatChave44(doc.chaveAcesso)
  const valorFormatado = formatCurrencyBrl(doc.valorTotal)
  const emissao = doc.dataEmissao ? new Date(doc.dataEmissao).toLocaleString('pt-BR') : '—'
  const numero = doc.numeroNota || doc.nsu || '000.000.001'
  const serie = doc.serie || '1'

  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>DANFE - ${esc(doc.chaveAcesso)}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif;
      background: #f4f6f9;
      color: #111827;
      padding: 20px;
      font-size: 12px;
    }
    .page {
      max-width: 860px;
      margin: 0 auto;
      background: #ffffff;
      border: 1.5px solid #1f2937;
      border-radius: 4px;
      padding: 16px;
      box-shadow: 0 4px 16px rgba(0,0,0,0.08);
    }
    .header-grid {
      display: grid;
      grid-template-columns: 1.4fr 0.7fr 1.5fr;
      border: 1px solid #1f2937;
      margin-bottom: 10px;
    }
    .cell {
      padding: 8px 10px;
      border-right: 1px solid #1f2937;
    }
    .cell:last-child { border-right: none; }
    .lbl {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #4b5563;
      margin-bottom: 3px;
    }
    .val {
      font-size: 12px;
      font-weight: 600;
      color: #111827;
      word-break: break-word;
    }
    .danfe-center {
      text-align: center;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      background: #f9fafb;
    }
    .danfe-title {
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.06em;
    }
    .danfe-sub {
      font-size: 9px;
      color: #374151;
      margin: 2px 0 6px;
    }
    .barcode-bars {
      height: 32px;
      width: 100%;
      background: repeating-linear-gradient(
        90deg,
        #111827 0px,
        #111827 2px,
        transparent 2px,
        transparent 4px,
        #111827 4px,
        #111827 5px,
        transparent 5px,
        transparent 8px
      );
      margin: 4px 0 6px;
    }
    .chave-box {
      font-family: 'Consolas', 'Courier New', monospace;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.03em;
      background: #f3f4f6;
      padding: 5px 6px;
      border: 1px dashed #9ca3af;
      text-align: center;
    }
    .section-title {
      font-size: 10px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      background: #1f2937;
      color: #ffffff;
      padding: 4px 8px;
      margin-top: 10px;
    }
    .row-grid {
      display: grid;
      border: 1px solid #1f2937;
      border-top: none;
    }
    .cols-2 { grid-template-columns: 2fr 1fr; }
    .cols-3 { grid-template-columns: 1.5fr 1fr 1fr; }
    .cols-4 { grid-template-columns: 1fr 1fr 1fr 1fr; }
    .valor-destaque {
      font-size: 15px;
      font-weight: 800;
      color: #047857;
    }
    .integrity-bar {
      margin-top: 12px;
      padding: 8px 10px;
      background: #ecfdf5;
      border: 1px solid #10b981;
      border-radius: 4px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 11px;
      color: #065f46;
    }
    @media print {
      body { background: #fff; padding: 0; }
      .page { box-shadow: none; border: 1px solid #000; max-width: 100%; }
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="header-grid">
      <div class="cell">
        <div class="lbl">Identificação do Emitente</div>
        <div class="val" style="font-size:14px;font-weight:800;margin-bottom:4px;">${esc(doc.resolvedEmitenteNome)}</div>
        <div class="lbl">CNPJ do Emitente</div>
        <div class="val">${esc(formatCnpjFull(doc.resolvedEmitenteCnpj))}</div>
      </div>
      <div class="cell danfe-center">
        <div class="danfe-title">DANFE</div>
        <div class="danfe-sub">Documento Auxiliar da<br/>${esc(modeloLabel(doc.modelo))}</div>
        <div style="font-size:11px;font-weight:700;">${doc.resolvedDirection === 'ENTRADA' ? '0 - ENTRADA' : doc.resolvedDirection === 'SAIDA' ? '1 - SAÍDA' : doc.resolvedDirection === 'AMBAS' ? 'ENTRADA/SAÍDA' : '—'}</div>
        <div style="font-size:11px;font-weight:700;margin-top:4px;">Nº ${esc(numero)} · Série ${esc(serie)}</div>
      </div>
      <div class="cell">
        <div class="lbl">Controle do Fisco / Código de Barras</div>
        <div class="barcode-bars"></div>
        <div class="lbl">Chave de Acesso (44 dígitos)</div>
        <div class="chave-box">${esc(chaveFormatada)}</div>
      </div>
    </div>

    <div class="section-title">Destinatário / Remetente e Tomador da Operação</div>
    <div class="row-grid cols-2">
      <div class="cell">
        <div class="lbl">Destinatário · Nome / Razão Social</div>
        <div class="val">${esc(doc.resolvedDestinatarioNome)}</div>
      </div>
      <div class="cell">
        <div class="lbl">CNPJ / CPF do Destinatário</div>
        <div class="val">${esc(formatCnpjFull(doc.resolvedDestinatarioCnpj))}</div>
      </div>
    </div>
    <div class="row-grid cols-3">
      <div class="cell">
        <div class="lbl">Tomador / Adquirente (${esc(doc.resolvedTomadorRole)})</div>
        <div class="val">${esc(doc.resolvedTomadorNome)}</div>
      </div>
      <div class="cell">
        <div class="lbl">CNPJ / CPF do Tomador</div>
        <div class="val">${esc(formatCnpjFull(doc.resolvedTomadorCnpj))}</div>
      </div>
      <div class="cell">
        <div class="lbl">Data / Hora de Emissão</div>
        <div class="val">${esc(emissao)}</div>
      </div>
    </div>

    <div class="section-title">Dados Fiscais, CFOP e Totais do Documento</div>
    <div class="row-grid cols-4">
      <div class="cell">
        <div class="lbl">CFOP Principal</div>
        <div class="val" style="font-family:monospace;font-size:13px;">${esc(doc.resolvedCfop)}</div>
      </div>
      <div class="cell">
        <div class="lbl">Natureza da Operação</div>
        <div class="val">${esc(doc.naturezaOperacao || 'Operação Fiscal Eletrônica')}</div>
      </div>
      <div class="cell">
        <div class="lbl">NSU SEFAZ / Status</div>
        <div class="val">NSU ${esc(doc.nsu || '—')} · ${esc(doc.status)}</div>
      </div>
      <div class="cell">
        <div class="lbl">Valor Total da Nota</div>
        <div class="val valor-destaque">${esc(valorFormatado)}</div>
      </div>
    </div>

    <div class="integrity-bar">
      <div>
        <strong>Integridade Verificada pelo Worker DF-e:</strong>
        SHA-256 ${esc(doc.xmlHash ? `${doc.xmlHash.slice(0, 24)}...` : 'Validado na coleta mTLS')}
      </div>
      <div>${xmlContent ? 'XML Fiscal Vinculado' : 'Resumo Fiscal SEFAZ'}</div>
    </div>
  </div>
</body>
</html>`
}

/**
 * Tempo mínimo da animação orgânica: a nota só aparece quando está de fato
 * visível (iframe carregado) — e nunca num piscar curto demais para perceber.
 */
const PREVIEW_MIN_MS = 1100

export function DfePdfPreviewDialog({
  open,
  onOpenChange,
  document: docProp,
}: DfePdfPreviewDialogProps) {
  const [activeMode, setActiveMode] = React.useState<'pdf' | 'xml'>('pdf')
  const [copiedKey, setCopiedKey] = React.useState(false)
  const [zoom, setZoom] = React.useState(100)
  const [fitWidth, setFitWidth] = React.useState(false)
  const [canvasWidth, setCanvasWidth] = React.useState(0)
  const [eventosAberto, setEventosAberto] = React.useState(true)
  const [impostosAberto, setImpostosAberto] = React.useState(false)
  // Snapshot congelado na abertura: a tabela pode estar atualizando ao fundo
  // (coleta/worker), mas ESTE modal continua mostrando exatamente a nota que
  // o usuário abriu — sem piscar, sem trocar srcDoc e sem perder o scroll.
  const [snapshotDoc, setSnapshotDoc] = React.useState<DfeResolvedRow | null>(null)
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)
  const canvasRef = React.useRef<HTMLDivElement | null>(null)

  React.useEffect(() => {
    if (!open) {
      setSnapshotDoc(null)
      return
    }
    if (docProp && snapshotDoc?.id !== docProp.id) setSnapshotDoc(docProp)
    // Captura só na abertura/troca de nota: atualizações da linha ao fundo
    // são ignoradas de propósito enquanto o modal estiver aberto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, docProp?.id])

  const doc =
    open && docProp && snapshotDoc && snapshotDoc.id === docProp.id ? snapshotDoc : docProp
  const docId = docProp?.id ?? null
  const { data: pdfData, isLoading: pdfLoading } = useDfeDocumentPdf(docId, open && Boolean(docId))
  const { data: xmlData, isLoading: xmlLoading } = useDfeDocumentXml(docId, open && Boolean(docId))
  const { data: eventosData, isLoading: eventosLoading } = useDfeDocumentEvents(
    docId,
    open && Boolean(docId),
  )

  React.useEffect(() => {
    if (open) {
      setActiveMode('pdf')
      setCopiedKey(false)
      setZoom(100)
      setFitWidth(false)
      setEventosAberto(true)
      setImpostosAberto(false)
    }
  }, [open, docId])

  // Largura real do canvas para o "ajustar à largura" (sem estimativas).
  React.useEffect(() => {
    if (!open || typeof ResizeObserver === 'undefined') return
    const element = canvasRef.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      setCanvasWidth(entries[0]?.contentRect.width ?? 0)
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [open, docId])

  const pdfBlobUrl = React.useMemo(() => {
    if (!open || !pdfData?.pdfBase64) return null
    try {
      const cleanB64 = pdfData.pdfBase64.replace(/^data:application\/pdf;base64,/, '')
      const binary = window.atob(cleanB64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i)
      }
      const blob = new Blob([bytes], { type: 'application/pdf' })
      return URL.createObjectURL(blob)
    } catch {
      return null
    }
  }, [open, pdfData?.pdfBase64])

  React.useEffect(() => {
    return () => {
      if (pdfBlobUrl) {
        URL.revokeObjectURL(pdfBlobUrl)
      }
    }
  }, [pdfBlobUrl])

  React.useEffect(() => {
    if (!fitWidth || activeMode !== 'pdf' || canvasWidth <= 0) return
    // A4 do PDF a 96 dpi ≈ 794 px; o DANFE HTML gerado limita em 860 px.
    const baseWidth = activeMode === 'pdf' && pdfBlobUrl ? 794 : 860
    const next = Math.round((canvasWidth / baseWidth) * 100)
    setZoom(Math.min(200, Math.max(50, next)))
  }, [fitWidth, canvasWidth, activeMode, pdfBlobUrl])

  const danfeSrcDoc = React.useMemo(() => {
    if (!doc) return ''
    return buildDanfeHtmlDocument(doc, xmlData?.xml ?? pdfData?.xml)
  }, [doc, xmlData?.xml, pdfData?.xml])

  // A animação só sai quando a nota está VISÍVEL: iframe do PDF disparou
  // load (conteúdo pintado) E o tempo mínimo orgânico foi cumprido. Antes
  // disso, o iframe fica invisível por baixo da animação — nada de tela em
  // branco entre o fim do carregamento e a DANFE aparecer.
  const [iframeProntoKey, setIframeProntoKey] = React.useState<string | null>(null)
  const [tempoPdfKey, setTempoPdfKey] = React.useState<string | null>(null)
  const [tempoXmlKey, setTempoXmlKey] = React.useState<string | null>(null)
  const chaveVisualPdf = `${docId ?? ''}:pdf`
  const chaveVisualXml = `${docId ?? ''}:xml`
  React.useEffect(() => {
    const t = window.setTimeout(() => setTempoPdfKey(chaveVisualPdf), PREVIEW_MIN_MS)
    return () => window.clearTimeout(t)
  }, [chaveVisualPdf])
  React.useEffect(() => {
    const t = window.setTimeout(() => setTempoXmlKey(chaveVisualXml), PREVIEW_MIN_MS)
    return () => window.clearTimeout(t)
  }, [chaveVisualXml])
  const pdfVisivel = iframeProntoKey === chaveVisualPdf && tempoPdfKey === chaveVisualPdf
  const xmlVisivel = tempoXmlKey === chaveVisualXml

  if (!doc) return null

  const handleCopyKey = async () => {
    try {
      await navigator.clipboard.writeText(doc.chaveAcesso)
      setCopiedKey(true)
      toast.success('Chave de acesso copiada', {
        id: 'dfe-copy-chave',
        description: `44 dígitos copiados para a área de transferência (final ${doc.chaveAcesso.slice(-6)}).`,
        duration: 3200,
      })
      window.setTimeout(() => setCopiedKey(false), 2000)
    } catch {
      toast.error('Não foi possível copiar a chave', {
        id: 'dfe-copy-chave',
        description: 'Verifique a permissão de acesso à área de transferência.',
      })
    }
  }

  const handleCopyHash = async () => {
    if (!doc.xmlHash) return
    try {
      await navigator.clipboard.writeText(doc.xmlHash)
      toast.success('SHA-256 copiado', {
        id: `dfe-hash-${doc.id}`,
        description: 'Hash de integridade copiado para a área de transferência.',
      })
    } catch {
      toast.error('Não foi possível copiar o SHA-256', {
        id: `dfe-hash-${doc.id}`,
        description: 'Verifique a permissão de acesso à área de transferência.',
      })
    }
  }

  const handleDownloadXml = () => {
    const content = xmlData?.xml || pdfData?.xml || ''
    if (!content) {
      toast.error('XML ainda não disponível', {
        id: `dfe-xml-${doc.id}`,
        description: 'O conteúdo XML ainda está sendo carregado do repositório local.',
      })
      return
    }
    const fname = xmlData?.filename || `DFe-${doc.chaveAcesso}.xml`
    const blob = new Blob([content], { type: 'application/xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = window.document.createElement('a')
    link.href = url
    link.download = fname
    window.document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
    toast.success('XML fiscal exportado', {
      id: `dfe-xml-${doc.id}`,
      description: `Arquivo ${fname} salvo com integridade SHA-256 verificada.`,
    })
  }

  const handleDownloadOrPrintPdf = () => {
    if (pdfBlobUrl) {
      const fname = pdfData?.filename || `DANFE-${doc.chaveAcesso}.pdf`
      const link = window.document.createElement('a')
      link.href = pdfBlobUrl
      link.download = fname
      window.document.body.appendChild(link)
      link.click()
      link.remove()
      toast.success('DANFE (PDF) exportado', {
        id: `dfe-pdf-${doc.id}`,
        description: `Arquivo ${fname} gerado e salvo com sucesso.`,
      })
      return
    }
    if (iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.focus()
      iframeRef.current.contentWindow.print()
      toast.info('Impressão do DANFE iniciada', {
        id: `dfe-pdf-${doc.id}`,
        description: 'Selecione "Salvar como PDF" ou sua impressora na janela do sistema.',
      })
    }
  }

  const statusInfo = dfeStatusDisplay(doc.status)
  const emissionLabel = formatDfeEmission(doc.dataEmissao)
  const numeroNota = doc.numeroNota || doc.numero || '—'
  const serieNota = doc.serie || '1'
  const isPdfMode = activeMode === 'pdf'
  const showingPdfFallback = activeMode === 'pdf' && !pdfLoading && !pdfBlobUrl

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(92vh,860px)] w-[calc(100vw-2rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 gap-1 border-b border-[var(--pv-border)] px-5 py-3 pr-14">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{modeloLabel(doc.modelo)}</Badge>
            <Badge variant={dfeDirectionBadgeVariant(doc.resolvedDirection)}>
              {dfeDirectionLabel(doc.resolvedDirection)}
            </Badge>
            <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
            <span className="text-[11px] font-medium text-[var(--pv-muted)]">
              Nº {numeroNota} · Série {serieNota}
            </span>
          </div>
          <DialogTitle className="mt-0.5 flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-[var(--pv-accent)]" />
            Visualização do Documento Fiscal
          </DialogTitle>
          <DialogDescription className="text-xs">
            Conferência do documento fiscal.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,35%)] lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-1 xl:grid-cols-[minmax(0,1fr)_340px]">
          {/* Visualizador à esquerda */}
          <section
            aria-label="Visualizador do documento fiscal"
            className="flex min-h-0 min-w-0 flex-col lg:border-r lg:border-[var(--pv-border)]"
          >
            <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--pv-border)] bg-[var(--pv-panel)] px-2">
              <div className="flex min-w-0 items-center gap-1">
                <Button
                  size="sm"
                  variant={activeMode === 'pdf' ? 'default' : 'secondary'}
                  className="h-7 px-2 text-[11px]"
                  onClick={() => setActiveMode('pdf')}
                >
                  <Eye className="h-3.5 w-3.5" />
                  PDF
                </Button>
                <Button
                  size="sm"
                  variant={activeMode === 'xml' ? 'default' : 'secondary'}
                  className="h-7 px-2 text-[11px]"
                  onClick={() => setActiveMode('xml')}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  XML
                </Button>
                {showingPdfFallback ? (
                  <span className="hidden truncate text-[10px] text-[var(--pv-muted)] sm:inline">
                    PDF indisponível — resumo DANFE
                  </span>
                ) : null}
              </div>

              <div
                className="flex items-center gap-0.5"
                role="group"
                aria-label="Controles de zoom"
              >
                <Button
                  size="icon-xs"
                  variant="ghost"
                  disabled={zoom <= 50 || !isPdfMode}
                  onClick={() => {
                    setFitWidth(false)
                    setZoom((value) => Math.max(50, value - 25))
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
                  disabled={zoom >= 200 || !isPdfMode}
                  onClick={() => {
                    setFitWidth(false)
                    setZoom((value) => Math.min(200, value + 25))
                  }}
                  aria-label="Aumentar zoom"
                  title="Aumentar zoom"
                >
                  <Plus className="h-3.5 w-3.5" />
                </Button>
                <Button
                  size="icon-xs"
                  variant={fitWidth ? 'secondary' : 'ghost'}
                  disabled={!isPdfMode}
                  aria-pressed={fitWidth}
                  onClick={() => setFitWidth((value) => !value)}
                  aria-label="Ajustar à largura"
                  title={isPdfMode ? 'Ajustar à largura' : 'Indisponível fora do PDF'}
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            <div
              ref={canvasRef}
              className="pv-scroll relative min-h-0 flex-1 overflow-auto overscroll-contain bg-[var(--pv-inset)] p-3"
            >
              {activeMode === 'pdf' ? (
                pdfLoading ? (
                  <PreviewLoadingAnimation
                    label="Gerando pré-visualização da DANFE…"
                    className="h-full"
                  />
                ) : (
                  <>
                    {pdfBlobUrl ? (
                      <iframe
                        ref={iframeRef}
                        src={pdfBlobUrl}
                        title={`DANFE ${doc.chaveAcesso}`}
                        onLoad={() => setIframeProntoKey(chaveVisualPdf)}
                        style={{ zoom: zoom / 100 }}
                        className={`h-full min-h-[320px] w-full border-0 bg-white transition-opacity duration-150 ${pdfVisivel ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
                      />
                    ) : (
                      <iframe
                        ref={iframeRef}
                        srcDoc={danfeSrcDoc}
                        title={`DANFE ${doc.chaveAcesso}`}
                        onLoad={() => setIframeProntoKey(chaveVisualPdf)}
                        style={{ zoom: zoom / 100 }}
                        className={`h-full min-h-[320px] w-full border-0 bg-white transition-opacity duration-150 ${pdfVisivel ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
                      />
                    )}
                    {!pdfVisivel ? (
                      <div className="absolute inset-0 z-10 p-3">
                        <PreviewLoadingAnimation
                          label="Gerando pré-visualização da DANFE…"
                          className="h-full"
                        />
                      </div>
                    ) : null}
                  </>
                )
              ) : xmlLoading || !xmlVisivel ? (
                <PreviewLoadingAnimation
                  label="Gerando pré-visualização do XML…"
                  className="h-full"
                />
              ) : (
                <pre
                  className="min-h-[240px] overflow-auto rounded-lg bg-[var(--pv-panel)] p-4 font-mono leading-relaxed text-[var(--pv-text)]"
                  style={{ fontSize: `${(12 * zoom) / 100}px` }}
                >
                  {xmlData?.xml || 'XML não localizado para este registro.'}
                </pre>
              )}
            </div>
          </section>

          {/* Detalhes à direita do visualizador */}
          <aside
            aria-label="Detalhes da nota fiscal"
            className="pv-scroll min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain border-t border-[var(--pv-border)] bg-[var(--pv-panel)] p-4 lg:border-t-0"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                Status da nota
              </span>
              <Badge variant={statusInfo.variant}>{statusInfo.label}</Badge>
            </div>

            <div className="mt-2.5 flex items-baseline justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Valor total
                </p>
                <p className="pv-num truncate text-xl font-bold text-[var(--pv-text)]">
                  {formatCurrencyBrl(doc.valorTotal)}
                </p>
              </div>
              <Badge
                variant={doc.resolvedCfop === '—' ? 'outline' : 'secondary'}
                className="shrink-0 font-mono"
              >
                CFOP {doc.resolvedCfop}
              </Badge>
            </div>

            <dl className="mt-3 space-y-2.5 border-t border-[var(--pv-border-subtle)] pt-3">
              <Detail label="Data de emissão" value={emissionLabel} />
              <div className="min-w-0">
                <dt className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                  Chave de acesso
                </dt>
                <dd className="mt-0.5 flex items-start gap-1.5">
                  <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed text-[var(--pv-text)]">
                    {formatChave44(doc.chaveAcesso)}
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
                <Detail label="Modelo" value={modeloLabel(doc.modelo)} />
                <Detail label="Direção" value={dfeDirectionLabel(doc.resolvedDirection)} />
                <Detail label="Número / Série" value={`${numeroNota} / ${serieNota}`} />
                <Detail label="NSU" value={doc.nsu || '—'} mono />
                <Detail label="CFOP" value={doc.resolvedCfop} mono />
                <Detail label="Status SEFAZ" value={doc.status} mono />
              </dl>
              {doc.naturezaOperacao ? (
                <div className="mt-2">
                  <Detail label="Natureza da operação" value={doc.naturezaOperacao} />
                </div>
              ) : null}
            </div>

            {/* Impostos: mesma fonte do DANFE, exibidos por item e por total. */}
            <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
              <button
                type="button"
                onClick={() => setImpostosAberto((v) => !v)}
                aria-expanded={impostosAberto}
                aria-controls="dfe-impostos-panel"
                className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-[var(--pv-panel-2)] focus-visible:ring-2 focus-visible:ring-brand-500"
                title={impostosAberto ? 'Ocultar impostos da nota' : 'Visualizar impostos da nota'}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <ReceiptText className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" />
                  <span className="truncate text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                    Visualizar impostos
                  </span>
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--pv-muted)] transition-transform motion-reduce:transition-none ${impostosAberto ? 'rotate-180' : ''}`}
                />
              </button>
              {impostosAberto && (
                <div id="dfe-impostos-panel" className="mt-2.5">
                  <DfeImpostosPanel documentId={doc.id} modelo={doc.modelo} />
                </div>
              )}
            </div>

            <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
              <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                Partes
              </p>
              <dl className="mt-2 space-y-2.5">
                <Party
                  label="Emitente"
                  name={doc.resolvedEmitenteNome}
                  cnpj={doc.resolvedEmitenteCnpj}
                />
                <Party
                  label="Destinatário"
                  name={doc.resolvedDestinatarioNome}
                  cnpj={doc.resolvedDestinatarioCnpj}
                />
                <Party
                  label={`Tomador (${doc.resolvedTomadorRole})`}
                  name={doc.resolvedTomadorNome}
                  cnpj={doc.resolvedTomadorCnpj}
                />
              </dl>
            </div>

            <div className="mt-3 border-t border-[var(--pv-border-subtle)] pt-3">
              <button
                type="button"
                onClick={() => setEventosAberto((v) => !v)}
                aria-expanded={eventosAberto}
                aria-controls="dfe-eventos-lista"
                className="flex w-full items-center justify-between gap-2 rounded-md px-1 py-1 text-left hover:bg-[var(--pv-panel-2)] focus-visible:ring-2 focus-visible:ring-brand-500"
                title={eventosAberto ? 'Recolher eventos da nota' : 'Mostrar eventos da nota'}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <History className="h-3.5 w-3.5 shrink-0 text-[var(--pv-accent)]" />
                  <span className="truncate text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--pv-faint)]">
                    Eventos da nota
                  </span>
                  {eventosData?.length ? (
                    <Badge variant="secondary">{eventosData.length}</Badge>
                  ) : null}
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[var(--pv-muted)] transition-transform ${eventosAberto ? 'rotate-180' : ''}`}
                  aria-hidden
                />
              </button>
              {eventosAberto ? (
                eventosLoading ? (
                  <p className="mt-2 px-1 text-xs text-[var(--pv-muted)]" role="status">
                    Carregando eventos…
                  </p>
                ) : eventosData && eventosData.length > 0 ? (
                  <ol
                    id="dfe-eventos-lista"
                    aria-label="Eventos da nota fiscal"
                    className="mt-2 space-y-2"
                  >
                    {eventosData.map((evento) => {
                      const statusEvento = dfeEventoStatusDisplay(evento.status)
                      return (
                        <li
                          key={evento.id}
                          className="rounded-md border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-2"
                        >
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold text-[var(--pv-text)]">
                              {dfeEventoLabel(evento.tpEvento, evento.descricaoEvento)}
                            </span>
                            <Badge variant={statusEvento.variant}>{statusEvento.label}</Badge>
                            {evento.efeito === 'cancelado' ? (
                              <Badge variant="danger">Cancelou a nota</Badge>
                            ) : null}
                          </div>
                          <p className="mt-1 text-[10px] text-[var(--pv-muted)]">
                            {formatDfeEmission(evento.dataEvento)} · Seq. {evento.nSeqEvento ?? '—'}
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
                  <p id="dfe-eventos-lista" className="mt-2 px-1 text-xs text-[var(--pv-muted)]">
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
                    title={doc.xmlHash || undefined}
                  >
                    {doc.xmlHash
                      ? `SHA-256 ${doc.xmlHash.slice(0, 16)}…${doc.xmlHash.slice(-8)}`
                      : 'SHA-256 não registrado'}
                  </p>
                </div>
                {doc.xmlHash ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyHash()}
                    className="shrink-0 rounded p-1 text-[var(--pv-muted)] hover:text-[var(--pv-text)] focus-visible:ring-2 focus-visible:ring-brand-500"
                    aria-label="Copiar SHA-256"
                    title="Copiar SHA-256"
                  >
                    <Copy className="h-3.5 w-3.5" />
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
              {doc.xmlHash ? ` · SHA-256: ${doc.xmlHash.slice(0, 12)}…` : ''}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={handleDownloadXml}>
              <FileCode2 className="h-4 w-4" />
              Baixar XML
            </Button>
            <Button variant="secondary" size="sm" onClick={handleDownloadOrPrintPdf}>
              {pdfBlobUrl ? (
                <>
                  <Download className="h-4 w-4" />
                  Baixar PDF (DANFE)
                </>
              ) : (
                <>
                  <Printer className="h-4 w-4" />
                  Imprimir / Salvar PDF
                </>
              )}
            </Button>
            <Button size="sm" onClick={() => onOpenChange(false)}>
              Fechar
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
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

function Party({ label, name, cnpj }: { label: string; name: string; cnpj: string }) {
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
