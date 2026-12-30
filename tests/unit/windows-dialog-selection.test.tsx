// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const importFromWindows = vi.fn()
const listWindows = vi.fn()

vi.mock('@/lib/api', () => ({
  aurumBitPortal: () => ({
    certificates: {
      listWindows,
      importFromWindows,
    },
  }),
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}))

vi.mock('@/lib/queries', () => ({
  useClients: () => ({ data: [] }),
  useInvalidate: () => ({
    certificates: () => Promise.resolve(),
    certificateStats: () => Promise.resolve(),
    clients: () => Promise.resolve(),
    audit: () => Promise.resolve(),
  }),
}))

import { WindowsCertificateDialog } from '../../src/components/certificates/windows-certificate-dialog'

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('WindowsCertificateDialog seleção', () => {
  it('importa apenas os selecionados', async () => {
    listWindows.mockResolvedValue([
      {
        thumbprintSha1: 'A'.repeat(40),
        thumbprintSha256: 'B'.repeat(64),
        subject: 'CN=X',
        issuer: 'AC',
        holderName: 'Um',
        document: '111',
        notBefore: '2025-01-01T00:00:00.000Z',
        notAfter: '2027-01-01T00:00:00.000Z',
        serialNumber: '1',
        hasPrivateKey: true,
        alreadyImported: false,
        certificateId: null,
      },
      {
        thumbprintSha1: 'C'.repeat(40),
        thumbprintSha256: 'D'.repeat(64),
        subject: 'CN=Y',
        issuer: 'AC',
        holderName: 'Dois',
        document: '222',
        notBefore: '2025-01-01T00:00:00.000Z',
        notAfter: '2027-01-01T00:00:00.000Z',
        serialNumber: '2',
        hasPrivateKey: true,
        alreadyImported: false,
        certificateId: null,
      },
    ])
    importFromWindows.mockResolvedValue({
      total: 1,
      imported: 1,
      duplicates: 0,
      errors: 0,
      certificates: [],
      items: [],
    })

    render(<WindowsCertificateDialog open onOpenChange={() => {}} />)

    await waitFor(() => expect(screen.getByText('Um')).toBeTruthy())

    // Select only the first cert.
    const primeiroLabel = screen.getByText('Um').closest('label')!
    const primeiroCheckbox = primeiroLabel.querySelector('button[role="checkbox"]') as HTMLElement
    fireEvent.click(primeiroCheckbox)

    // Avoid consent requirement.
    const select = screen.getByRole('combobox') as HTMLSelectElement
    fireEvent.change(select, { target: { value: '__none__' } })

    fireEvent.click(screen.getByRole('button', { name: /Importar 1 selecionado/ }))

    await waitFor(() => expect(importFromWindows).toHaveBeenCalled())
    const call = importFromWindows.mock.calls[0][0]
    expect(call.thumbprints).toEqual(['A'.repeat(40)])
    expect(call.importAll).toBe(false)
  })

  it('importar todos ignora seleção e importa tudo', async () => {
    listWindows.mockResolvedValue([
      {
        thumbprintSha1: 'A'.repeat(40),
        thumbprintSha256: 'B'.repeat(64),
        subject: 'CN=X',
        issuer: 'AC',
        holderName: 'Um',
        document: '111',
        notBefore: '2025-01-01T00:00:00.000Z',
        notAfter: '2027-01-01T00:00:00.000Z',
        serialNumber: '1',
        hasPrivateKey: true,
        alreadyImported: false,
        certificateId: null,
      },
    ])
    importFromWindows.mockResolvedValue({
      total: 1,
      imported: 1,
      duplicates: 0,
      errors: 0,
      certificates: [],
      items: [],
    })

    render(<WindowsCertificateDialog open onOpenChange={() => {}} />)

    await waitFor(() => expect(screen.getByText('Um')).toBeTruthy())

    const select = screen.getByRole('combobox') as HTMLSelectElement
    fireEvent.change(select, { target: { value: '__none__' } })

    fireEvent.click(screen.getByRole('button', { name: /Importar todos/ }))

    await waitFor(() => expect(importFromWindows).toHaveBeenCalled())
    const call = importFromWindows.mock.calls[0][0]
    expect(call.thumbprints).toEqual([])
    expect(call.importAll).toBe(true)
  })
})
