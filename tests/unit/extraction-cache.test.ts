import { describe, expect, it, vi } from 'vitest'
import { FakeExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import { ExtractionCache } from '../../electron/main/lexical/extraction-cache'

import type { DocumentAnchor } from '../../shared/types'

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
})
