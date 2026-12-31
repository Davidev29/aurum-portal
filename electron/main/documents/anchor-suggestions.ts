import { isSafeRegex } from '../../../shared/contracts'
import { FILES_ANCHOR_MIN_RATIO } from '../../../shared/constants'
import type {
  AnchorBbox,
  AnchorHit,
  AnchorSuggestion,
  DocumentAnchor,
  DocumentAnchorType,
} from '../../../shared/types'
import { fileAppError } from '../errors'

/** Item de texto já normalizado (bbox 0..1, origem superior-esquerda). */
export interface TextItem {
  text: string
  bbox: AnchorBbox
}

/** Texto de uma página, na ordem em que o pdfjs devolveu. */
export interface PageText {
  page: number
  items: TextItem[]
}

const CONFIDENCE_BY_ANCHOR = { high: 95, medium: 80, low: 60 } as const

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Bbox sempre dentro da página e acima do mínimo de 0,05% (D19). */
export function clampBbox(box: AnchorBbox): AnchorBbox {
  const x = clamp(box.x, 0, 1 - FILES_ANCHOR_MIN_RATIO)
  const y = clamp(box.y, 0, 1 - FILES_ANCHOR_MIN_RATIO)
  return {
    x,
    y,
    width: clamp(box.width, FILES_ANCHOR_MIN_RATIO, 1 - x),
    height: clamp(box.height, FILES_ANCHOR_MIN_RATIO, 1 - y),
  }
}

export function bboxArea(box: AnchorBbox): number {
  return Math.max(0, box.width) * Math.max(0, box.height)
}

export function bboxIntersection(a: AnchorBbox, b: AnchorBbox): AnchorBbox | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= x || bottom <= y) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** IoU com união não-nula; 0 quando não há interseção. */
export function bboxIoU(a: AnchorBbox, b: AnchorBbox): number {
  const intersection = bboxIntersection(a, b)
  if (!intersection) return 0
  const union = bboxArea(a) + bboxArea(b) - bboxArea(intersection)
  return union > 0 ? bboxArea(intersection) / union : 0
}

export function bboxCenter(box: AnchorBbox): { x: number; y: number } {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

export function bboxCenterInside(point: { x: number; y: number }, box: AnchorBbox): boolean {
  return (
    point.x >= box.x &&
    point.x <= box.x + box.width &&
    point.y >= box.y &&
    point.y <= box.y + box.height
  )
}

export function unionBbox(items: TextItem[], fallback: AnchorBbox): AnchorBbox {
  if (items.length === 0) return clampBbox(fallback)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const item of items) {
    minX = Math.min(minX, item.bbox.x)
    minY = Math.min(minY, item.bbox.y)
    maxX = Math.max(maxX, item.bbox.x + item.bbox.width)
    maxY = Math.max(maxY, item.bbox.y + item.bbox.height)
  }
  return clampBbox({ x: minX, y: minY, width: maxX - minX, height: maxY - minY })
}

/** Ordem de leitura: linha (y) primeiro, depois coluna (x). */
export function sortReadingOrder(items: TextItem[]): TextItem[] {
  return [...items].sort((a, b) => {
    const ay = bboxCenter(a.bbox).y
    const by = bboxCenter(b.bbox).y
    const tolerance = Math.max(a.bbox.height, b.bbox.height) * 0.4
    if (Math.abs(ay - by) > tolerance) return ay - by
    return bboxCenter(a.bbox).x - bboxCenter(b.bbox).x
  })
}

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function joinText(items: TextItem[], multiline: boolean): string {
  const ordered = sortReadingOrder(items)
  let value = ''
  let previousY: number | null = null
  for (const item of ordered) {
    const centerY = bboxCenter(item.bbox).y
    if (!value) {
      value = item.text.trim()
    } else if (
      multiline &&
      previousY !== null &&
      Math.abs(centerY - previousY) > item.bbox.height * 0.5
    ) {
      value += `\n${item.text.trim()}`
    } else {
      value += ` ${item.text.trim()}`
    }
    previousY = centerY
  }
  return value
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, 4000)
}

/** `region-text`: todo item que intersecta com IoU ≥ 0,3 ou cujo centro cai na região. */
export function collectRegionText(anchor: DocumentAnchor, page: PageText): TextItem[] {
  return sortReadingOrder(
    page.items.filter(
      (item) =>
        bboxIoU(anchor.bbox, item.bbox) >= 0.3 ||
        bboxCenterInside(bboxCenter(item.bbox), anchor.bbox),
    ),
  )
}

