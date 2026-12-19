// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  ),
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

vi.mock('@/lib/obligations-queries', () => ({
  useNotifications: () => ({ data: { notifications: [], unreadCount: 0 }, isLoading: false }),
  useObligationsInvalidate: () => ({ notifications: vi.fn() }),
}))

vi.mock('@/lib/api', () => ({
  aurumBitPortal: () => ({}),
  errorMessage: (error: unknown) => String(error),
}))

import { NotificationCenter } from '@/components/notification-center'

afterEach(cleanup)

describe('NotificationCenter — material de vidro', () => {
  it('nunca monta uma camada de vidro full-screen (regressão do app embaçado)', () => {
    render(<NotificationCenter />)
    expect(document.querySelector('.expo-glass-effect')).toBeNull()
  })

  it('o painel aberto carrega o vidro na própria superfície', () => {
    render(<NotificationCenter />)
    fireEvent.click(screen.getByRole('button', { name: 'Central de avisos' }))

    const panel = document.querySelector('#pv-notification-panel')
    expect(panel).not.toBeNull()
    expect(panel?.className).toContain('pv-glass-surface')
    expect(document.querySelector('.expo-glass-effect')).toBeNull()
  })
})
