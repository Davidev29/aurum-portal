import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PreviewLoadingAnimation } from '../../src/components/ui/preview-loading-animation'

describe('PreviewLoadingAnimation (carregamento orgânico)', () => {
  it('expõe o rótulo acessível e os painéis de quadrinhos', () => {
    const html = renderToStaticMarkup(
      <PreviewLoadingAnimation label="Gerando pré-visualização da DANFSe…" />,
    )
    expect(html).toContain('role="status"')
    expect(html).toContain('Gerando pré-visualização da DANFSe…')
    // Seis painéis da grade de quadrinhos em cascata.
    expect(html.match(/pv-comic-panel/g)).toHaveLength(6)
    expect(html).toContain('pv-comic-fill')
    expect(html).toContain('pv-comic-sparkle')
  })

  it('usa o rótulo padrão quando nenhum é informado', () => {
    const html = renderToStaticMarkup(<PreviewLoadingAnimation />)
    expect(html).toContain('Gerando pré-visualização…')
  })
})
