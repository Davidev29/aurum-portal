import { describe, expect, it } from 'vitest'
import {
  applyAnchorStrategy,
  bboxIoU,
  collectRegionText,
  extractAnchorHits,
  suggestAnchors,
  type PageText,
  type TextItem,
} from '../../electron/main/documents/anchor-suggestions'
import type { DocumentAnchor } from '../../shared/types'

function anchor(overrides: Partial<DocumentAnchor> = {}): DocumentAnchor {
  return {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.5, height: 0.08 },
    anchorText: 'COMPETÊNCIA',
    fieldName: 'competencia',
    type: 'competence',
    strategy: 'region-text',
    multiline: true,
    confidence: 'high',
    ...overrides,
  }
}

function item(text: string, x: number, y: number, width = 0.08, height = 0.02): TextItem {
  return { text, bbox: { x, y, width, height } }
}

const page: PageText = {
  page: 1,
  items: [
    // Ordem embaralhada de propósito: a estratégia deve ordenar em leitura.
    item('2026', 0.5, 0.11),
    item('COMPETÊNCIA', 0.1, 0.1),
    item('11/', 0.3, 0.11),
    item('VALOR', 0.1, 0.3),
    item('1.234,56', 0.35, 0.3),
  ],
}

describe('estratégias de âncora de tamanho livre', () => {
  it('IoU e centro: região pequena e região de página inteira', () => {
    const small = { x: 0.1, y: 0.1, width: 0.0005, height: 0.0005 }
    expect(bboxIoU(small, small)).toBeCloseTo(1)
    expect(bboxIoU(small, { x: 0.9, y: 0.9, width: 0.01, height: 0.01 })).toBe(0)
    const full = collectRegionText(
      anchor({ bbox: { x: 0, y: 0, width: 1, height: 1 }, anchorText: undefined }),
      page,
    )
    expect(full).toHaveLength(5)
    const tiny = collectRegionText(anchor({ bbox: small, anchorText: undefined }), page)
    expect(tiny).toHaveLength(0)
  })

  it('region-text ordena em ordem de leitura e honra multiline', () => {
    const hit = applyAnchorStrategy(anchor(), page)
    expect(hit.method).toBe('region-text')
    expect(hit.value).toContain('COMPETÊNCIA')
    expect(hit.value.indexOf('COMPETÊNCIA')).toBeLessThan(hit.value.indexOf('11/'))
    expect(hit.value.indexOf('11/')).toBeLessThan(hit.value.indexOf('2026'))
    expect(hit.confidence).toBeGreaterThanOrEqual(80)
    const singleLine = applyAnchorStrategy(anchor({ multiline: false }), page)
    expect(singleLine.value).not.toContain('\n')
  })

  it('label-right e label-below leem o corredor correto', () => {
    const right = applyAnchorStrategy(anchor({ strategy: 'label-right' }), page)
    expect(right.value).toContain('11/')
    expect(right.value).toContain('2026')
    expect(right.value).not.toContain('VALOR')
    const below = applyAnchorStrategy(
      anchor({
        strategy: 'label-below',
        anchorText: 'VALOR',
        bbox: { x: 0.1, y: 0.29, width: 0.12, height: 0.02 },
      }),
      page,
    )
    expect(below.value).toBe('')
    const belowWithValue = applyAnchorStrategy(
      anchor({
        strategy: 'label-below',
        anchorText: 'VALOR',
        bbox: { x: 0.1, y: 0.29, width: 0.12, height: 0.02 },
      }),
      { page: 1, items: [item('VALOR', 0.1, 0.3), item('1.234,56', 0.12, 0.32)] },
    )
    expect(belowWithValue.value).toContain('1.234,56')
  })

  it('nearest pega o item mais próximo do centro', () => {
    const hit = applyAnchorStrategy(
      anchor({
        strategy: 'nearest',
        bbox: { x: 0.28, y: 0.1, width: 0.02, height: 0.02 },
      }),
      page,
    )
    expect(hit.value).toBe('11/')
  })

  it('regex roda apenas com padrão seguro', () => {
    const ok = applyAnchorStrategy(
      anchor({ strategy: 'regex', pattern: '\\d{2}/\\s*\\d{4}', anchorText: undefined }),
      page,
    )
    expect(ok.value).toContain('11/')
    expect(ok.confidence).toBeGreaterThan(0)
    expect(() =>
      applyAnchorStrategy(
        anchor({ strategy: 'regex', pattern: '(a+)+$', anchorText: undefined }),
        page,
      ),
    ).toThrow(/insegura|inválida/i)
  })

  it('página ausente gera hit vazio (fail-closed) e extração agrupa por página', () => {
    const hits = extractAnchorHits([anchor(), anchor({ page: 2, fieldName: 'outro' })], [page])
    expect(hits[0]!.value).not.toBe('')
    expect(hits[1]!.value).toBe('')
    expect(hits[1]!.confidence).toBe(0)
  })

  it('sugere blocos tipados com prévia curta', () => {
    const suggestions = suggestAnchors([
      {
        page: 1,
        items: [
          item('COMPETÊNCIA', 0.1, 0.1),
          item('11/2026', 0.3, 0.1),
          item('PROTOCOLO 123456', 0.1, 0.2),
        ],
      },
    ])
    expect(suggestions.length).toBeGreaterThanOrEqual(2)
    expect(suggestions.some((s) => s.type === 'competence')).toBe(true)
    expect(suggestions.every((s) => (s.textPreview?.length ?? 0) <= 200)).toBe(true)
  })
})
