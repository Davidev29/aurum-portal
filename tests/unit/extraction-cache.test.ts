import { describe, expect, it, vi } from 'vitest'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import {
  EXTRACTION_CACHE_VERSION,
  ExtractionCache,
} from '../../electron/main/lexical/extraction-cache'

import type { PageText } from '../../electron/main/documents/anchor-suggestions'
import type { ExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import type { AnchorHit, DocumentAnchor } from '../../shared/types'

const anchors: DocumentAnchor[] = [
  {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.05 },
    anchorText: 'COMPETENCIA',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'region-text',
    multiline: true,
    confidence: 'high',
  },
]

const pages: PageText[] = [
  {
    page: 1,
    items: [{ text: 'COMPETENCIA 11/2026', bbox: { x: 0.1, y: 0.1, width: 0.4, height: 0.05 } }],
  },
]

/**
 * Adaptador controlável: cada `extractPages` fica pendente até o teste
 * resolver/rejeitar, o que permite observar o single-flight de verdade.
 */
class DeferredExtractionAdapter implements ExtractionAdapter {
  pagesCalls = 0
  private readonly pending: Array<{
    resolve: (pages: PageText[]) => void
    reject: (error: Error) => void
  }> = []

  async extract(): Promise<AnchorHit[]> {
    return []
  }

  extractPages(): Promise<PageText[]> {
    this.pagesCalls += 1
    return new Promise<PageText[]>((resolve, reject) => {
      this.pending.push({ resolve, reject })
    })
  }

  resolveAll(value: PageText[]): void {
    for (const item of this.pending.splice(0)) item.resolve(value)
  }

  rejectAll(error: Error): void {
    for (const item of this.pending.splice(0)) item.reject(error)
  }
}

describe('ExtractionCache (passada única)', () => {
  it('três lotes = uma chamada ao adaptador e mesmos hits', async () => {
    const fake = new FakeExtractionAdapter()
    const spy = vi.spyOn(fake, 'extract')
    const cache = new ExtractionCache(fake, { ttlMs: 60_000 })
    const lot1 = await cache.extract({ stagingPath: 'staging/a.pdf', anchors })
    const lot2 = await cache.extract({ stagingPath: 'staging/a.pdf', anchors })
    const lot3 = await cache.extract({ stagingPath: 'staging/a.pdf', anchors })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(lot1).toEqual(lot2)
    expect(lot2).toEqual(lot3)
  })

  it('expiração força nova extração', async () => {
    const fake = new FakeExtractionAdapter()
    const spy = vi.spyOn(fake, 'extract')
    const cache = new ExtractionCache(fake, { ttlMs: 1 })
    await cache.extract({ stagingPath: 'staging/b.pdf', anchors })
    await new Promise((r) => setTimeout(r, 5))
    await cache.extract({ stagingPath: 'staging/b.pdf', anchors })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('invalidação força nova extração', async () => {
    const fake = new FakeExtractionAdapter()
    const spy = vi.spyOn(fake, 'extract')
    const cache = new ExtractionCache(fake, { ttlMs: 60_000 })
    await cache.extract({ stagingPath: 'staging/c.pdf', anchors })
    cache.invalidate('staging/c.pdf')
    await cache.extract({ stagingPath: 'staging/c.pdf', anchors })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('caminhos diferentes não compartilham cache', async () => {
    const fake = new FakeExtractionAdapter()
    const spy = vi.spyOn(fake, 'extract')
    const cache = new ExtractionCache(fake, { ttlMs: 60_000 })
    await cache.extract({ stagingPath: 'staging/x.pdf', anchors })
    await cache.extract({ stagingPath: 'staging/y.pdf', anchors })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('duas chamadas concorrentes ao mesmo stagingPath extraem uma única vez', async () => {
    const inner = new DeferredExtractionAdapter()
    const cache = new ExtractionCache(inner, { ttlMs: 60_000 })
    const first = cache.extractPages({ stagingPath: 'staging/concorrente.pdf' })
    const second = cache.extractPages({ stagingPath: 'staging/concorrente.pdf' })
    // Ambas compartilham a mesma promessa em inFlight.
    expect(inner.pagesCalls).toBe(1)
    inner.resolveAll(pages)
    await expect(first).resolves.toEqual(pages)
    await expect(second).resolves.toEqual(pages)
    expect(inner.pagesCalls).toBe(1)
  })

  it('erro em voo limpa o inFlight e permite nova tentativa', async () => {
    const inner = new DeferredExtractionAdapter()
    const cache = new ExtractionCache(inner, { ttlMs: 60_000 })
    const first = cache.extractPages({ stagingPath: 'staging/erro.pdf' })
    const second = cache.extractPages({ stagingPath: 'staging/erro.pdf' })
    expect(inner.pagesCalls).toBe(1)
    // Handlers anexados antes da rejeição para não gerar unhandled rejection.
    const firstCheck = expect(first).rejects.toThrow('falha de extração')
    const secondCheck = expect(second).rejects.toThrow('falha de extração')
    inner.rejectAll(new Error('falha de extração'))
    await firstCheck
    await secondCheck
    // finally removeu a entrada: a próxima chamada chama o adaptador de novo.
    const retry = cache.extractPages({ stagingPath: 'staging/erro.pdf' })
    expect(inner.pagesCalls).toBe(2)
    inner.resolveAll(pages)
    await expect(retry).resolves.toEqual(pages)
  })

  it('TTL expirado também invalida extractPages', async () => {
    const fake = new FakeExtractionAdapter()
    const spy = vi.spyOn(fake, 'extractPages')
    const cache = new ExtractionCache(fake, { ttlMs: 1 })
    await cache.extractPages({ stagingPath: 'staging/ttl.pdf' })
    await new Promise((r) => setTimeout(r, 5))
    await cache.extractPages({ stagingPath: 'staging/ttl.pdf' })
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('a chave lógica inclui EXTRACTION_CACHE_VERSION', async () => {
    const fake = new FakeExtractionAdapter()
    const cache = new ExtractionCache(fake, { ttlMs: 60_000 })
    await cache.extractPages({ stagingPath: 'staging/versao.pdf' })
    // Documenta o contrato: a versão do motor/parser compõe a chave. Quando o
    // parser ou o tokenizador mudar, EXTRACTION_CACHE_VERSION é incrementada e
    // os hits antigos deixam de casar.
    expect(EXTRACTION_CACHE_VERSION).not.toBe('')
    const store = (cache as unknown as { store: Map<string, unknown> }).store
    expect([...store.keys()]).toEqual([`${EXTRACTION_CACHE_VERSION}:staging/versao.pdf`])
    expect(store.has('staging/versao.pdf')).toBe(false)
  })

  it('invalidate durante a extração impede regravar o cache', async () => {
    const inner = new DeferredExtractionAdapter()
    const cache = new ExtractionCache(inner, { ttlMs: 60_000 })
    const run = cache.extractPages({ stagingPath: 'staging/invalida.pdf' })
    expect(inner.pagesCalls).toBe(1)
    cache.invalidate('staging/invalida.pdf')
    inner.resolveAll(pages)
    await expect(run).resolves.toEqual(pages)
    const store = (cache as unknown as { store: Map<string, unknown> }).store
    expect(store.size).toBe(0)
  })
})