function findLabel(anchor: DocumentAnchor, page: PageText): TextItem | null {
  const wanted = anchor.anchorText ? normalizeText(anchor.anchorText) : null
  const candidates = page.items.filter((item) =>
    wanted ? normalizeText(item.text).includes(wanted) : bboxIoU(anchor.bbox, item.bbox) >= 0.3,
  )
  if (candidates.length === 0) return null
  // Prefere o rótulo mais próximo do centro da região e, depois, o menor.
  const center = bboxCenter(anchor.bbox)
  return [...candidates].sort((a, b) => {
    const ac = bboxCenter(a.bbox)
    const bc = bboxCenter(b.bbox)
    const da = Math.hypot(ac.x - center.x, ac.y - center.y)
    const db = Math.hypot(bc.x - center.x, bc.y - center.y)
    if (Math.abs(da - db) > 0.0001) return da - db
    return bboxArea(a.bbox) - bboxArea(b.bbox)
  })[0]!
}

function labelRight(anchor: DocumentAnchor, page: PageText): TextItem[] {
  const label = findLabel(anchor, page)
  if (!label) return []
  const labelCenter = bboxCenter(label.bbox)
  const corridorRight = Math.min(1, label.bbox.x + label.bbox.width + 0.5)
  return sortReadingOrder(
    page.items.filter((item) => {
      if (item === label) return false
      const center = bboxCenter(item.bbox)
      const sameLine =
        Math.abs(center.y - labelCenter.y) <= Math.max(label.bbox.height, item.bbox.height)
      return sameLine && center.x >= label.bbox.x + label.bbox.width && center.x <= corridorRight
    }),
  )
}

function labelBelow(anchor: DocumentAnchor, page: PageText): TextItem[] {
  const label = findLabel(anchor, page)
  if (!label) return []
  const corridorBottom = Math.min(1, label.bbox.y + label.bbox.height + 0.2)
  return sortReadingOrder(
    page.items.filter((item) => {
      if (item === label) return false
      const center = bboxCenter(item.bbox)
      const overlapsX =
        center.x >= label.bbox.x - label.bbox.width * 0.5 &&
        center.x <= label.bbox.x + label.bbox.width * 1.5
      return overlapsX && center.y > label.bbox.y + label.bbox.height && center.y <= corridorBottom
    }),
  )
}

function nearestItem(anchor: DocumentAnchor, page: PageText): TextItem[] {
  if (page.items.length === 0) return []
  const center = bboxCenter(anchor.bbox)
  const withDistance = page.items.map((item) => {
    const itemCenter = bboxCenter(item.bbox)
    return { item, distance: Math.hypot(itemCenter.x - center.x, itemCenter.y - center.y) }
  })
  withDistance.sort((a, b) => a.distance - b.distance)
  return [withDistance[0]!.item]
}

function makeHit(anchor: DocumentAnchor, items: TextItem[], confidence: number): AnchorHit {
  const found = items.length > 0
  return {
    fieldName: anchor.fieldName,
    value: found ? joinText(items, anchor.multiline) : '',
    confidence: found ? clamp(Math.round(confidence), 0, 100) : 0,
    method: anchor.strategy,
    bbox: unionBbox(items, anchor.bbox),
    strategy: anchor.strategy,
  }
}

/**
 * Executa a estratégia da âncora sobre o texto já normalizado da página.
 * Regex só roda aqui (no worker) e apenas com `isSafeRegex` de A1.
 */
