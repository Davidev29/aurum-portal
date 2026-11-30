'use client'

import * as React from 'react'
import {
  anchorKey,
  clampBbox,
  normToScreen,
  normalizeDrag,
  resizeBbox,
  screenToNorm,
  type PageView,
  type Point,
  type ResizeHandle,
} from '@/lib/files/anchor-geometry'
import type { AnchorBbox, AnchorSuggestion, DocumentAnchor } from '@shared/types'

export type AnchorGestureMode = 'create' | 'move' | 'resize'

export interface AnchorGesture {
  mode: AnchorGestureMode
  anchorId?: string
  handle?: ResizeHandle
}

interface Options {
  /** Elemento com scroll (palco do editor). */
  surfaceRef: React.RefObject<HTMLElement | null>
  /** Canvas/img que define a origem das coordenadas. */
  canvasRef: React.RefObject<HTMLElement | null>
  /** Overlay do retângulo vivo (atualizado por rAF, sem re-render). */
  liveRef: React.RefObject<HTMLElement | null>
  getView: () => PageView | null
  anchorsRef: React.MutableRefObject<DocumentAnchor[]>
  enabled: boolean
  snapEnabled: boolean
  suggestions: AnchorSuggestion[]
  onCommit: (gesture: AnchorGesture, bbox: AnchorBbox) => void
  onSelect?: (id: string | null) => void
}

interface ActiveGesture extends AnchorGesture {
  pointerId: number
  start: Point
  original: AnchorBbox | null
  current: AnchorBbox | null
  keepAspect?: boolean
  fromCenter?: boolean
}

/**
 * Gesto contínuo criar/mover/redimensionar (plano §7.1).
 * A geometria em movimento vive em refs + requestAnimationFrame; o React só é
 * avisado no pointerup, através de `onCommit`.
 */
