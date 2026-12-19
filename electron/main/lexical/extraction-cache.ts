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

  constructor(inner: ExtractionAdapter, options: ExtractionCacheOptions = {}) {
    this.inner = inner
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  }

  private now(): number {
    return Date.now()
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
    const bytes = pages.reduce(
      (sum, page) => sum + page.items.reduce((s, item) => s + item.text.length, 0),
      0,
    )
    const now = this.now()
    for (const [key, entry] of this.store) {
      if (now - entry.createdAt > this.ttlMs) {
        this.totalBytes -= entry.bytes
        this.store.delete(key)
      }
    }
    const prev = this.store.get(stagingPath)
    if (prev) this.totalBytes -= prev.bytes
    this.evictIfNeeded()
    this.store.set(stagingPath, { pages, createdAt: now, bytes })
    this.totalBytes += bytes
    this.evictIfNeeded()
  }

  async extract(input: ExtractInput): Promise<AnchorHit[]> {
    const stagingPath = input.stagingPath
    const cached = this.store.get(stagingPath)
    const now = this.now()
    if (cached && now - cached.createdAt <= this.ttlMs) {
      // cache hit: roda extractAnchorHits sobre pages
      const recomputed = extractAnchorHits(input.anchors, cached.pages)
      // Se pages vazias, delega ao adaptador (sem cache efetivo)
      if (cached.pages.length === 0 || cached.pages.every((p) => p.items.length === 0)) {
        return this.inner.extract(input)
      }
      return recomputed
    }

    // cache miss: tenta obter pages do adaptador
    if (this.inner.extractWithPages) {
      const result = await this.inner.extractWithPages(input)
      await this.storePages(stagingPath, result.pages)
      if (result.pages.length === 0 || result.pages.every((p) => p.items.length === 0)) {
        return this.inner.extract(input)
      }
      return extractAnchorHits(input.anchors, result.pages)
    }
    if (this.inner.extractPages) {
      const pages = await this.inner.extractPages({ stagingPath })
      await this.storePages(stagingPath, pages)
      if (pages.length === 0 || pages.every((p) => p.items.length === 0)) {
        return this.inner.extract(input)
      }
      return extractAnchorHits(input.anchors, pages)
    }
    // Sem suporte a pages: delega sempre
    return this.inner.extract(input)
  }

  async extractPages(input: { stagingPath: string }): Promise<PageText[]> {
    const cached = this.store.get(input.stagingPath)
    if (cached) return cached.pages
    if (this.inner.extractPages) {
      const pages = await this.inner.extractPages(input)
      await this.storePages(input.stagingPath, pages)
      return pages
    }
    return []
  }

  async extractWithPages(input: ExtractInput): Promise<{ hits: AnchorHit[]; pages: PageText[] }> {
    const hits = await this.extract(input)
    const cached = this.store.get(input.stagingPath)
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
    if (stagingPath) {
      const entry = this.store.get(stagingPath)
      if (entry) this.totalBytes -= entry.bytes
      this.store.delete(stagingPath)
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