export function applyAnchorStrategy(anchor: DocumentAnchor, page: PageText): AnchorHit {
  const base = CONFIDENCE_BY_ANCHOR[anchor.confidence]
  switch (anchor.strategy) {
    case 'region-text': {
      const items = collectRegionText(anchor, page)
      return makeHit(anchor, items, base)
    }
    case 'label-right': {
      const items = labelRight(anchor, page)
      return makeHit(anchor, items, anchor.anchorText ? base : Math.max(0, base - 15))
    }
    case 'label-below': {
      const items = labelBelow(anchor, page)
      return makeHit(anchor, items, anchor.anchorText ? base : Math.max(0, base - 15))
    }
    case 'nearest': {
      const items = nearestItem(anchor, page)
      return makeHit(anchor, items, base)
    }
    case 'regex': {
      if (!anchor.pattern || !isSafeRegex(anchor.pattern)) {
        throw fileAppError('ANCHOR_INVALID_REGION', 'Regex da âncora é inválida ou insegura')
      }
      const items = collectRegionText(anchor, page)
      const expression = new RegExp(anchor.pattern, 'gi')
      // O valor do hit são os TRECHOS casados, nunca o bloco inteiro da região:
      // regiões com CNPJ/competência/valor adjacentes poluiriam a extração.
      const matchedItems: TextItem[] = []
      for (const item of items) {
        for (const match of item.text.matchAll(expression)) {
          if (match[0]) matchedItems.push({ text: match[0], bbox: item.bbox })
          if (matchedItems.length >= 50) break
        }
        if (matchedItems.length >= 50) break
      }
      if (matchedItems.length > 0) {
        return makeHit(anchor, matchedItems, Math.min(base, 90))
      }
      // Padrão que atravessa itens: preserva só os trechos casados do bloco.
      const source = joinText(items, anchor.multiline)
      const matches: string[] = []
      for (const match of source.matchAll(expression)) {
        if (match[0]) matches.push(match[0])
        if (matches.length >= 50) break
      }
      if (matches.length === 0) return makeHit(anchor, [], 0)
      return {
        ...makeHit(anchor, [], Math.min(base, 90)),
        value: matches.join(anchor.multiline ? '\n' : ' '),
        confidence: clamp(Math.round(Math.min(base, 90)), 0, 100),
        bbox: unionBbox(items, anchor.bbox),
      }
    }
  }
}

/** Aplica todas as âncoras às páginas correspondentes. */
export function extractAnchorHits(anchors: DocumentAnchor[], pages: PageText[]): AnchorHit[] {
  const byPage = new Map<number, PageText>()
  for (const page of pages) byPage.set(page.page, page)
  const hits: AnchorHit[] = []
  for (const anchor of anchors) {
    const page = byPage.get(anchor.page)
    if (!page) {
      hits.push(makeHit(anchor, [], 0))
      continue
    }
    hits.push(applyAnchorStrategy(anchor, page))
  }
  return hits
}

const FIELD_PATTERNS: Array<{ type: DocumentAnchorType; pattern: RegExp }> = [
  {
    type: 'competence',
    pattern: /(compet[eê]ncia|per[ií]odo|refer[eê]ncia|(0?[1-9]|1[0-2])[./-](19|20)\d{2})/i,
  },
  { type: 'protocol', pattern: /(protocolo|recibo|comprovante|n[uú]mero\s+de\s+controle)/i },
  { type: 'value', pattern: /(valor|total|imposto|devido|r\$)/i },
  { type: 'partner', pattern: /(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})/ },
]

function detectType(text: string): DocumentAnchorType {
  const normalized = normalizeText(text)
  for (const entry of FIELD_PATTERNS) if (entry.pattern.test(normalized)) return entry.type
  return 'free'
}

/** Sugestões de blocos de texto para o editor (snap opcional). */
export function suggestAnchors(
  pages: PageText[],
  options: { page?: number; textQuery?: string; maxSuggestions?: number } = {},
): AnchorSuggestion[] {
  const query = options.textQuery ? normalizeText(options.textQuery) : null
  const maxSuggestions = options.maxSuggestions ?? 40
  const suggestions: AnchorSuggestion[] = []
  const counters = new Map<DocumentAnchorType, number>()
  for (const page of pages) {
    if (options.page !== undefined && page.page !== options.page) continue
    const ordered = sortReadingOrder(page.items)
    let block: TextItem[] = []
    let blockY: number | null = null
    const flush = () => {
      if (block.length === 0) return
      const text = joinText(block, true)
      if (text && (!query || normalizeText(text).includes(query))) {
        const type = detectType(text)
        const next = (counters.get(type) ?? 0) + 1
        counters.set(type, next)
        suggestions.push({
          fieldName: `${type}-${next}`,
          type,
          page: page.page,
          bbox: unionBbox(block, block[0]!.bbox),
          textPreview: text.slice(0, 200),
          confidence: type === 'free' ? 60 : 85,
        })
      }
      block = []
      blockY = null
    }
    for (const item of ordered) {
      const centerY = bboxCenter(item.bbox).y
      const tolerance = Math.max(item.bbox.height, 0.008)
      if (blockY === null || Math.abs(centerY - blockY) <= tolerance) {
        block.push(item)
        blockY = blockY === null ? centerY : (blockY + centerY) / 2
      } else {
        flush()
        block.push(item)
        blockY = centerY
      }
    }
    flush()
    if (suggestions.length >= maxSuggestions) break
  }
  return suggestions.slice(0, maxSuggestions)
}
