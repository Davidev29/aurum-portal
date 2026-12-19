import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { DfeDirecaoFiltro } from '../../../shared/dfe-direcao'
import {
  agregarContrapartes,
  agregarOperacoes,
  agregarPorMes,
  agregarPorSituacao,
  agruparCompletude,
  contraparteDe,
  formatYmdBr,
  rankingContrapartes,
  type ContraparteAgregada,
  type DfeRelatorioModeloMeta,
  type MesAgregado,
  type OperacoesAgregadas,
  type RelatorioDoc,
  type SituacaoAgregada,
} from './dfe-relatorios-dados'
import {
  GRAFICO_CORES,
  GRAFICO_PALETA,
  desenharBarrasHorizontais,
  desenharBarraSegmentada,
  desenharColunasMensais,
  desenharRosca,
  formatCompacto,
  type GraficoCtx,
} from './dfe-relatorios-graficos'

/**
 * Relatório ANALÍTICO das operações da empresa: quantidades emitidas e
 * recebidas, valores, evolução mensal, situação e principais contrapartes,
 * por modelo de documento. Não embute as notas (DANFE/DANFSE) nem os XMLs:
 * cada linha é uma operação resumida, e documentos ainda sem XML continuam
 * contados (e listados pela chave quando o detalhamento está ligado).
 *
 * Toda página leva "Página X de Y" com o total real, calculado no fim.
 */

const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN = 40
const CONTENT_W = PAGE_W - MARGIN * 2

const C_INK = rgb(0.09, 0.1, 0.14)
const C_MUTED = rgb(0.42, 0.45, 0.5)
const C_LINE = rgb(0.8, 0.82, 0.86)
const C_SOFT = rgb(0.95, 0.96, 0.98)
const C_ACCENT = rgb(0.08, 0.24, 0.48)
const C_ACCENT_SOFT = rgb(0.91, 0.95, 1)
const C_WARN = rgb(0.62, 0.4, 0.04)
const C_WARN_SOFT = rgb(1, 0.97, 0.88)

export interface RelatorioPdfFiltros {
  periodoLabel: string
  direcaoLabel: string
  direcao: DfeDirecaoFiltro
  modelosLabel: string
  incluirSemXml: boolean
  incluirCanceladas: boolean
  ordem: 'asc' | 'desc'
}

export interface RelatorioPdfInput {
  empresa: { name: string; document: string | null }
  filtros: RelatorioPdfFiltros
  grupos: Array<{ meta: DfeRelatorioModeloMeta; docs: RelatorioDoc[] }>
  /** Lista linha a linha das operações no fim de cada seção. */
  detalharOperacoes: boolean
  /** Painel visual com gráficos dos dados (default true). */
  incluirGraficos?: boolean
  maxDetailRows?: number
  geradoEm: Date
}

export interface RelatorioPdfResultado {
  bytes: Uint8Array
  pageCount: number
  documentos: number
  semXml: number
  valorCentavos: number
  emitidas: number
  recebidas: number
  truncado: boolean
  omitidos: number
  porModelo: Array<{
    modelo: string
    label: string
    documentos: number
    entrada: number
    saida: number
    semXml: number
    valorCentavos: number
  }>
}

// ---------------------------------------------------------------------------
// Base de desenho
// ---------------------------------------------------------------------------

interface Sheet {
  pdf: PDFDocument
  font: PDFFont
  bold: PDFFont
  mono: PDFFont
  page: PDFPage
  y: number
}

function safeText(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u00a0/g, ' ')
    .split('')
    .map((ch) => (ch.charCodeAt(0) <= 0xff ? ch : '?'))
    .join('')
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = safeText(text).trim()
  if (!safe) return []
  const words = safe.split(/\s+/)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    const next = current ? `${current} ${word}` : word
    if (font.widthOfTextAtSize(next, size) <= maxWidth) {
      current = next
      continue
    }
    if (current) lines.push(current)
    current = word
  }
  if (current) lines.push(current)
  return lines
}

function truncate(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const safe = safeText(text)
  if (font.widthOfTextAtSize(safe, size) <= maxWidth) return safe
  let out = safe
  while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > maxWidth) {
    out = out.slice(0, -1)
  }
  return `${out}...`
}

function drawText(
  s: Sheet,
  text: string | null | undefined,
  x: number,
  y: number,
  opts: {
    size?: number
    font?: PDFFont
    color?: ReturnType<typeof rgb>
    align?: 'left' | 'right' | 'center'
    maxWidth?: number
  } = {},
): void {
  const value = safeText(text).trim()
  if (!value) return
  const size = opts.size ?? 9
  const font = opts.font ?? s.font
  const limited = opts.maxWidth ? truncate(value, font, size, opts.maxWidth) : value
  const width = font.widthOfTextAtSize(limited, size)
  const drawX = opts.align === 'right' ? x - width : opts.align === 'center' ? x - width / 2 : x
  s.page.drawText(limited, { x: drawX, y, size, font, color: opts.color ?? C_INK })
}

function drawRule(s: Sheet, y: number, width = CONTENT_W, x = MARGIN, color = C_LINE): void {
  s.page.drawRectangle({ x, y, width, height: 0.7, color })
}

