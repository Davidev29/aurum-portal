import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ScreenSkeleton, type ScreenSkeletonVariant } from '../../src/components/ui/primitives'

const variants: ScreenSkeletonVariant[] = [
  'access',
  'table',
  'cards',
  'matrix',
  'signature',
  'settings',
  'detail',
  'list',
]

describe('ScreenSkeleton', () => {
  it.each(variants)('anuncia o estado de carregamento na variante %s', (variant) => {
    const html = renderToStaticMarkup(<ScreenSkeleton variant={variant} />)

    expect(html).toContain('role="status"')
    expect(html).toContain('aria-busy="true"')
    expect(html).toContain('Carregando dados…')
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('pv-skeleton')
  })

  it('usar table como variante padrão', () => {
    expect(renderToStaticMarkup(<ScreenSkeleton />)).toBe(
      renderToStaticMarkup(<ScreenSkeleton variant="table" />),
    )
  })

  it('mantém classes do chamador (className)', () => {
    expect(
      renderToStaticMarkup(<ScreenSkeleton variant="list" className="min-h-[160px]" />),
    ).toContain('min-h-[160px]')
  })

  it('produz layouts diferentes para arquétipos diferentes', () => {
    const markup = new Set(
      variants.map((variant) => renderToStaticMarkup(<ScreenSkeleton variant={variant} />)),
    )
    expect(markup.size).toBe(variants.length)
  })
})
