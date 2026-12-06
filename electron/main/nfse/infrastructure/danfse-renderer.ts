import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { AppError } from '../../errors'
import QRCode from 'qrcode'

function tag(xml: string, names: string[]): string {
  for (const name of names) {
    const re = new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([^<]*)<\\/(?:\\w+:)?${name}>`, 'i')
    const value = re.exec(xml)?.[1]?.trim()
    if (value) return value
  }
  return ''
}

function money(value: string): string {
  const n = Number(String(value).replace(',', '.'))
  if (!Number.isFinite(n)) return value || '0,00'
  return n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function moneyFromCentavos(value: string | number | null): string {
  if (value === null || value === undefined) return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  return (n / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/**
 * DANFSe - Documento Auxiliar da NFS-e no layout padrão nacional (NT 008).
 *
 * A API oficial de geração do DANFSe foi suspensa (NT 008/2026); a partir de
 * 01/07/2026 a geração passa a ser responsabilidade do emissor. Este renderer
 * produz o documento a partir do XML autorizado, sem depender do portal.
 */
export async function renderDanfsePdf(input: Record<string, unknown>): Promise<Buffer> {
  const note = (input.note ?? {}) as Record<string, unknown>
  const xml = typeof input.xml === 'string' ? input.xml : ''
  const chave = String(note.chaveAcesso ?? tag(xml, ['chNFSe', 'chaveAcesso', 'chAcesso']) ?? '').trim()
  const situacao = String(note.situacao ?? 'processando')
  const isHomologacao = situacao === 'homologada' || /SIM-|MOCK-/i.test(chave)

  try {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const bold = await doc.embedFont(StandardFonts.HelveticaBold)
    const italic = await doc.embedFont(StandardFonts.HelveticaOblique)
    const page = doc.addPage([595, 842]) // A4
    const { width, height } = page.getSize()
    const margin = 36
    let y = height - margin

    const gray = rgb(0.35, 0.35, 0.35)
    const black = rgb(0.08, 0.08, 0.08)
    const blue = rgb(0.05, 0.25, 0.55)
    const red = rgb(0.7, 0.15, 0.15)

    const drawText = (
      text: string,
      x: number,
      yy: number,
      size = 9,
      f = font,
      color = black,
      maxChars = 110,
    ) => {
      page.drawText(String(text ?? '').slice(0, maxChars), { x, y: yy, size, font: f, color })
    }

    const hLine = (yy: number, x1 = margin, x2 = width - margin, thickness = 0.6) => {
      page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness, color: gray })
    }

    const box = (x: number, yy: number, w: number, h: number, title?: string) => {
      page.drawRectangle({ x, y: yy - h, width: w, height: h, borderWidth: 0.7, borderColor: gray })
      if (title) {
        page.drawRectangle({ x, y: yy - 14, width: w, height: 14, color: rgb(0.92, 0.94, 0.98) })
        drawText(title, x + 4, yy - 10, 8, bold, blue)
      }
    }

    // ---------- Cabeçalho ----------
    drawText('DANFSe - Documento Auxiliar da NFS-e', margin, y, 15, bold, blue)
    y -= 16
    drawText('Padrão Nacional - Nota Técnica 008 (SEFIN Nacional)', margin, y, 8.5, italic, gray)
    y -= 10
    hLine(y)
    y -= 6

    // QR Code (consulta pública)
    if (chave && !chave.startsWith('SIM-') && !chave.startsWith('MOCK-')) {
      try {
        const png = await QRCode.toBuffer(`https://www.nfse.gov.br/ConsultaPublica?chave=${chave}`, {
          type: 'png',
          width: 96,
          margin: 1,
          errorCorrectionLevel: 'M',
        })
        const img = await doc.embedPng(png)
        page.drawImage(img, { x: width - margin - 96, y: y - 96, width: 96, height: 96 })
        drawText('QR: consulta pública', width - margin - 96, y - 104, 7, font, gray, 24)
      } catch {
        // best-effort
      }
    }

    // ---------- Chave de acesso ----------
    box(margin, y, width - margin * 2 - 110, 40, 'Chave de acesso da NFS-e (50 posições)')
    const chaveFormatada = chave
      ? chave.replace(/(.{4})/g, '$1 ').trim()
      : '—'
    drawText(chaveFormatada || '—', margin + 4, y - 28, 8.5, font, black, 60)
    y -= 46

    // ---------- Emitente / Tomador ----------
    const cnpjPrest = tag(xml, ['CNPJ']) || tag(xml, ['cpf']) // primeiro CNPJ costuma ser o prestador
    const xNomePrest = tag(xml, ['xNome']) || tag(xml, ['razaoSocial'])
    const cnpjToma = '' // extraído do bloco <toma> quando presente
    const tomaBlock = xml.match(/<(?:\w+:)?toma\b[^>]*>([\s\S]*?)<\/(?:\w+:)?toma>/i)?.[1] ?? ''
    const tomaCnpj = tomaBlock.match(/<(?:\w+:)?(?:CNPJ|CPF)\b[^>]*>([^<]*)<\/(?:\w+:)?(?:CNPJ|CPF)>/i)?.[1]?.trim() ?? ''
    const tomaNome = tomaBlock.match(/<(?:\w+:)?xNome\b[^>]*>([^<]*)<\/(?:\w+:)?xNome>/i)?.[1]?.trim() ?? ''
    const prestBlock = xml.match(/<(?:\w+:)?prest\b[^>]*>([\s\S]*?)<\/(?:\w+:)?prest>/i)?.[1] ?? ''
    const prestCnpj = prestBlock.match(/<(?:\w+:)?(?:CNPJ|CPF)\b[^>]*>([^<]*)<\/(?:\w+:)?(?:CNPJ|CPF)>/i)?.[1]?.trim() || cnpjPrest
    const prestNome = prestBlock.match(/<(?:\w+:)?xNome\b[^>]*>([^<]*)<\/(?:\w+:)?xNome>/i)?.[1]?.trim() || xNomePrest

    const colW = (width - margin * 2) / 2 - 4
    box(margin, y, colW, 58, 'Emitente (prestador)')
    drawText(prestNome || '—', margin + 4, y - 26, 9, bold, black, 46)
    drawText(`CNPJ/CPF: ${prestCnpj || '—'}`, margin + 4, y - 38, 8.5, font, black, 46)
    drawText(`IM: ${tag(xml, ['inscricaoMunicipal', 'IM']) || '—'}`, margin + 4, y - 50, 8.5, font, black, 46)

    box(margin + colW + 8, y, colW, 58, 'Tomador')
    drawText(tomaNome || '—', margin + colW + 12, y - 26, 9, bold, black, 46)
    drawText(`CNPJ/CPF: ${tomaCnpj || '—'}`, margin + colW + 12, y - 38, 8.5, font, black, 46)
    drawText(`Município: ${tag(xml, ['municipio', 'xMun']) || '—'}`, margin + colW + 12, y - 50, 8.5, font, black, 46)
    y -= 64

    // ---------- Serviço ----------
    const cTribNac = tag(xml, ['cTribNac'])
    const nbs = tag(xml, ['nbs', 'cNBS', 'NBS'])
    const xDesc = tag(xml, ['xDesc', 'descricao', 'xServ'])
    const competencia = String(note.competencia ?? tag(xml, ['dCompet', 'competencia']) ?? '').slice(0, 7)
    const numero = tag(xml, ['nNFSe', 'numeroNfse', 'numero']) || String(note.numero ?? '')
    const dhEmi = tag(xml, ['dhEmi', 'dhEmiNfse']) || ''
    const cLocPrest = tag(xml, ['cLocPrestacao', 'cMun'])

    box(margin, y, width - margin * 2, 74, 'Serviço prestado')
    drawText(`Número NFS-e: ${numero || '—'}   Competência: ${competencia || '—'}   Emissão: ${dhEmi || '—'}`, margin + 4, y - 26, 8.5, font, black, 100)
    drawText(`cTribNac: ${cTribNac || '—'}   NBS: ${nbs || '—'}   Local prestação (cMun): ${cLocPrest || '—'}`, margin + 4, y - 38, 8.5, font, black, 100)
    drawText(`Descrição: ${xDesc || '—'}`, margin + 4, y - 50, 8.5, font, black, 100)
    drawText(`Observação: ${tag(xml, ['xOutInf', 'observacao']) || '—'}`, margin + 4, y - 62, 8.5, font, black, 100)
    y -= 80

    // ---------- Valores ----------
    const vServ = tag(xml, ['vServ'])
    const vDesc = tag(xml, ['vDescIncond', 'vDescCond'])
    const deducao = tag(xml, ['deducao', 'vDeducao'])
    const vBC = tag(xml, ['vBC', 'vBc'])
    const pAliq = tag(xml, ['pAliq', 'aliquota'])
    const vISS = tag(xml, ['vISS', 'vIss'])
    const issRetido = tag(xml, ['issRetido'])
    const vLiquido = tag(xml, ['vLiq', 'vLiquido'])

    box(margin, y, width - margin * 2, 78, 'Valores (R$)')
    const rows = [
      ['Valor do serviço', money(vServ || '0')],
      ['Desconto incondicionado', money(vDesc || '0')],
      ['Dedução', money(deducao || '0')],
      ['Base de cálculo ISS', money(vBC || vServ || '0')],
      [`Alíquota ISS (${pAliq || '—'}%)`, money(vISS || '0')],
      ['ISS retido', issRetido === 'true' || issRetido === '1' ? 'Sim' : 'Não'],
      ['Valor líquido', money(vLiquido || vServ || '0')],
    ]
    let ry = y - 24
    for (const [label, value] of rows as [string, string][]) {
      drawText(label, margin + 4, ry, 8.5, font, black, 60)
      drawText(value, width - margin - 4 - (value.length * 4.5), ry, 8.5, bold, black, 20)
      ry -= 11
    }
    y -= 84

    // ---------- IBS / CBS (RTC) ----------
    const cst = tag(xml, ['cst', 'CST'])
    const cClassTrib = tag(xml, ['cClassTrib'])
    const cIndOp = tag(xml, ['cIndOp'])
    const vBCIbsCbs = tag(xml, ['vBC', 'vBC_IbsCbs'])
    const pIbs = tag(xml, ['pIbs', 'pIBS'])
    const vIbs = tag(xml, ['vIbs', 'vIBS'])
    const pCbs = tag(xml, ['pCbs', 'pCBS'])
    const vCbs = tag(xml, ['vCbs', 'vCBS'])
    box(margin, y, width - margin * 2, 52, 'IBS / CBS (Reforma Tributária)')
    drawText(`CST: ${cst || '—'}   cClassTrib: ${cClassTrib || '—'}   cIndOp: ${cIndOp || '—'}`, margin + 4, y - 26, 8.5, font, black, 100)
    drawText(`Base IBS/CBS: ${money(vBCIbsCbs || vBC || vServ || '0')}   pIBS: ${pIbs || '—'}%   vIBS: ${money(vIbs || '0')}`, margin + 4, y - 38, 8.5, font, black, 100)
    drawText(`pCBS: ${pCbs || '—'}%   vCBS: ${money(vCbs || '0')}`, margin + 4, y - 50, 8.5, font, black, 100)
    y -= 58

    // ---------- Protocolo / situação ----------
    const protocolo = String(note.protocolo ?? tag(xml, ['protocolo', 'nProt']) ?? '—')
    const dpsId = String(note.dpsId ?? tag(xml, ['infDPS', 'idDps']) ?? '—')
    box(margin, y, width - margin * 2, 40, 'Protocolo e situação')
    drawText(`DPS: ${dpsId}`, margin + 4, y - 26, 8.5, font, black, 90)
    drawText(`Protocolo: ${protocolo}   Situação: ${situacao}   Ambiente: ${isHomologacao ? 'Homologação (PR)' : 'Produção'}`, margin + 4, y - 38, 8.5, font, black, 90)
    y -= 46

    // ---------- Rodapé ----------
    hLine(y)
    y -= 10
    drawText(
      'Documento gerado eletronicamente conforme o padrão nacional NFS-e (NT 008/2026). ' +
        'A autenticidade pode ser verificada pela chave de acesso no portal nacional.',
      margin,
      y,
      8,
      italic,
      gray,
      110,
    )
    y -= 12
    drawText(
      'QR Code: consulta pública da NFS-e no portal nacional (www.nfse.gov.br).',
      margin,
      y,
      8,
      italic,
      gray,
      110,
    )

    if (isHomologacao) {
      page.drawText('SEM VALOR FISCAL — PRÉVIA / CONFERÊNCIA', {
        x: width / 2 - 110,
        y: height - 30,
        size: 11,
        font: bold,
        color: red,
      })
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
