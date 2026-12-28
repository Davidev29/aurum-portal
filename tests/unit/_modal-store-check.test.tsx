// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useBuscaNotasStore } from '../../src/lib/busca-notas-store'
import { DfeSigaChavesModal } from '../../src/components/dfe/dfe-siga-chaves-modal'

describe('DfeSigaChavesModal abre via store', () => {
  afterEach(() => {
    cleanup()
    useBuscaNotasStore.getState().limpar()
  })

  it('abre quando store.sigaModalAberto vira true', () => {
    render(<DfeSigaChavesModal />)
    expect(screen.queryByText('Notas novas a serem baixadas (SIGA)')).toBeNull()
    act(() => {
      useBuscaNotasStore.getState().abrirSigaModal()
    })
    expect(screen.getByText('Notas novas a serem baixadas (SIGA)')).toBeTruthy()
    // fechar via store
    useBuscaNotasStore.getState().fecharSigaModal()
  })

  it('toast action invoca abrirSigaModal', () => {
    // simula onClick do toast
    useBuscaNotasStore.getState().abrirSigaModal()
    expect(useBuscaNotasStore.getState().sigaModalAberto).toBe(true)
  })
})
