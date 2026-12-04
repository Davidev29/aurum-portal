import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { AppError } from '../../errors'
import QRCode from 'qrcode'

function tag(xml: string, name: string): string {
  const re = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([^<]*)<\\/(?:\\w+:)?${name}>`, 'i')
  return (re.exec(xml)?.[1] ?? '').trim()
}

function money(value: string): string {
  const n = Number(value.replace(',', '.'))
  return Number.isFinite(n) ? n.toFixed(2) : value
}

/**
 * DANFSe local: PDF gerado pelo próprio sistema (sem dependência do portal).
 * Usa os dados canônicos da nota e do XML assinado — nunca inventa valores
 * fiscais. Em homologação o carimbo SIMULADO é explícito.
 */
export async function renderDanfsePdf(input: Record<string, unknown>): Promise<Buffer> {
  const note = (input.note ?? {}) as Record<string, unknown>
  const xml = typeof input.xml === 'string' ? input.xml : ''
  try {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595, 842]) // A4
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const { width, height } = page.getSize()
    const gray = rgb(0.35, 0.35, 0.35)
    const black = rgb(0.1, 0.1, 0.1)

    page.drawText('DANFSe - Documento Auxiliar da NFS-e', {
      x: 40,
      y: height - 50,
      size: 16,
      font: bold,
      color: black,
    })
    const situacao = String(note.situacao ?? 'processando')
    page.drawText(`Situacao: ${situacao}`, { x: 40, y: height - 72, size: 10, font, color: gray })
    if (/SIM-/.test(String(note.chaveAcesso ?? '')) || situacao === 'homologada') {
      page.drawText('SEM VALOR FISCAL — PRÉVIA/CONFERÊNCIA', {
        x: width - 190,
        y: height - 72,
        size: 10,
        font: bold,
        color: rgb(0.7, 0.2, 0.2),
      })
    }

    const lines: string[] = []
    const cnpj = tag(xml, 'CNPJ')
    const nome = tag(xml, 'xNome')
    const tomaNome = tag(xml, 'xNome')
    const desc = tag(xml, 'xDesc')
    const cTrib = tag(xml, 'cTribNac')
    const nbs = tag(xml, 'NBS') || tag(xml, 'cNBS')
    const vServ = tag(xml, 'vServ')
    const competencia = String(note.competencia ?? tag(xml, 'dCompet'))
    const dpsId = String(note.dpsId ?? tag(xml, 'infDPS').slice(0, 40))
    lines.push(`DPS: ${dpsId}`)
    lines.push(`Competencia: ${competencia}`)
    lines.push(`Prestador: ${nome || cnpj}`)
    lines.push(`Tomador: ${tomaNome}`)
    lines.push(`Descricao: ${desc}`)
    lines.push(`cTribNac: ${cTrib}   NBS: ${nbs}`)
    lines.push(`Valor do servico: R$ ${money(vServ || '0')}`)
    if (note.protocolo) lines.push(`Protocolo: ${String(note.protocolo)}`)
    if (note.chaveAcesso) lines.push(`Chave: ${String(note.chaveAcesso)}`)

    let y = height - 110
    for (const line of lines) {
      page.drawText(line.slice(0, 95), { x: 40, y, size: 10, font, color: black })
      y -= 18
    }
    page.drawText('Documento gerado localmente conforme acervo canonico do sistema.', {
      x: 40,
      y: 50,
      size: 8,
      font,
      color: gray,
    })

    // QR code da chave de acesso (NT 008 v1.02 — consulta pública)
    const chave = String(note.chaveAcesso ?? '').trim()
    if (chave && !chave.startsWith('SIM-') && !chave.startsWith('MOCK-')) {
      try {
        const png = await QRCode.toBuffer(chave, { type: 'png', width: 120, margin: 1 })
        const img = await doc.embedPng(png)
        page.drawImage(img, { x: width - 160, y: height - 200, width: 120, height: 120 })
        page.drawText('QR: consulta pública', {
          x: width - 160,
          y: height - 212,
          size: 7,
          font,
          color: gray,
        })
      } catch {
        // best-effort: não falha a renderização se o QR não puder ser gerado
      }
    }

    const bytes = await doc.save()
    const buf = Buffer.from(bytes)
    if (buf.length === 0) throw new AppError('UNAVAILABLE', 'Falha ao renderizar DANFSE')
    return buf
  } catch (error) {
    if (error instanceof AppError) throw error
    throw new AppError('UNAVAILABLE', 'Falha ao renderizar DANFSE')
  }
}
