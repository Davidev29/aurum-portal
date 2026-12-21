import { extractAnchorHits, type PageText } from '../documents/anchor-suggestions'
import type { AnchorHit } from '../../../shared/types'
import type { ExtractInput, ExtractionAdapter } from '../documents/extract-worker-client'

export interface ExtractionCacheOptions {
  /** Limite de bytes de texto em cache (padrão 8 MB). */
  maxBytes?: number
  /** TTL em ms (padrão 60 s). */
  ttlMs?: number
  /** Máximo de entradas (padrão 64). */
  maxEntries?: number
}

interface CacheEntry {
  pages: PageText[]
  createdAt: number
  bytes: number
}

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_TTL_MS = 60_000
const DEFAULT_MAX_ENTRIES = 64

/**
 * Versão lógica da chave do cache. INCREMENTE sempre que o parser (pdfjs) ou o
 * tokenizador de páginas/âncoras mudar: como a chave é
 * `${EXTRACTION_CACHE_VERSION}:${stagingPath}`, um hit gravado pelo motor
 * antigo deixa de casar e a página é extraída de novo.
 */
export const EXTRACTION_CACHE_VERSION = '1'

/**
 * Cache de passada única: na primeira extração de um `stagingPath` delega ao
 * adaptador e guarda `pages`; chamadas seguintes rodam `extractAnchorHits`
 * sobre as páginas em cache (sem abrir o PDF de novo). Nunca persiste em disco.
 */
export class ExtractionCache implements ExtractionAdapter {
  private readonly inner: ExtractionAdapter
  private readonly maxBytes: number
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly store = new Map<string, CacheEntry>()
  private readonly inFlight = new Map<string, Promise<PageText[]>>()
  private totalBytes = 0
  /** Sobe a cada `invalidate`: extração em voo não regrava o que foi invalidado. */
  private generation = 0

  constructor(inner: ExtractionAdapter, options: ExtractionCacheOptions = {}) {
    this.inner = inner
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  }

  private now(): number {
    return Date.now()
  }

  /** Chave lógica: versão do motor de extração + caminho de staging. */
  private cacheKey(stagingPath: string): string {
    return `${EXTRACTION_CACHE_VERSION}:${stagingPath}`
  }

  /** Entrada dentro do TTL; entrada expirada é removida na hora. */
  private freshEntry(stagingPath: string): CacheEntry | undefined {
    const key = this.cacheKey(stagingPath)
    const entry = this.store.get(key)
    if (!entry) return undefined
    if (this.now() - entry.createdAt > this.ttlMs) {
      this.store.delete(key)
      this.totalBytes -= entry.bytes
      return undefined
    }
    return entry
  }

  private evictIfNeeded(): void {
    while (
      (this.store.size >= this.maxEntries || this.totalBytes > this.maxBytes) &&
      this.store.size > 0
    ) {
      // Remove a entrada mais antiga (Map preserva ordem de inserção).
      const firstKey = this.store.keys().next().value
      if (firstKey === undefined) break
      const entry = this.store.get(firstKey)
      if (entry) this.totalBytes -= entry.bytes
      this.store.delete(firstKey)
    }
  }

  private async storePages(stagingPath: string, pages: PageText[]): Promise<void> {
    const key = this.cacheKey(stagingPath)
    const bytes = pages.reduce(
      (sum, page) => sum + page.items.reduce((s, item) => s + item.text.length, 0),
      0,
    )
    const now = this.now()
    for (const [entryKey, entry] of this.store) {
      if (now - entry.createdAt > this.ttlMs) {
        this.totalBytes -= entry.bytes
        this.store.delete(entryKey)
      }
    }
    const prev = this.store.get(key)
    if (prev) this.totalBytes -= prev.bytes
    this.evictIfNeeded()
    this.store.set(key, { pages, createdAt: now, bytes })
    this.totalBytes += bytes
    this.evictIfNeeded()
  }

  /**
   * Extração de páginas com single-flight: chamadas concorrentes para o mesmo
   * `stagingPath` compartilham a mesma promessa e o adaptador interno roda uma
   * única vez. A entrada de `inFlight` é removida no `finally`, inclusive em erro.
   */
  private async pagesFor(stagingPath: string, input?: ExtractInput): Promise<PageText[]> {
    const cached = this.freshEntry(stagingPath)
    if (cached) return cached.pages

    const key = this.cacheKey(stagingPath)
    const pending = this.inFlight.get(key)
    if (pending) return pending

    const inner = this.inner
    let fetchPages: (() => Promise<PageText[]>) | undefined
    if (input && inner.extractWithPages) {
      fetchPages = () => inner.extractWithPages!(input).then((result) => result.pages)
    } else if (inner.extractPages) {
      fetchPages = () => inner.extractPages!({ stagingPath })
    }
    if (!fetchPages) return []

    const promise = (async () => {
      const generation = this.generation
      const pages = await fetchPages()
      // `invalidate` durante a extração não pode ser desfeito pelo resultado tardio.
      if (generation === this.generation) await this.storePages(stagingPath, pages)
      return pages
    })()
    this.inFlight.set(key, promise)
    try {
      return await promise
    } finally {
      this.inFlight.delete(key)
    }
  }

  async extract(input: ExtractInput): Promise<AnchorHit[]> {
    const pages = await this.pagesFor(input.stagingPath, input)
    // Se pages vazias, delega ao adaptador (sem cache efetivo)
    if (pages.length === 0 || pages.every((page) => page.items.length === 0)) {
      return this.inner.extract(input)
    }
    return extractAnchorHits(input.anchors, pages)
  }

  async extractPages(input: { stagingPath: string }): Promise<PageText[]> {
    // Mesmo TTL e mesmo single-flight do extract: entrada expirada é refeita.
    return this.pagesFor(input.stagingPath)
  }

  async extractWithPages(input: ExtractInput): Promise<{ hits: AnchorHit[]; pages: PageText[] }> {
    const hits = await this.extract(input)
    const cached = this.freshEntry(input.stagingPath)
    return { hits, pages: cached?.pages ?? [] }
  }

  async suggest(input: {
    stagingPath: string
    page?: number
    textQuery?: string
  }): Promise<import('../../../shared/types').AnchorSuggestion[]> {
    return (await this.inner.suggest?.(input)) ?? []
  }

  invalidate(stagingPath?: string): void {
    // Extração em voo que terminar depois não regrava o que foi invalidado.
    this.generation += 1
    if (stagingPath) {
      const key = this.cacheKey(stagingPath)
      const entry = this.store.get(key)
      if (entry) this.totalBytes -= entry.bytes
      this.store.delete(key)
    } else {
      this.store.clear()
      this.totalBytes = 0
    }
    this.inner.invalidate?.(stagingPath)
  }

  cancelAll?(): void {
    this.invalidate()
    this.inner.cancelAll?.()
  }
}