function newPage(s: Sheet): void {
  s.page = s.pdf.addPage([PAGE_W, PAGE_H])
  s.y = PAGE_H - MARGIN
}

function ensureSpace(s: Sheet, needed: number): void {
  if (s.y - needed < MARGIN + 18) newPage(s)
}

function formatCnpjCpf(value: string | null | undefined): string {
  const digits = (value ?? '').replace(/\D/g, '')
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
  }
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`
  }
  return value?.trim() || '-'
}

export function formatMoedaBr(centavos: number): string {
  const value = (centavos ?? 0) / 100
  return `R$ ${new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)}`
}

function dataBr(ymd: string | null | undefined): string {
  return ymd ? formatYmdBr(ymd) : '-'
}

function mesBr(mes: string): string {
  if (mes === 'sem-data') return 'Sem data'
  const [ano, m] = mes.split('-')
  return m && ano ? `${m}/${ano}` : mes
}

const STATUS_LABEL: Record<string, string> = {
  COMPLETO: 'Completo',
  RESUMO: 'Resumo SEFAZ',
  AGUARDANDO_CIENCIA: 'Aguardando ciência',
  COLETANDO: 'Em coleta',
  CANCELADO: 'Cancelado',
  DENEGADO: 'Denegado',
  MANIFESTADO: 'Manifestado',
  PENDENTE: 'Pendente',
  coletada: 'Coletada',
  cancelada: 'Cancelada',
  substituida: 'Substituída',
  'nao-informado': 'Não informado',
}

function statusLabel(status: string | null | undefined): string {
  const raw = (status ?? '').trim()
  if (!raw) return 'Não informado'
  return STATUS_LABEL[raw] ?? STATUS_LABEL[raw.toLowerCase()] ?? raw
}

function direcaoCurta(direcao: RelatorioDoc['direcao']): string {
  if (direcao === 'ENTRADA') return 'Recebida'
  if (direcao === 'SAIDA') return 'Emitida'
  if (direcao === 'AMBAS') return 'Ambas'
  return 'Sem direção'
}

interface ColunasDirecao {
  recebidas: boolean
  emitidas: boolean
  semDirecao: boolean
}

function colunasDirecao(direcao: DfeDirecaoFiltro, agg: OperacoesAgregadas): ColunasDirecao {
  return {
    recebidas: direcao !== 'SAIDA',
    emitidas: direcao !== 'ENTRADA',
    semDirecao: direcao === 'ALL' && agg.semDirecao > 0,
  }
}

// ---------------------------------------------------------------------------
// Tabela genérica (pagina com cabeçalho repetido e rodapé de totais)
// ---------------------------------------------------------------------------

interface ColunaTabela {
  titulo: string
  largura: number
  alinhamento?: 'left' | 'right' | 'center'
  mono?: boolean
}

interface TabelaOpcoes {
  titulo: string
  subtitulo?: string
  colunas: ColunaTabela[]
  linhas: string[][]
  rodape?: string[] | null
  tamanho?: number
}

function cellX(x: number, w: number, align: 'left' | 'right' | 'center' | undefined): number {
  if (align === 'right') return x + w - 4
  if (align === 'center') return x + w / 2
  return x + 4
}

function desenharTabela(s: Sheet, opts: TabelaOpcoes): void {
  const size = opts.tamanho ?? 7.5
  const headerH = 15
  const rowH = 13.5
  const totalW = opts.colunas.reduce((acc, c) => acc + c.largura, 0)
  const escala = CONTENT_W / totalW
  const larguras = opts.colunas.map((c) => c.largura * escala)

  const desenharTitulo = (continuando: boolean): void => {
    if (continuando) {
      drawText(s, `${opts.titulo} (continuação)`, MARGIN, s.y, {
        size: 8.5,
        font: s.bold,
        color: C_MUTED,
      })
      s.y -= 15
    } else {
      ensureSpace(s, opts.subtitulo ? 80 : 64)
      drawText(s, opts.titulo, MARGIN, s.y, { size: 11, font: s.bold })
      s.y -= 15
      if (opts.subtitulo) {
        for (const linha of wrapText(opts.subtitulo, s.font, 8, CONTENT_W).slice(0, 2)) {
          drawText(s, linha, MARGIN, s.y, { size: 8, color: C_MUTED })
          s.y -= 10
        }
      }
      // Folga entre o texto e a faixa do cabeçalho: a faixa é desenhada DEPOIS
      // e não pode cobrir a última linha do título/subtítulo.
      s.y -= 5
    }
    s.page.drawRectangle({
      x: MARGIN,
      y: s.y - 4,
      width: CONTENT_W,
      height: headerH,
      color: C_ACCENT_SOFT,
    })
    let x = MARGIN
    opts.colunas.forEach((col, i) => {
      drawText(s, col.titulo, cellX(x, larguras[i]!, col.alinhamento), s.y, {
        size: 6.5,
        font: s.bold,
        color: C_ACCENT,
        align: col.alinhamento === 'right' ? 'right' : 'left',
        maxWidth: larguras[i]! - 6,
      })
      x += larguras[i]!
    })
    s.y -= headerH + 2
  }

  desenharTitulo(false)

  const desenharLinha = (valores: string[], kind: 'normal' | 'rodape', zebra: boolean): void => {
    if (s.y - rowH < MARGIN + 16) {
      newPage(s)
      desenharTitulo(true)
    }
    if (kind === 'rodape') drawRule(s, s.y + rowH - 4)
    else if (zebra) {
      s.page.drawRectangle({
        x: MARGIN,
        y: s.y - 2.5,
        width: CONTENT_W,
        height: rowH,
        color: C_SOFT,
      })
    }
    let x = MARGIN
    valores.forEach((valor, i) => {
      const col = opts.colunas[i]!
      const font = col.mono ? s.mono : kind === 'rodape' || i === 0 ? s.bold : s.font
      drawText(s, valor, cellX(x, larguras[i]!, col.alinhamento), s.y, {
        size: col.mono ? Math.max(6, size - 1) : size,
        font,
        align: col.alinhamento === 'right' ? 'right' : 'left',
        maxWidth: larguras[i]! - 7,
      })
      x += larguras[i]!
    })
    s.y -= rowH
  }

  opts.linhas.forEach((linha, i) => desenharLinha(linha, 'normal', i % 2 === 1))
  if (opts.rodape) desenharLinha(opts.rodape, 'rodape', false)
  s.y -= 16
}

// ---------------------------------------------------------------------------
// Capa
// ---------------------------------------------------------------------------

interface GrupoResumo {
  meta: DfeRelatorioModeloMeta
  agg: OperacoesAgregadas
}

function cardsDaCapa(agg: OperacoesAgregadas, direcao: DfeDirecaoFiltro): Array<[string, string]> {
  const cards: Array<[string, string]> = [['OPERAÇÕES', String(agg.documentos)]]
  if (direcao !== 'SAIDA') cards.push(['RECEBIDAS', String(agg.entrada)])
  if (direcao !== 'ENTRADA') cards.push(['EMITIDAS', String(agg.saida)])
  cards.push(['VALOR TOTAL', formatMoedaBr(agg.valorCentavos)])
  if (cards.length < 4) cards.push(['SEM XML (CHAVE)', String(agg.semXml)])
  return cards.slice(0, 4)
}

function desenharCapa(
  s: Sheet,
  input: RelatorioPdfInput,
  grupos: GrupoResumo[],
  total: OperacoesAgregadas,
  totalPaginas: number,
): void {
  s.page.drawRectangle({ x: 0, y: PAGE_H - 7, width: PAGE_W, height: 7, color: C_ACCENT })
  drawText(s, 'AURUMBIT', MARGIN, PAGE_H - 46, { size: 9, font: s.bold, color: C_ACCENT })
  drawText(s, 'CENTRAL DE DOCUMENTOS FISCAIS', MARGIN, PAGE_H - 58, { size: 7.5, color: C_MUTED })

  let y = PAGE_H - 104
  for (const line of wrapText('Relatório de operações fiscais', s.bold, 25, CONTENT_W)) {
    drawText(s, line, MARGIN, y, { size: 25, font: s.bold })
    y -= 30
  }
  for (const line of wrapText(
    'Quantidades emitidas e recebidas, valores, evolução mensal e contrapartes dos documentos do acervo.',
    s.font,
    10.5,
    CONTENT_W,
  )) {
    drawText(s, line, MARGIN, y, { size: 10.5, color: C_MUTED })
    y -= 15
  }

  y -= 6
  drawRule(s, y)
  y -= 26

  drawText(s, 'EMPRESA', MARGIN, y, { size: 7, font: s.bold, color: C_MUTED })
  y -= 16
  drawText(s, input.empresa.name, MARGIN, y, { size: 15, font: s.bold, maxWidth: CONTENT_W })
  y -= 14
  drawText(s, formatCnpjCpf(input.empresa.document), MARGIN, y, { size: 9, font: s.mono })

  y -= 26
  const colW = CONTENT_W / 2
  const filtros: Array<[string, string]> = [
    ['PERÍODO', input.filtros.periodoLabel],
    ['DIREÇÃO', input.filtros.direcaoLabel],
    ['MODELOS', input.filtros.modelosLabel],
    [
      'SITUAÇÃO',
      `${input.filtros.incluirCanceladas ? 'Inclui canceladas' : 'Sem canceladas'} | ${
        input.filtros.incluirSemXml ? 'inclui sem XML (chave)' : 'só XML completo'
      }`,
    ],
  ]
  for (let i = 0; i < filtros.length; i += 2) {
    const rowY = y
    filtros.slice(i, i + 2).forEach(([label, value], ci) => {
      const x = MARGIN + ci * colW
      drawText(s, label, x, rowY, { size: 7, font: s.bold, color: C_MUTED })
      wrapText(value, s.font, 9.5, colW - 14).forEach((linha, li) =>
        drawText(s, linha, x, rowY - 13 - li * 12, { size: 9.5 }),
      )
    })
    y -= 38
  }

  y -= 6
  const cards = cardsDaCapa(total, input.filtros.direcao)
  const gap = 8
  const cardW = (CONTENT_W - gap * (cards.length - 1)) / cards.length
  const cardH = 54
  cards.forEach(([label, value], i) => {
    const x = MARGIN + i * (cardW + gap)
    s.page.drawRectangle({
      x,
      y: y - cardH,
      width: cardW,
      height: cardH,
      color: C_SOFT,
      borderColor: C_LINE,
      borderWidth: 0.7,
    })
    drawText(s, value, x + 9, y - 23, { size: 13.5, font: s.bold, maxWidth: cardW - 18 })
    drawText(s, label, x + 9, y - 38, { size: 6.3, font: s.bold, color: C_MUTED })
  })
  y -= cardH + 22

  drawText(s, 'OPERAÇÕES POR MODELO', MARGIN, y, { size: 7, font: s.bold, color: C_MUTED })
  y -= 16
  for (const grupo of grupos) {
    drawRule(s, y - 3, CONTENT_W, MARGIN, rgb(0.9, 0.91, 0.93))
    drawText(s, grupo.meta.label, MARGIN, y - 13, { size: 9.5, font: s.bold })
    drawText(
      s,
      `${grupo.agg.documentos} operação(ões) | ${grupo.agg.entrada} recebida(s) | ${grupo.agg.saida} emitida(s) | ${formatMoedaBr(grupo.agg.valorCentavos)}`,
      MARGIN + 80,
      y - 13,
      { size: 8.3, color: C_MUTED, maxWidth: CONTENT_W - 90 },
    )
    y -= 19
  }

  if (total.semXml > 0) {
    const aviso =
      'Documentos ainda sem XML completo entram nas contagens e valores conhecidos; no detalhamento aparecem identificados pela chave de acesso.'
    const linhas = wrapText(aviso, s.font, 8, CONTENT_W - 20)
    const h = 12 + linhas.length * 10
    s.page.drawRectangle({
      x: MARGIN,
      y: MARGIN + 26,
      width: CONTENT_W,
      height: h,
      color: C_WARN_SOFT,
      borderColor: rgb(0.92, 0.85, 0.65),
      borderWidth: 0.7,
    })
    linhas.forEach((linha, i) =>
      drawText(s, linha, MARGIN + 10, MARGIN + 26 + h - 12 - i * 10, { size: 8, color: C_WARN }),
    )
  }

  drawRule(s, MARGIN + 14)
  drawText(s, `Gerado em ${input.geradoEm.toLocaleString('pt-BR')}`, MARGIN, MARGIN + 2, {
    size: 7,
    color: C_MUTED,
  })
  drawText(s, `${totalPaginas} página(s)`, PAGE_W - MARGIN, MARGIN + 2, {
    size: 7,
    color: C_MUTED,
    align: 'right',
  })
}

// ---------------------------------------------------------------------------
// Painel visual (grade de gráficos com informações distintas)
// ---------------------------------------------------------------------------

function desenharKpi(
  s: Sheet,
  x: number,
  yBottom: number,
  w: number,
  h: number,
  label: string,
  valor: string,
  detalhe: string,
): void {
  s.page.drawRectangle({
    x,
    y: yBottom,
    width: w,
    height: h,
    color: C_SOFT,
    borderColor: C_LINE,
    borderWidth: 0.7,
  })
  drawText(s, label, x + 9, yBottom + h - 13, { size: 6.2, font: s.bold, color: C_MUTED })
  wrapText(valor, s.bold, 8.5, w - 18)
    .slice(0, 2)
    .forEach((linha, i) =>
      drawText(s, linha, x + 9, yBottom + h - 26 - i * 9.5, { size: 8.5, font: s.bold }),
    )
  drawText(s, detalhe, x + 9, yBottom + 6, { size: 6.6, color: C_MUTED, maxWidth: w - 18 })
}

function desenharCardGrafico(
  s: Sheet,
  x: number,
  yBottom: number,
  w: number,
  h: number,
  titulo: string,
  subtitulo: string | null,
  desenhar: (ctx: GraficoCtx) => void,
): void {
  s.page.drawRectangle({
    x,
    y: yBottom,
    width: w,
    height: h,
    color: GRAFICO_CORES.white,
    borderColor: C_LINE,
    borderWidth: 0.8,
  })
  drawText(s, titulo, x + 11, yBottom + h - 14, { size: 8.5, font: s.bold })
  let topoInterno = yBottom + h - 30
  if (subtitulo) {
    drawText(s, subtitulo, x + 11, yBottom + h - 24, {
      size: 6.3,
      color: C_MUTED,
      maxWidth: w - 22,
    })
    topoInterno = yBottom + h - 32
  }
  desenhar({
    page: s.page,
    font: s.font,
    bold: s.bold,
    x: x + 11,
    y: yBottom + 10,
    w: w - 22,
    h: topoInterno - (yBottom + 10),
  })
}

function rodapeRanking(ranking: ReturnType<typeof rankingContrapartes>): string {
  const total =
    ranking.itens.reduce((acc, c) => acc + c.valorCentavos, 0) +
    (ranking.outros?.valorCentavos ?? 0)
  const partes = [`Total ${formatCompacto(total)}`]
  if (ranking.outros) {
    partes.push(
      `+ ${ranking.outros.documentos} operação(ões) em outras: ${formatCompacto(
        ranking.outros.valorCentavos,
      )}`,
    )
  }
  if (ranking.naoIdentificadas > 0) {
    partes.push(`${ranking.naoIdentificadas} sem contraparte indexada`)
  }
  return partes.join(' · ')
}

function segmentosDirecao(
  docs: RelatorioDoc[],
): Array<{ label: string; valor: number; cor: ReturnType<typeof rgb> }> {
  let entrada = 0
  let saida = 0
  let ambas = 0
  let sem = 0
  for (const item of docs) {
    if (item.direcao === 'ENTRADA') entrada += 1
    else if (item.direcao === 'SAIDA') saida += 1
    else if (item.direcao === 'AMBAS') ambas += 1
    else sem += 1
  }
  return [
    { label: 'Recebidas', valor: entrada, cor: GRAFICO_CORES.recebidas },
    { label: 'Emitidas', valor: saida, cor: GRAFICO_CORES.emitidas },
    { label: 'Ambas', valor: ambas, cor: GRAFICO_CORES.lilac },
    { label: 'Sem direção', valor: sem, cor: GRAFICO_CORES.slate },
  ].filter((segmento) => segmento.valor > 0)
}

function desenharPainelVisual(
  s: Sheet,
  todos: RelatorioDoc[],
  grupos: GrupoResumo[],
  meses: MesAgregado[],
): void {
  ensureSpace(s, 640)
  drawText(s, 'Painel de operações', MARGIN, s.y, { size: 14, font: s.bold })
  s.y -= 12
  drawText(
    s,
    'Leitura visual dos mesmos dados do relatório: quem movimentou, quando, o quê e o que ainda falta.',
    MARGIN,
    s.y,
    { size: 7.5, color: C_MUTED, maxWidth: CONTENT_W },
  )
  s.y -= 15

  const fornecedores = rankingContrapartes(todos, 'entrada', 6)
  const clientes = rankingContrapartes(todos, 'saida', 6)
  const mesTopo = [...meses].sort((a, b) => b.documentos - a.documentos)[0] ?? null
  const totalOps = grupos.reduce((acc, g) => acc + g.agg.documentos, 0)

  const gap = 10
  const kpiW = (CONTENT_W - gap * 2) / 3
  const kpiH = 50
  const kpis: Array<[string, string, string]> = [
    [
      'MAIOR FORNECEDOR',
      fornecedores.itens[0]?.nome ?? 'Sem entradas',
      fornecedores.itens[0] ? formatCompacto(fornecedores.itens[0].valorCentavos) : '—',
    ],
    [
      'MAIOR CLIENTE',
      clientes.itens[0]?.nome ?? 'Sem saídas',
      clientes.itens[0] ? formatCompacto(clientes.itens[0].valorCentavos) : '—',
    ],
    [
      'MÊS MAIS MOVIDO',
      mesTopo ? mesBr(mesTopo.mes) : 'Sem data',
      mesTopo ? `${mesTopo.documentos} operação(ões)` : '—',
    ],
  ]
  const kpiTop = s.y
  kpis.forEach(([label, valor, detalhe], i) =>
    desenharKpi(s, MARGIN + i * (kpiW + gap), kpiTop - kpiH, kpiW, kpiH, label, valor, detalhe),
  )
  s.y = kpiTop - kpiH - gap

  const cardW = (CONTENT_W - gap) / 2
  const topA = s.y
  const hA = 194
  desenharCardGrafico(
    s,
    MARGIN,
    topA - hA,
    cardW,
    hA,
    'De quem mais comprou',
    'Entradas por fornecedor (valor)',
    (ctx) =>
      desenharBarrasHorizontais(
        ctx,
        fornecedores.itens.map((c) => ({ label: c.nome, valor: c.valorCentavos })),
        {
          cor: GRAFICO_CORES.recebidas,
          vazio: 'Nenhuma nota de entrada no período.',
          rodape: rodapeRanking(fornecedores),
        },
      ),
  )
  desenharCardGrafico(
    s,
    MARGIN + cardW + gap,
    topA - hA,
    cardW,
    hA,
    'Para quem mais emitiu',
    'Saídas por cliente/tomador (valor)',
    (ctx) =>
      desenharBarrasHorizontais(
        ctx,
        clientes.itens.map((c) => ({ label: c.nome, valor: c.valorCentavos })),
        {
          cor: GRAFICO_CORES.emitidas,
          vazio: 'Nenhuma nota de saída no período.',
          rodape: rodapeRanking(clientes),
        },
      ),
  )
  s.y = topA - hA - gap

  const topB = s.y
  const hB = 146
  desenharCardGrafico(
    s,
    MARGIN,
    topB - hB,
    CONTENT_W,
    hB,
    'Movimento por mês',
    'Recebidas × emitidas (quantidade de operações)',
    (ctx) => desenharColunasMensais(ctx, meses),
  )
  s.y = topB - hB - gap

  const topC = s.y
  const hC = 172
  desenharCardGrafico(
    s,
    MARGIN,
    topC - hC,
    cardW,
    hC,
    'Composição por modelo',
    'Operações por modelo no período',
    (ctx) =>
      desenharRosca(
        ctx,
        grupos.map((g, i) => ({
          label: g.meta.label,
          valor: g.agg.documentos,
          cor: GRAFICO_PALETA[i % GRAFICO_PALETA.length]!,
        })),
        { centroTitulo: String(totalOps), centroSub: 'operações' },
      ),
  )
  desenharCardGrafico(
    s,
    MARGIN + cardW + gap,
    topC - hC,
    cardW,
    hC,
    'Completude do acervo',
    'Com XML, sem XML (chave) e cancelados',
    (ctx) =>
      desenharBarraSegmentada(
        ctx,
        agruparCompletude(todos).map((grupo) => ({
          label: grupo.label,
          valor: grupo.documentos,
          cor:
            grupo.id === 'comXml'
              ? GRAFICO_CORES.recebidas
              : grupo.id === 'semXml'
                ? GRAFICO_CORES.amber
                : GRAFICO_CORES.slate,
        })),
        { altura: 16 },
      ),
  )
  s.y = topC - hC - 12
  newPage(s)
}

// ---------------------------------------------------------------------------
// Resumo geral
// ---------------------------------------------------------------------------

function desenharResumoGeral(
  s: Sheet,
  input: RelatorioPdfInput,
  grupos: GrupoResumo[],
  total: OperacoesAgregadas,
  meses: MesAgregado[],
  situacoes: SituacaoAgregada[],
  contrapartes: ContraparteAgregada[],
): void {
  const cd = colunasDirecao(input.filtros.direcao, total)

  const colunasModelo: ColunaTabela[] = [
    { titulo: 'MODELO', largura: 120 },
    { titulo: 'OPERAÇÕES', largura: 58, alinhamento: 'right' },
  ]
  if (cd.recebidas) colunasModelo.push({ titulo: 'RECEBIDAS', largura: 58, alinhamento: 'right' })
  if (cd.emitidas) colunasModelo.push({ titulo: 'EMITIDAS', largura: 55, alinhamento: 'right' })
  if (cd.semDirecao)
    colunasModelo.push({ titulo: 'SEM DIREÇÃO', largura: 60, alinhamento: 'right' })
  colunasModelo.push(
    { titulo: 'SEM XML', largura: 48, alinhamento: 'right' },
    { titulo: 'VALOR', largura: 90, alinhamento: 'right' },
  )

  const linhasModelo = grupos.map(({ meta, agg }) => {
    const linha = [meta.label, String(agg.documentos)]
    if (cd.recebidas) linha.push(String(agg.entrada))
    if (cd.emitidas) linha.push(String(agg.saida))
    if (cd.semDirecao) linha.push(String(agg.semDirecao))
    linha.push(String(agg.semXml), formatMoedaBr(agg.valorCentavos))
    return linha
  })
  const rodapeModelo = ['Total', String(total.documentos)]
  if (cd.recebidas) rodapeModelo.push(String(total.entrada))
  if (cd.emitidas) rodapeModelo.push(String(total.saida))
  if (cd.semDirecao) rodapeModelo.push(String(total.semDirecao))
  rodapeModelo.push(String(total.semXml), formatMoedaBr(total.valorCentavos))

  desenharTabela(s, {
    titulo: 'Operações por modelo',
    subtitulo:
      'Contagem por modelo de documento fiscal. Recebidas = tomadas (tomador/destinatário); emitidas = prestadas (prestador/emitente). Uma operação com os dois polos aparece nas duas colunas.',
    colunas: colunasModelo,
    linhas: linhasModelo,
    rodape: rodapeModelo,
  })

  const colunasMes: ColunaTabela[] = [
    { titulo: 'MÊS', largura: 90 },
    { titulo: 'OPERAÇÕES', largura: 70, alinhamento: 'right' },
  ]
  if (cd.recebidas) colunasMes.push({ titulo: 'RECEBIDAS', largura: 70, alinhamento: 'right' })
  if (cd.emitidas) colunasMes.push({ titulo: 'EMITIDAS', largura: 70, alinhamento: 'right' })
  colunasMes.push({ titulo: 'VALOR', largura: 100, alinhamento: 'right' })

  desenharTabela(s, {
    titulo: 'Evolução por mês',
    subtitulo:
      'Competência/emissão do documento (NFS-e pela competência; DF-e pela data de emissão).',
    colunas: colunasMes,
    linhas: meses.map((m) => {
      const linha = [mesBr(m.mes), String(m.documentos)]
      if (cd.recebidas) linha.push(String(m.entrada))
      if (cd.emitidas) linha.push(String(m.saida))
      linha.push(formatMoedaBr(m.valorCentavos))
      return linha
    }),
  })

  desenharTabela(s, {
    titulo: 'Situação dos documentos',
    subtitulo: 'Inclui notas em coleta, resumos SEFAZ e canceladas conforme os filtros.',
    colunas: [
      { titulo: 'SITUAÇÃO', largura: 200 },
      { titulo: 'OPERAÇÕES', largura: 80, alinhamento: 'right' },
      { titulo: 'VALOR', largura: 110, alinhamento: 'right' },
    ],
    linhas: situacoes.map((st) => [
      statusLabel(st.status),
      String(st.documentos),
      formatMoedaBr(st.valorCentavos),
    ]),
  })

  if (contrapartes.length > 0) {
    desenharTabela(s, {
      titulo: 'Principais contrapartes',
      subtitulo:
        'Emitentes das notas recebidas e tomadores/destinatários das emitidas, por número de operações.',
      colunas: [
        { titulo: 'PAPEL', largura: 70 },
        { titulo: 'CONTRAPARTE', largura: 210 },
        { titulo: 'CNPJ/CPF', largura: 100 },
        { titulo: 'OPERAÇÕES', largura: 60, alinhamento: 'right' },
        { titulo: 'VALOR', largura: 90, alinhamento: 'right' },
      ],
      linhas: contrapartes.map((c) => [
        c.papel,
        c.nome,
        formatCnpjCpf(c.documento),
        String(c.documentos),
        formatMoedaBr(c.valorCentavos),
      ]),
    })
  }
}

// ---------------------------------------------------------------------------
// Seção por modelo
// ---------------------------------------------------------------------------

function desenharDivisorModelo(
  s: Sheet,
  meta: DfeRelatorioModeloMeta,
  indice: number,
  agg: OperacoesAgregadas,
  segmentos: Array<{ label: string; valor: number; cor: ReturnType<typeof rgb> }>,
): void {
  s.page.drawRectangle({ x: 0, y: PAGE_H - 7, width: PAGE_W, height: 7, color: C_ACCENT })
  drawText(s, `SEÇÃO ${String(indice + 1).padStart(2, '0')}`, MARGIN, PAGE_H - 110, {
    size: 8,
    font: s.bold,
    color: C_ACCENT,
  })
  drawText(s, meta.label, MARGIN, PAGE_H - 158, { size: 34, font: s.bold })
  drawText(s, meta.nome, MARGIN, PAGE_H - 180, { size: 11, color: C_MUTED })
  drawText(s, meta.sigla, MARGIN, PAGE_H - 204, { size: 9, font: s.mono, color: C_ACCENT })
  drawRule(s, PAGE_H - 226)

  const linhas: Array<[string, string]> = [
    ['Operações', String(agg.documentos)],
    ['Recebidas (tomadas)', String(agg.entrada)],
    ['Emitidas (prestadas)', String(agg.saida)],
    ['Sem direção definida', String(agg.semDirecao)],
    ['Sem XML (chave)', String(agg.semXml)],
    ['Canceladas', String(agg.canceladas)],
    ['Valor total', formatMoedaBr(agg.valorCentavos)],
  ]
  let y = PAGE_H - 264
  for (const [label, value] of linhas) {
    drawText(s, label, MARGIN, y, { size: 8, color: C_MUTED })
    drawText(s, value, MARGIN + 170, y, { size: 10, font: s.bold })
    y -= 21
  }

  // Mini barra da direção deste modelo (soma exata = operações da seção).
  y -= 8
  desenharBarraSegmentada(
    { page: s.page, font: s.font, bold: s.bold, x: MARGIN, y: y - 40, w: 330, h: 40 },
    segmentos,
    { altura: 10 },
  )
}

function desenharSecaoModelo(
  s: Sheet,
  grupo: { meta: DfeRelatorioModeloMeta; docs: RelatorioDoc[] },
  indice: number,
  detalharOperacoes: boolean,
  orcamento: { restante: number; omitidos: number },
): void {
  const agg = agregarOperacoes(grupo.docs)
  // O divisor abre a seção em página inteira: nunca divide a página com o
  // sumário/tabelas anteriores.
  newPage(s)
  desenharDivisorModelo(s, grupo.meta, indice, agg, segmentosDirecao(grupo.docs))
  newPage(s)

  desenharTabela(s, {
    titulo: `${grupo.meta.label} · evolução por mês`,
    colunas: [
      { titulo: 'MÊS', largura: 100 },
      { titulo: 'OPERAÇÕES', largura: 80, alinhamento: 'right' },
      { titulo: 'RECEBIDAS', largura: 80, alinhamento: 'right' },
      { titulo: 'EMITIDAS', largura: 80, alinhamento: 'right' },
      { titulo: 'VALOR', largura: 110, alinhamento: 'right' },
    ],
    linhas: agregarPorMes(grupo.docs).map((m) => [
      mesBr(m.mes),
      String(m.documentos),
      String(m.entrada),
      String(m.saida),
      formatMoedaBr(m.valorCentavos),
    ]),
  })

  desenharTabela(s, {
    titulo: `${grupo.meta.label} · por situação`,
    colunas: [
      { titulo: 'SITUAÇÃO', largura: 200 },
      { titulo: 'OPERAÇÕES', largura: 80, alinhamento: 'right' },
      { titulo: 'VALOR', largura: 110, alinhamento: 'right' },
    ],
    linhas: agregarPorSituacao(grupo.docs).map((st) => [
      statusLabel(st.status),
      String(st.documentos),
      formatMoedaBr(st.valorCentavos),
    ]),
  })

  const contrapartes = agregarContrapartes(grupo.docs, 8)
  if (contrapartes.length > 0) {
    desenharTabela(s, {
      titulo: `${grupo.meta.label} · principais contrapartes`,
      colunas: [
        { titulo: 'PAPEL', largura: 70 },
        { titulo: 'CONTRAPARTE', largura: 220 },
        { titulo: 'CNPJ/CPF', largura: 100 },
        { titulo: 'OPERAÇÕES', largura: 60, alinhamento: 'right' },
        { titulo: 'VALOR', largura: 90, alinhamento: 'right' },
      ],
      linhas: contrapartes.map((c) => [
        c.papel,
        c.nome,
        formatCnpjCpf(c.documento),
        String(c.documentos),
        formatMoedaBr(c.valorCentavos),
      ]),
    })
  }

  if (!detalharOperacoes) return
  const linhas: string[][] = []
  for (const item of grupo.docs) {
    if (orcamento.restante <= 0) {
      orcamento.omitidos += 1
      continue
    }
    orcamento.restante -= 1
    const parte = contraparteDe(item)
    linhas.push([
      dataBr(item.dataYmd),
      direcaoCurta(item.direcao),
      parte?.nome ?? '-',
      item.chave.replace(/[^0-9A-Za-z]/g, ''),
      formatMoedaBr(item.valorCentavos),
      statusLabel(item.status),
    ])
  }
  if (linhas.length > 0) {
    desenharTabela(s, {
      titulo: `${grupo.meta.label} · operações`,
      subtitulo:
        'Uma linha por documento: data, direção, contraparte, chave de acesso, valor e situação. Notas sem XML entram pela chave.',
      colunas: [
        { titulo: 'DATA', largura: 46 },
        { titulo: 'DIREÇÃO', largura: 46 },
        { titulo: 'CONTRAPARTE', largura: 108 },
        { titulo: 'CHAVE DE ACESSO', largura: 185, mono: true },
        { titulo: 'VALOR', largura: 60, alinhamento: 'right' },
        { titulo: 'SITUAÇÃO', largura: 62 },
      ],
      linhas,
      tamanho: 7,
    })
  }
}

// ---------------------------------------------------------------------------
// Montagem
// ---------------------------------------------------------------------------

export async function montarRelatorioPdf(input: RelatorioPdfInput): Promise<RelatorioPdfResultado> {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
  const mono = await pdf.embedFont(StandardFonts.Courier)
  const sheet: Sheet = {
    pdf,
    font,
    bold,
    mono,
    page: pdf.addPage([PAGE_W, PAGE_H]),
    y: PAGE_H - MARGIN,
  }

  const todos = input.grupos.flatMap((g) => g.docs)
  const total = agregarOperacoes(todos)
  const meses = agregarPorMes(todos)
  const situacoes = agregarPorSituacao(todos)
  const contrapartes = agregarContrapartes(todos, 15)
  const gruposResumo: GrupoResumo[] = input.grupos.map((g) => ({
    meta: g.meta,
    agg: agregarOperacoes(g.docs),
  }))

  const detalhar = input.detalharOperacoes
  const orcamento = {
    restante: detalhar ? (input.maxDetailRows ?? 2000) : 0,
    omitidos: 0,
  }

  // A capa é desenhada no fim (precisa do total de páginas), então reservamos a
  // primeira página e desenhamos o conteúdo a partir da segunda.
  newPage(sheet)
  if (input.grupos.length > 0) {
    if (input.incluirGraficos !== false) {
      desenharPainelVisual(sheet, todos, gruposResumo, meses)
    }
    desenharResumoGeral(sheet, input, gruposResumo, total, meses, situacoes, contrapartes)
    input.grupos.forEach((grupo, indice) => {
      desenharSecaoModelo(sheet, grupo, indice, detalhar, orcamento)
    })
  } else {
    drawText(sheet, 'Nenhuma operação encontrada para os filtros.', MARGIN, sheet.y, {
      size: 12,
      font: bold,
    })
  }

  const totalPaginas = pdf.getPageCount()
  const capa = pdf.getPage(0)!
  const capaSheet: Sheet = { ...sheet, page: capa, y: PAGE_H - MARGIN }
  desenharCapa(capaSheet, input, gruposResumo, total, totalPaginas)

  // "Página X de Y" com o total real, carimbado depois de tudo pronto.
  // Fica logo abaixo da faixa de topo (capa/divisores) para nunca cobri-la.
  const pages = pdf.getPages()
  const totalFinal = pages.length
  const empresaCurta = safeText(input.empresa.name).slice(0, 46)
  pages.forEach((page, index) => {
    const { width, height } = page.getSize()
    const texto = `${empresaCurta} | Página ${index + 1} de ${totalFinal}`
    const size = 6
    const largura = font.widthOfTextAtSize(texto, size)
    page.drawText(texto, {
      x: width - MARGIN - largura,
      y: height - 13,
      size,
      font,
      color: C_MUTED,
    })
  })

  pdf.setTitle(`Relatório de operações fiscais | ${input.empresa.name}`)
  pdf.setAuthor('AurumBit Portal')
  pdf.setSubject(`Documentos fiscais eletrônicos | ${input.filtros.periodoLabel}`)
  pdf.setCreator('AurumBit Portal')
  pdf.setProducer('AurumBit Relatórios Fiscais v2')
  pdf.setCreationDate(input.geradoEm)

  const bytes = await pdf.save()
  return {
    bytes,
    pageCount: totalFinal,
    documentos: total.documentos,
    semXml: total.semXml,
    valorCentavos: total.valorCentavos,
    emitidas: total.saida,
    recebidas: total.entrada,
    truncado: orcamento.omitidos > 0,
    omitidos: orcamento.omitidos,
    porModelo: gruposResumo.map(({ meta, agg }) => ({
      modelo: meta.id,
      label: meta.label,
      documentos: agg.documentos,
      entrada: agg.entrada,
      saida: agg.saida,
      semXml: agg.semXml,
      valorCentavos: agg.valorCentavos,
    })),
  }
}
