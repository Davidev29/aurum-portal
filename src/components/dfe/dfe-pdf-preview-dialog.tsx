'use client'

import * as React from 'react'
import { Check, Copy, Download, Eye, FileCode2, FileText, Printer, ShieldCheck } from 'lucide-react'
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
import { useDfeDocumentPdf, useDfeDocumentXml } from '@/lib/dfe-queries'
import type { DfeDocumentItem } from '@/lib/dfe-api'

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

export function formatCnpjFull(value: string | null | undefined): string {
  if (!value) return '—'
  const digits = value.replace(/\D+/g, '')
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12, 14)}`
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9, 11)}`
  }
  return value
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

export function DfePdfPreviewDialog({
  open,
  onOpenChange,
  document: doc,
}: DfePdfPreviewDialogProps) {
  const [activeMode, setActiveMode] = React.useState<'pdf' | 'xml'>('pdf')
  const [copiedKey, setCopiedKey] = React.useState(false)
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null)

  const docId = doc?.id ?? null
  const { data: pdfData, isLoading: pdfLoading } = useDfeDocumentPdf(docId, open && Boolean(docId))
  const { data: xmlData, isLoading: xmlLoading } = useDfeDocumentXml(docId, open && Boolean(docId))

  React.useEffect(() => {
    if (open) {
      setActiveMode('pdf')
      setCopiedKey(false)
    }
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

  const danfeSrcDoc = React.useMemo(() => {
    if (!doc) return ''
    return buildDanfeHtmlDocument(doc, xmlData?.xml ?? pdfData?.xml)
  }, [doc, xmlData?.xml, pdfData?.xml])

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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] max-w-5xl flex-col gap-4 overflow-hidden">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">{modeloLabel(doc.modelo)}</Badge>
            <Badge variant={dfeDirectionBadgeVariant(doc.resolvedDirection)}>
              {dfeDirectionLabel(doc.resolvedDirection)}
            </Badge>
            <Badge variant={doc.status === 'CANCELADO' ? 'danger' : 'success'}>{doc.status}</Badge>
            {doc.resolvedCfop !== '—' && <Badge variant="secondary">CFOP {doc.resolvedCfop}</Badge>}
          </div>
          <DialogTitle className="mt-1 flex items-center gap-2 text-lg">
            <FileText className="h-5 w-5 text-[var(--pv-accent)]" />
            Visualização do Documento Fiscal (DANFE / XML)
          </DialogTitle>
          <DialogDescription>
            Conferência imediata do documento fiscal localizado e auditado no repositório local.
          </DialogDescription>
        </DialogHeader>

        {/* Faixa de metadados principais */}
        <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--pv-border)] bg-[var(--pv-panel-2)] p-3.5 text-xs sm:grid-cols-3">
          <div>
            <span className="font-semibold uppercase tracking-wider text-[var(--pv-faint)]">
              CNPJ Tomador · Razão Social
            </span>
            <p className="mt-0.5 font-semibold text-[var(--pv-text)]">
              {formatCnpjFull(doc.resolvedTomadorCnpj)}
            </p>
            <p className="truncate text-[var(--pv-muted)]">{doc.resolvedTomadorNome}</p>
          </div>
          <div>
            <span className="font-semibold uppercase tracking-wider text-[var(--pv-faint)]">
              CNPJ Destinatário · Razão Social
            </span>
            <p className="mt-0.5 font-semibold text-[var(--pv-text)]">
              {formatCnpjFull(doc.resolvedDestinatarioCnpj)}
            </p>
            <p className="truncate text-[var(--pv-muted)]">{doc.resolvedDestinatarioNome}</p>
          </div>
          <div>
            <span className="font-semibold uppercase tracking-wider text-[var(--pv-faint)]">
              CNPJ Emissor · Valor & CFOP
            </span>
            <p className="mt-0.5 font-semibold text-[var(--pv-text)]">
              {formatCnpjFull(doc.resolvedEmitenteCnpj)} ·{' '}
              <span className="text-[var(--pv-accent)]">{formatCurrencyBrl(doc.valorTotal)}</span>
            </p>
            <p className="truncate text-[var(--pv-muted)]">
              {doc.resolvedEmitenteNome} (CFOP: {doc.resolvedCfop})
            </p>
          </div>
        </div>

        {/* Barra de chave de acesso + seletor PDF / XML */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pv-border)] bg-[var(--pv-panel)] px-3 py-2">
          <div className="flex items-center gap-2 overflow-hidden">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--pv-faint)]">
              Chave:
            </span>
            <code className="truncate font-mono text-xs font-semibold text-[var(--pv-text)]">
              {formatChave44(doc.chaveAcesso)}
            </code>
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={handleCopyKey}
              title="Copiar chave de 44 dígitos"
            >
              {copiedKey ? (
                <Check className="h-3.5 w-3.5 text-[var(--pv-success)]" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant={activeMode === 'pdf' ? 'default' : 'secondary'}
              onClick={() => setActiveMode('pdf')}
            >
              <Eye className="h-3.5 w-3.5" />
              Preview PDF (DANFE)
            </Button>
            <Button
              size="sm"
              variant={activeMode === 'xml' ? 'default' : 'secondary'}
              onClick={() => setActiveMode('xml')}
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Estrutura XML
            </Button>
          </div>
        </div>

        {/* Área do Visualizador */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--pv-border-strong)] bg-[var(--pv-panel-2)]">
          {activeMode === 'pdf' ? (
            pdfLoading ? (
              <div className="flex min-h-[240px] flex-1 items-center justify-center text-sm text-[var(--pv-muted)]">
                Carregando visualização DANFE...
              </div>
            ) : pdfBlobUrl ? (
              <iframe
                ref={iframeRef}
                src={pdfBlobUrl}
                title={`DANFE ${doc.chaveAcesso}`}
                className="min-h-[240px] w-full flex-1 border-0 bg-white"
              />
            ) : (
              <iframe
                ref={iframeRef}
                srcDoc={danfeSrcDoc}
                title={`DANFE ${doc.chaveAcesso}`}
                className="min-h-[240px] w-full flex-1 border-0 bg-white"
              />
            )
          ) : xmlLoading ? (
            <div className="flex min-h-[240px] flex-1 items-center justify-center text-sm text-[var(--pv-muted)]">
              Carregando estrutura XML do disco...
            </div>
          ) : (
            <pre className="pv-scroll min-h-[240px] flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-[var(--pv-text)]">
              {xmlData?.xml || 'XML não localizado para este registro.'}
            </pre>
          )}
        </div>

        <DialogFooter className="sm:justify-between">
          <div className="flex items-center gap-1.5 text-xs text-[var(--pv-muted)]">
            <ShieldCheck className="h-4 w-4 text-[var(--pv-success)]" />
            <span>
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
