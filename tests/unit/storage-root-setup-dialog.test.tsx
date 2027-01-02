// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const pickRoot = vi.fn()
const setRoot = vi.fn()

vi.mock('@/lib/files-api', () => ({
  filesApi: () => ({ pickRoot, setRoot }),
}))
vi.mock('@/lib/api', () => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
}))
vi.mock('@/lib/queries', () => ({
  useInvalidate: () => ({ settings: vi.fn(async () => undefined) }),
}))
vi.mock('@/lib/files-queries', () => ({
  useInvalidateFiles: () => ({
    all: vi.fn(async () => undefined),
    foldersTree: vi.fn(async () => undefined),
  }),
}))
vi.mock('@/components/files/root-preview-dialog', () => ({
  RootPreviewDialog: ({
    open,
    preview,
    onConfirm,
  }: {
    open: boolean
    preview: { path: string } | null
    onConfirm: () => void
  }) =>
    open ? (
      <div data-testid="root-preview">
        <span>{preview?.path}</span>
        <button type="button" onClick={onConfirm}>
          Confirmar prévia (mock)
        </button>
      </div>
    ) : null,
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))

import { StorageRootSetupDialog } from '../../src/components/files/storage-root-setup-dialog'

const preview = {
  path: 'D:\\Fiscal',
  canonicalPath: 'D:\\Fiscal',
  valid: true,
  reason: null,
  clients: [],
  collisions: [],
  untracked: [],
  totalFiles: 0,
}

beforeEach(() => {
  pickRoot.mockReset()
  setRoot.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('StorageRootSetupDialog', () => {
  it('explica de forma simples e oferece adiar ou configurar na hora', () => {
    const onOpenChange = vi.fn()
    render(<StorageRootSetupDialog open onOpenChange={onOpenChange} />)

    expect(screen.getByText('Onde guardamos suas notas fiscais?')).toBeTruthy()
    expect(screen.getByText(/PDFs e XMLs das notas coletadas/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Agora não' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('configuração rápida: escolhe a pasta, mostra a prévia e grava ao confirmar', async () => {
    pickRoot.mockResolvedValue(preview)
    setRoot.mockResolvedValue({ path: preview.path })
    const onOpenChange = vi.fn()
    render(<StorageRootSetupDialog open onOpenChange={onOpenChange} />)

    fireEvent.click(screen.getByRole('button', { name: /Configurar agora/ }))

    await waitFor(() => expect(screen.getByTestId('root-preview')).toBeTruthy())
    expect(pickRoot).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar prévia (mock)' }))
    await waitFor(() => expect(setRoot).toHaveBeenCalledWith({ path: preview.path, adopt: true }))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('cancelar o seletor de pasta não grava nada e mantém o modal aberto', async () => {
    pickRoot.mockResolvedValue(null)
    const onOpenChange = vi.fn()
    render(<StorageRootSetupDialog open onOpenChange={onOpenChange} />)

    fireEvent.click(screen.getByRole('button', { name: /Configurar agora/ }))

    await waitFor(() => expect(pickRoot).toHaveBeenCalledTimes(1))
    expect(setRoot).not.toHaveBeenCalled()
    expect(screen.queryByTestId('root-preview')).toBeNull()
    expect(screen.getByText('Onde guardamos suas notas fiscais?')).toBeTruthy()
  })
})