export function useAnchorPointer(options: Options) {
  const optionsRef = React.useRef(options)
  React.useEffect(() => {
    optionsRef.current = options
  }, [options])

  const gestureRef = React.useRef<ActiveGesture | null>(null)
  const panRef = React.useRef<{
    pointerId: number
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const rafRef = React.useRef(0)
  const spaceRef = React.useRef(false)

  const paint = React.useCallback(() => {
    rafRef.current = 0
    const live = optionsRef.current.liveRef.current
    const bbox = gestureRef.current?.current
    if (!live) return
    if (!bbox) {
      live.style.display = 'none'
      return
    }
    const view = optionsRef.current.getView()
    if (!view) return
    const rect = normToScreen(bbox, view)
    live.style.display = 'block'
    live.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`
    live.style.width = `${rect.width}px`
    live.style.height = `${rect.height}px`
    live.style.willChange = 'transform, width, height'
  }, [])

  const schedulePaint = React.useCallback(() => {
    if (rafRef.current) return
    rafRef.current = window.requestAnimationFrame(paint)
  }, [paint])

  const canvasPoint = React.useCallback((event: React.PointerEvent): Point | null => {
    const canvas = optionsRef.current.canvasRef.current
    if (!canvas) return null
    const rect = canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }, [])

  const snap = React.useCallback((bbox: AnchorBbox, page: number): AnchorBbox => {
    const { suggestions, snapEnabled } = optionsRef.current
    if (!snapEnabled) return bbox
    const center = { x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 }
    const matching = suggestions
      .filter((suggestion) => suggestion.page === page)
      .find(
        (suggestion) =>
          center.x >= suggestion.bbox.x - 0.01 &&
          center.x <= suggestion.bbox.x + suggestion.bbox.width + 0.01 &&
          center.y >= suggestion.bbox.y - 0.01 &&
          center.y <= suggestion.bbox.y + suggestion.bbox.height + 0.01,
      )
    return matching ? clampBbox(matching.bbox) : bbox
  }, [])

  const finish = React.useCallback(
    (event: React.PointerEvent) => {
      const gesture = gestureRef.current
      if (!gesture || gesture.pointerId !== event.pointerId) return
      gestureRef.current = null
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      const live = optionsRef.current.liveRef.current
      if (live) live.style.display = 'none'
      const bbox = gesture.current
      if (!bbox) return
      const page =
        optionsRef.current.anchorsRef.current.find((a) => anchorKey(a) === gesture.anchorId)
          ?.page ?? 1
      optionsRef.current.onCommit(gesture, snap(bbox, page))
    },
    [snap],
  )

  const onSurfacePointerDown = React.useCallback(
    (event: React.PointerEvent) => {
      const { enabled, surfaceRef, onSelect } = optionsRef.current
      if (!enabled || event.button === 2) return
      if (event.button === 1 || spaceRef.current) {
        const surface = surfaceRef.current
        if (!surface) return
        panRef.current = {
          pointerId: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          left: surface.scrollLeft,
          top: surface.scrollTop,
        }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // pointer capture pode falhar em ambiente sintético (testes)
        }
        event.preventDefault()
        return
      }
      const view = optionsRef.current.getView()
      const point = canvasPoint(event)
      if (!view || !point) return
      const start = screenToNorm(point, view)
      gestureRef.current = {
        mode: 'create',
        pointerId: event.pointerId,
        start,
        original: null,
        current: normalizeDrag(start, start),
      }
      onSelect?.(null)
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // ver acima
      }
      schedulePaint()
      event.preventDefault()
    },
    [canvasPoint, schedulePaint],
  )

  const onAnchorPointerDown = React.useCallback(
    (
      event: React.PointerEvent,
      anchor: DocumentAnchor,
      mode: AnchorGestureMode,
      handle?: ResizeHandle,
    ) => {
      const { enabled, surfaceRef, onSelect } = optionsRef.current
      if (!enabled || event.button === 2 || event.button === 1 || spaceRef.current) return
      const view = optionsRef.current.getView()
      const point = canvasPoint(event)
      if (!view || !point) return
      event.stopPropagation()
      gestureRef.current = {
        mode,
        anchorId: anchorKey(anchor),
        handle,
        pointerId: event.pointerId,
        start: screenToNorm(point, view),
        original: anchor.bbox,
        current: anchor.bbox,
        keepAspect: event.shiftKey,
        fromCenter: event.altKey,
      }
      onSelect?.(anchorKey(anchor))
      try {
        surfaceRef.current?.setPointerCapture(event.pointerId)
      } catch {
        // ver acima
      }
      schedulePaint()
      event.preventDefault()
    },
    [canvasPoint, schedulePaint],
  )

  const onPointerMove = React.useCallback(
    (event: React.PointerEvent) => {
      const pan = panRef.current
      if (pan && pan.pointerId === event.pointerId) {
        const surface = optionsRef.current.surfaceRef.current
        if (surface) {
          surface.scrollLeft = pan.left - (event.clientX - pan.x)
          surface.scrollTop = pan.top - (event.clientY - pan.y)
        }
        return
      }
      const gesture = gestureRef.current
      if (!gesture || gesture.pointerId !== event.pointerId) return
      const view = optionsRef.current.getView()
      const point = canvasPoint(event)
      if (!view || !point) return
      const current = screenToNorm(point, view)
      if (gesture.mode === 'create') {
        gesture.current = normalizeDrag(gesture.start, current)
      } else if (gesture.mode === 'move' && gesture.original) {
        gesture.current = clampBbox({
          ...gesture.original,
          x: gesture.original.x + (current.x - gesture.start.x),
          y: gesture.original.y + (current.y - gesture.start.y),
        })
      } else if (gesture.mode === 'resize' && gesture.original && gesture.handle) {
        gesture.current = resizeBbox(
          gesture.original,
          gesture.handle,
          {
            x: current.x - gesture.start.x,
            y: current.y - gesture.start.y,
          },
          { keepAspect: gesture.keepAspect, fromCenter: gesture.fromCenter },
        )
      }
      schedulePaint()
    },
    [canvasPoint, schedulePaint],
  )

  const onPointerUp = React.useCallback(
    (event: React.PointerEvent) => {
      finish(event)
      if (panRef.current?.pointerId === event.pointerId) panRef.current = null
    },
    [finish],
  )

  const onPointerCancel = React.useCallback((_event: React.PointerEvent) => {
    gestureRef.current = null
    panRef.current = null
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = 0
    }
    const live = optionsRef.current.liveRef.current
    if (live) live.style.display = 'none'
  }, [])

  React.useEffect(() => {
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  return {
    onSurfacePointerDown,
    onAnchorPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    isSpacePressed: spaceRef,
    gestureRef,
  }
}
