// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Client } from '../../shared/types'

const mocks = vi.hoisted(() => ({
  useClientPartners: vi.fn(),
  useClientFolders: vi.fn(),
  useFileAttach: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
}))

vi.mock('../../src/lib/queries', () => ({
  useClientPartners: mocks.useClientPartners,
}))
vi.mock('../../src/lib/files-queries', () => ({
  useClientFolders: mocks.useClientFolders,
  useFileAttach: mocks.useFileAttach,
}))
vi.mock('../../src/lib/api', () => ({
  errorMessage: (error: unknown) => String(error),
}))
vi.mock('../../src/lib/files-api', () => ({
  friendlyFileError: () => '',
}))

import { ClientDocumentsDialog } from '../../src/components/files/client-documents-dialog'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const client = { id: 'cliente-1', name: 'Empresa Alfa LTDA' } as unknown as Client

function renderDialog() {
  return render(
    <ClientDocumentsDialog open onOpenChange={() => undefined} client={client} enabled />,
  )
}

describe('ClientDocumentsDialog: lookup de sócio antes da árvore', () => {
  it('não consulta a árvore enquanto o vínculo não resolve (evita CONFLICT)', () => {
    mocks.useClientPartners.mockReturnValue({ data: undefined, isError: false })
    mocks.useClientFolders.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })
    renderDialog()
    expect(mocks.useClientFolders).toHaveBeenLastCalledWith({ clientId: 'cliente-1' }, false)
  })

  it('consulta a árvore quando o cliente não é sócio', () => {
    mocks.useClientPartners.mockReturnValue({ data: [], isError: false })
    mocks.useClientFolders.mockReturnValue({
      data: { clientId: 'cliente-1', clientFolder: 'Empresa Alfa LTDA', folders: [] },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })
    renderDialog()
    expect(mocks.useClientFolders).toHaveBeenLastCalledWith({ clientId: 'cliente-1' }, true)
  })

  it('explica o vínculo em vez de consultar a árvore do sócio', () => {
    mocks.useClientPartners.mockReturnValue({
      data: [{ partnerId: 'cliente-1', companyName: 'Empresa Beta LTDA' }],
      isError: false,
    })
    mocks.useClientFolders.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    })
    renderDialog()
    expect(mocks.useClientFolders).toHaveBeenLastCalledWith({ clientId: 'cliente-1' }, false)
    expect(screen.getByText(/é sócio de Empresa Beta LTDA/)).toBeTruthy()
  })

  it('volta a consultar a árvore quando o lookup de sócio falha', () => {
    mocks.useClientPartners.mockReturnValue({ data: undefined, isError: true })
    mocks.useClientFolders.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    })
    renderDialog()
    expect(mocks.useClientFolders).toHaveBeenLastCalledWith({ clientId: 'cliente-1' }, true)
  })
})
