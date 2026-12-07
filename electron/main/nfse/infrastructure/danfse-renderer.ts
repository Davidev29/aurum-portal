import { PDFDocument, StandardFonts } from 'pdf-lib'
import { AppError } from '../../errors'

// Vendored: gera o DANFSe v2.0 idêntico ao portal nacional (NT 008/2026).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const danfseNacional = require('./danfse-nacional') as {
  gerarDanfse: (xml: unknown, opts?: Record<string, unknown>) => Promise<Buffer>
}

function fallbackPdf(input: Record<string, unknown>): Promise<Buffer> {
  return (async () => {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const page = doc.addPage([595, 842])
    const { width } = page.getSize()
    const margin = 36
    let y = 800
    page.drawText('DANFSe - Documento Auxiliar da NFS-e (previa)', {
      x: margin,
      y,
      size: 14,
      font: bold,
    })
    y -= 20
    const note = (input.note ?? {}) as Record<string, unknown>
    const xml = typeof input.xml === 'string' ? input.xml : ''
    const chave = String(
      (input as { chaveAcesso?: unknown }).chaveAcesso ?? note.chaveAcesso ?? '',
    ).trim()
    const lines = [
      `Chave de acesso: ${chave || '—'}`,
      `DPS: ${note.dpsId ?? '—'}`,
      `Competência: ${note.competencia ?? '—'}`,
      `Situação: ${note.situacao ?? '—'}`,
      '',
      'Conteúdo do XML (resumo):',
      xml.slice(0, 1200),
    ]
    for (const ln of lines) {
      page.drawText(String(ln).slice(0, 120), { x: margin, y, size: 9, font })
      y -= 12
      if (y < 40) break
    }
    page.drawText('—', { x: width - margin, y: 20, size: 8, font })
    const bytes = await doc.save()
    const buf = Buffer.from(bytes)
    if (buf.length === 0) throw new AppError('UNAVAILABLE', 'Falha ao renderizar DANFSE')
    return buf
  })()
}

export async function renderDanfsePdf(input: Record<string, unknown>): Promise<Buffer> {
  const xml = typeof input.xml === 'string' ? input.xml : ''
  const note = (input.note ?? {}) as Record<string, unknown>
  const situacaoRaw = String(note.situacao ?? '').toLowerCase()
  const situacao =
    situacaoRaw === 'cancelada' || situacaoRaw === 'canceled'
      ? 'cancelada'
      : situacaoRaw === 'substituida' || situacaoRaw === 'substituted'
        ? 'substituida'
        : 'normal'

  // 1) Padrão nacional (NT 008) quando o XML for da NFS-e.
  try {
    return await danfseNacional.gerarDanfse(xml, { situacao })
  } catch {
    // XML não é NFSe (ex.: DPS ou fragmento) — usa fallback.
  }

  // 2) Fallback para entradas sem NFSe (não deve ocorrer em produção).
  return fallbackPdf(input)
}
