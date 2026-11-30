import { describe, expect, it } from 'vitest'
import {
  clampBbox,
  isWideRegion,
  normToScreen,
  normalizeDrag,
  nudgeBbox,
  resizeBbox,
  rotateNormPoint,
  screenToNorm,
  unrotateNormPoint,
  type PageView,
} from '@/lib/files/anchor-geometry'
import { FILES_ANCHOR_MIN_RATIO } from '@shared/constants'

const view: PageView = { width: 600, height: 800, zoom: 1, rotation: 0 }

describe('anchor-geometry — conversão norm ↔ screen', () => {
  it('converte o centro da página e faz round-trip', () => {
    const center = screenToNorm({ x: 300, y: 400 }, view)
    expect(center).toEqual({ x: 0.5, y: 0.5 })

    const bbox = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }
    const screen = normToScreen(bbox, view)
    expect(screen.x).toBeCloseTo(60, 6)
    expect(screen.y).toBeCloseTo(160, 6)
    expect(screen.width).toBeCloseTo(180, 6)
    expect(screen.height).toBeCloseTo(320, 6)
    const back = screenToNorm({ x: screen.x, y: screen.y }, view)
    expect(back.x).toBeCloseTo(bbox.x, 6)
    expect(back.y).toBeCloseTo(bbox.y, 6)
  })

  it('respeita o zoom na conversão', () => {
    const zoomed: PageView = { ...view, zoom: 2 }
    expect(screenToNorm({ x: 600, y: 800 }, zoomed)).toEqual({ x: 0.5, y: 0.5 })
    expect(normToScreen({ x: 0.5, y: 0.5, width: 0.25, height: 0.25 }, zoomed)).toEqual({
      x: 600,
      y: 800,
      width: 300,
      height: 400,
    })
  })

  it('aplica /Rotate 90/180/270 na ida e na volta', () => {
    const rotated: PageView = { width: 800, height: 600, zoom: 1, rotation: 90 }
    // Canto superior esquerdo exibido = canto inferior esquerdo da página.
    expect(screenToNorm({ x: 0, y: 0 }, rotated)).toEqual({ x: 0, y: 1 })
    const bbox = { x: 0, y: 0, width: 0.5, height: 0.25 }
    const screen = normToScreen(bbox, rotated)
    expect(screen.x).toBeCloseTo(600, 6)
    expect(screen.y).toBeCloseTo(0, 6)
    expect(screen.width).toBeCloseTo(200, 6)
    expect(screen.height).toBeCloseTo(300, 6)
    const point = { x: 0.2, y: 0.4 }
    const displayed = rotateNormPoint(point, 90)
    const pixel = { x: displayed.x * rotated.width, y: displayed.y * rotated.height }
    const back = screenToNorm(pixel, rotated)
    expect(back.x).toBeCloseTo(point.x, 6)
    expect(back.y).toBeCloseTo(point.y, 6)

    expect(rotateNormPoint({ x: 0.2, y: 0.3 }, 180)).toEqual({ x: 0.8, y: 0.7 })
    expect(unrotateNormPoint({ x: 0.2, y: 0.3 }, 270)).toEqual({ x: 0.7, y: 0.2 })
    for (const rotation of [0, 90, 180, 270] as const) {
      const point = { x: 0.17, y: 0.83 }
      const round = unrotateNormPoint(rotateNormPoint(point, rotation), rotation)
      expect(round.x).toBeCloseTo(point.x, 6)
      expect(round.y).toBeCloseTo(point.y, 6)
    }
  })
})

describe('anchor-geometry — clamp e arrasto', () => {
  it('normaliza arrasto negativo em ambos os eixos', () => {
    const bbox = normalizeDrag({ x: 0.8, y: 0.9 }, { x: 0.2, y: 0.1 })
    expect(bbox).toEqual({ x: 0.2, y: 0.1, width: 0.6000000000000001, height: 0.8 })
  })

  it('clampa região que estoura a página sem perder a âncora', () => {
    const bbox = clampBbox({ x: 0.9, y: 0.9, width: 0.5, height: 0.5 })
    expect(bbox.x + bbox.width).toBeCloseTo(1, 6)
    expect(bbox.y + bbox.height).toBeCloseTo(1, 6)
  })

  it('garante o mínimo de 1 caractere', () => {
    expect(clampBbox({ x: 0, y: 0, width: 0, height: 0 })).toEqual({
      x: 0,
      y: 0,
      width: FILES_ANCHOR_MIN_RATIO,
      height: FILES_ANCHOR_MIN_RATIO,
    })
  })

  it('redimensiona pelas alças e mantém proporção quando pedido', () => {
    const base = { x: 0.2, y: 0.2, width: 0.4, height: 0.2 }
    const resized = resizeBbox(base, 'se', { x: 0.1, y: 0.1 })
    expect(resized.width).toBeCloseTo(0.5, 6)
    expect(resized.height).toBeCloseTo(0.3, 6)
    const crossed = resizeBbox(base, 'e', { x: -0.8, y: 0 })
    expect(crossed.width).toBeGreaterThanOrEqual(FILES_ANCHOR_MIN_RATIO)
    const aspect = resizeBbox(base, 'se', { x: 0.2, y: 0.2 }, { keepAspect: true })
    expect(aspect.width / aspect.height).toBeCloseTo(2, 6)
  })

  it('nudge e detecção de região ampla', () => {
    expect(nudgeBbox(baseBox(), 0.01, 0.01).x).toBeCloseTo(0.21, 6)
    expect(isWideRegion(baseBox())).toBe(false)
    expect(isWideRegion({ x: 0, y: 0, width: 1, height: 1 })).toBe(true)
  })
})

function baseBox() {
  return { x: 0.2, y: 0.2, width: 0.2, height: 0.1 }
}
