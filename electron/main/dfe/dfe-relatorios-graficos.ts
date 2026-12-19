import { rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import type { MesAgregado } from './dfe-relatorios-dados'

/**
 * Gráficos vetoriais do relatório fiscal desenhados direto no PDF (pdf-lib):
 * barras horizontais, colunas empilhadas, rosca e barra segmentada. Sem
 * dependência de biblioteca de gráficos e sem imagem rasterizada.
 *
 * Regra do relatório: cada gráfico responde a uma pergunta DIFERENTE
 * (de quem comprou, para quem emitiu, quando, o quê, quão completo) e todos
 * são proporcionais aos dados reais passados pelo orquestrador.
 */

export interface GraficoCtx {
  page: PDFPage
  font: PDFFont
  bold: PDFFont
  /** Área útil do gráfico em coordenadas PDF (x,y = canto inferior esquerdo). */
  x: number
  y: number
  w: number
  h: number
}

export const GRAFICO_CORES = {
  emitidas: rgb(0.08, 0.24, 0.48),
  recebidas: rgb(0.05, 0.45, 0.42),
  amber: rgb(0.72, 0.48, 0.06),
  lilac: rgb(0.42, 0.32, 0.62),
  slate: rgb(0.36, 0.4, 0.46),
  rose: rgb(0.66, 0.24, 0.3),
  soft: rgb(0.93, 0.94, 0.96),
  line: rgb(0.82, 0.84, 0.87),
  muted: rgb(0.42, 0.45, 0.5),
  ink: rgb(0.09, 0.1, 0.14),
  white: rgb(1, 1, 1),
}

export const GRAFICO_PALETA = [
  GRAFICO_CORES.emitidas,
  GRAFICO_CORES.recebidas,
  GRAFICO_CORES.amber,
  GRAFICO_CORES.lilac,
  GRAFICO_CORES.slate,
  GRAFICO_CORES.rose,
]

type Cor = ReturnType<typeof rgb>

function truncar(texto: string, font: PDFFont, size: number, maxWidth: number): string {
  const safe = (texto ?? '').trim()
  if (font.widthOfTextAtSize(safe, size) <= maxWidth) return safe
  let out = safe
  while (out.length > 1 && font.widthOfTextAtSize(`${out}...`, size) > maxWidth) {
    out = out.slice(0, -1)
  }
  return `${out}...`
}

function texto(
  ctx: GraficoCtx,
  valor: string | null | undefined,
  x: number,
  y: number,
  opts: {
    size?: number
    font?: PDFFont
    color?: Cor
    align?: 'left' | 'right' | 'center'
    maxWidth?: number
  } = {},
): void {
  const safe = (valor ?? '').trim()
  if (!safe) return
  const size = opts.size ?? 7
  const font = opts.font ?? ctx.font
  const limitado = opts.maxWidth ? truncar(safe, font, size, opts.maxWidth) : safe
  const largura = font.widthOfTextAtSize(limitado, size)
  const drawX = opts.align === 'right' ? x - largura : opts.align === 'center' ? x - largura / 2 : x
  ctx.page.drawText(limitado, { x: drawX, y, size, font, color: opts.color ?? GRAFICO_CORES.ink })
}

/** Valor monetário compacto para eixos e rótulos: R$ 12,3 mil · R$ 1,2 mi. */
export function formatCompacto(centavos: number): string {
  const reais = (centavos ?? 0) / 100
  const abs = Math.abs(reais)
  if (abs >= 1_000_000) {
    return `R$ ${(reais / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
  }
  if (abs >= 1_000) {
    return `R$ ${(reais / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`
  }
  return `R$ ${reais.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function vazio(ctx: GraficoCtx, mensagem: string): void {
  texto(ctx, mensagem, ctx.x + ctx.w / 2, ctx.y + ctx.h / 2 - 3, {
    size: 7.5,
    color: GRAFICO_CORES.muted,
    align: 'center',
    maxWidth: ctx.w - 8,
  })
}

function tetoBonito(valor: number): number {
  if (valor <= 5) return 5
  const potencia = 10 ** Math.floor(Math.log10(valor))
  const n = valor / potencia
  const passo = n <= 2 ? 2 : n <= 5 ? 5 : 10
  return passo * potencia
}

// ---------------------------------------------------------------------------
// Barras horizontais — "de quem comprou mais" / "para quem emitiu mais"
// ---------------------------------------------------------------------------

export interface BarraHorizontalItem {
  label: string
  valor: number
  detalhe?: string
}

export function desenharBarrasHorizontais(
  ctx: GraficoCtx,
  itens: BarraHorizontalItem[],
  opts: {
    cor: Cor
    vazio: string
    formatar?: (valor: number) => string
    rodape?: string | null
  },
): void {
  if (itens.length === 0) {
    vazio(ctx, opts.vazio)
    return
  }
  const formatar = opts.formatar ?? formatCompacto
  const max = Math.max(1, ...itens.map((i) => i.valor))
  const areaH = ctx.h - (opts.rodape ? 12 : 0)
  // Fileira compacta no topo: com poucos itens a barra não estica pela página.
  const rowH = Math.min(34, areaH / itens.length)
  const barH = Math.min(8, Math.max(4, rowH * 0.3))

  itens.forEach((item, index) => {
    const topo = ctx.y + ctx.h - index * rowH - (opts.rodape ? 12 : 0)
    const rotuloY = topo - 8
    const valorTexto = formatar(item.valor)
    const valorW = ctx.font.widthOfTextAtSize(valorTexto, 6.3)
    texto(ctx, item.label, ctx.x, rotuloY, {
      size: 7,
      maxWidth: ctx.w - valorW - 8,
    })
    texto(ctx, valorTexto, ctx.x + ctx.w, rotuloY, {
      size: 6.3,
      align: 'right',
      color: GRAFICO_CORES.muted,
    })
    const barraY = topo - 8 - barH - 3
    ctx.page.drawRectangle({
      x: ctx.x,
      y: barraY,
      width: ctx.w,
      height: barH,
      color: GRAFICO_CORES.soft,
    })
    const largura = Math.max(1.5, (item.valor / max) * ctx.w)
    ctx.page.drawRectangle({ x: ctx.x, y: barraY, width: largura, height: barH, color: opts.cor })
    if (item.detalhe && rowH >= 30) {
      texto(ctx, item.detalhe, ctx.x, barraY - 7, {
        size: 5.8,
        color: GRAFICO_CORES.muted,
        maxWidth: ctx.w,
      })
    }
  })

  if (opts.rodape) {
    texto(ctx, opts.rodape, ctx.x, ctx.y, {
      size: 6,
      color: GRAFICO_CORES.muted,
      maxWidth: ctx.w,
    })
  }
}

// ---------------------------------------------------------------------------
// Colunas empilhadas por mês — "quando aconteceu"
// ---------------------------------------------------------------------------

export function desenharColunasMensais(
  ctx: GraficoCtx,
  meses: MesAgregado[],
  opts: { rotuloRecebidas?: string; rotuloEmitidas?: string } = {},
): void {
  if (meses.length === 0) {
    vazio(ctx, 'Sem operações datadas no período.')
    return
  }
  const eixoW = 30
  const eixoH = 12
  const legendaH = 10
  const plotX = ctx.x + eixoW
  const plotY = ctx.y + eixoH
  const plotW = ctx.w - eixoW
  const plotH = ctx.h - eixoH - legendaH
  const max = tetoBonito(Math.max(...meses.map((m) => m.documentos), 1))

  // Grade horizontal com 3 níveis.
  for (const nivel of [0, 0.5, 1]) {
    const gy = plotY + nivel * plotH
    ctx.page.drawRectangle({
      x: plotX,
      y: gy,
      width: plotW,
      height: 0.5,
      color: nivel === 0 ? GRAFICO_CORES.line : GRAFICO_CORES.soft,
    })
    texto(ctx, String(Math.round(max * nivel)), plotX - 4, gy - 2, {
      size: 5.5,
      align: 'right',
      color: GRAFICO_CORES.muted,
    })
  }

  const colW = plotW / meses.length
  const barW = Math.max(2, Math.min(16, colW * 0.52))
  const passoRotulo = Math.max(1, Math.ceil(meses.length / 8))
  meses.forEach((mes, index) => {
    const cx = plotX + index * colW + colW / 2
    const hEntrada = (mes.entrada / max) * plotH
    const hSaida = (mes.saida / max) * plotH
    if (hEntrada > 0) {
      ctx.page.drawRectangle({
        x: cx - barW / 2,
        y: plotY,
        width: barW,
        height: hEntrada,
        color: GRAFICO_CORES.recebidas,
      })
    }
    if (hSaida > 0) {
      ctx.page.drawRectangle({
        x: cx - barW / 2,
        y: plotY + hEntrada,
        width: barW,
        height: hSaida,
        color: GRAFICO_CORES.emitidas,
      })
    }
    if (index % passoRotulo === 0) {
      const [ano, m] = mes.mes.split('-')
      texto(ctx, m && ano ? `${m}/${ano.slice(2)}` : 's/d', cx, ctx.y + 2, {
        size: 5.5,
        align: 'center',
        color: GRAFICO_CORES.muted,
      })
    }
  })

  // Legenda no topo.
  const itens: Array<[string, Cor]> = [
    [opts.rotuloRecebidas ?? 'Recebidas', GRAFICO_CORES.recebidas],
    [opts.rotuloEmitidas ?? 'Emitidas', GRAFICO_CORES.emitidas],
  ]
  let lx = plotX
  const ly = ctx.y + ctx.h - 5
  for (const [label, cor] of itens) {
    ctx.page.drawRectangle({ x: lx, y: ly, width: 6, height: 6, color: cor })
    texto(ctx, label, lx + 9, ly, { size: 6, color: GRAFICO_CORES.muted })
    lx += 9 + ctx.font.widthOfTextAtSize(label, 6) + 12
  }
}

// ---------------------------------------------------------------------------
// Rosca (donut) — "o quê" (composição por modelo)
// ---------------------------------------------------------------------------

export interface FatiaRosca {
  label: string
  valor: number
  cor: Cor
}

/** Anel por polígono: evita depender de arcos SVG e do eixo Y invertido. */
function setorAnel(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  inicio: number,
  fim: number,
): string {
  const passos = 26
  const pontos: string[] = []
  for (let i = 0; i <= passos; i++) {
    const a = inicio + ((fim - inicio) * i) / passos
    // drawSvgPath inverte o Y; já geramos o ponto "espelhado" para o anel cair
    // exatamente em (cx, cy) na página.
    pontos.push(
      `${(cx + Math.cos(a) * rOuter).toFixed(2)} ${(-(cy + Math.sin(a) * rOuter)).toFixed(2)}`,
    )
  }
  for (let i = passos; i >= 0; i--) {
    const a = inicio + ((fim - inicio) * i) / passos
    pontos.push(
      `${(cx + Math.cos(a) * rInner).toFixed(2)} ${(-(cy + Math.sin(a) * rInner)).toFixed(2)}`,
    )
  }
  return `M ${pontos.join(' L ')} Z`
}

export function desenharRosca(
  ctx: GraficoCtx,
  fatias: FatiaRosca[],
  opts: { centroTitulo?: string; centroSub?: string } = {},
): void {
  const itens = fatias.filter((f) => f.valor > 0)
  const total = itens.reduce((acc, f) => acc + f.valor, 0)
  if (total === 0) {
    vazio(ctx, 'Sem documentos no período.')
    return
  }

  const raio = Math.min(ctx.h / 2 - 2, ctx.w * 0.32)
  const cx = ctx.x + raio + 2
  const cy = ctx.y + ctx.h / 2
  const rInner = raio * 0.6

  let angulo = Math.PI / 2
  for (const fatia of itens) {
    const arco = (fatia.valor / total) * Math.PI * 2
    const path = setorAnel(cx, cy, raio, rInner, angulo - arco, angulo)
    ctx.page.drawSvgPath(path, { x: 0, y: 0, color: fatia.cor })
    angulo -= arco
  }

  texto(ctx, opts.centroTitulo ?? String(total), cx, cy + 2, {
    size: 15,
    font: ctx.bold,
    align: 'center',
    color: GRAFICO_CORES.ink,
  })
  texto(ctx, opts.centroSub ?? 'operações', cx, cy - 8, {
    size: 6,
    align: 'center',
    color: GRAFICO_CORES.muted,
  })

  // Legenda à direita.
  const legendaX = cx + raio + 14
  const maxW = ctx.x + ctx.w - legendaX
  const rowH = Math.min(14, (ctx.h - 4) / Math.max(1, itens.length))
  let ly = ctx.y + ctx.h - 8
  for (const fatia of itens) {
    ctx.page.drawRectangle({
      x: legendaX,
      y: ly,
      width: 6,
      height: 6,
      color: fatia.cor,
    })
    texto(ctx, fatia.label, legendaX + 9, ly, {
      size: 6.8,
      maxWidth: maxW - 9,
    })
    const pct = Math.round((fatia.valor / total) * 100)
    texto(ctx, `${fatia.valor} · ${pct}%`, legendaX + 9, ly - 7, {
      size: 5.8,
      color: GRAFICO_CORES.muted,
      maxWidth: maxW - 9,
    })
    ly -= rowH
  }
}

// ---------------------------------------------------------------------------
// Barra segmentada horizontal — "quão completo está o acervo"
// ---------------------------------------------------------------------------

export interface SegmentoBarra {
  label: string
  valor: number
  cor: Cor
}

export function desenharBarraSegmentada(
  ctx: GraficoCtx,
  segmentos: SegmentoBarra[],
  opts: { altura?: number } = {},
): void {
  const total = segmentos.reduce((acc, s) => acc + s.valor, 0)
  if (total === 0) {
    vazio(ctx, 'Sem documentos no período.')
    return
  }
  const altura = opts.altura ?? 18
  const yBarra = ctx.y + ctx.h - altura - 2
  let x = ctx.x
  for (const segmento of segmentos) {
    if (segmento.valor <= 0) continue
    const largura = (segmento.valor / total) * ctx.w
    ctx.page.drawRectangle({ x, y: yBarra, width: largura, height: altura, color: segmento.cor })
    x += largura
  }

  // Legenda em duas colunas abaixo da barra.
  const colW = ctx.w / 2
  segmentos.forEach((segmento, index) => {
    const col = index % 2
    const row = Math.floor(index / 2)
    const lx = ctx.x + col * colW
    const ly = yBarra - 12 - row * 12
    ctx.page.drawRectangle({ x: lx, y: ly, width: 6, height: 6, color: segmento.cor })
    texto(ctx, `${segmento.label}: ${segmento.valor}`, lx + 9, ly, {
      size: 6.6,
      color: GRAFICO_CORES.muted,
      maxWidth: colW - 14,
    })
  })
}
