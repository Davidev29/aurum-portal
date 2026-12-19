// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DfeColetaStatus, statusEmColeta } from '../../src/components/dfe/dfe-coleta-status'
import type { DfeColetaProgresso } from '../../src/lib/dfe-api'

afterEach(cleanup)

function progresso(patch: Partial<DfeColetaProgresso>): DfeColetaProgresso {
  return {
    chaveAcesso: '35261112345678000199550030000012341000012340',
    fase: 'na-fila',
    fonte: 'chave',
    detalhe: null,
    proximaEm: null,
    tentativas: 0,
    atualizadoEm: null,
    ...patch,
  }
}

describe('DfeColetaStatus', () => {
  it('gira o spinner só enquanto há trabalho ativo', () => {
    const { container, rerender } = render(
      <DfeColetaStatus status="COLETANDO" progresso={progresso({ fase: 'consultando' })} />,
    )
    expect(screen.getByText('Consultando SEFAZ')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeTruthy()

    rerender(
      <DfeColetaStatus
        status="COLETANDO"
        progresso={progresso({ fase: 'bloqueado', proximaEm: new Date().toISOString() })}
      />,
    )
    expect(screen.getByText('Aguardando SEFAZ')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  it('job concluído com documento ainda em coleta não vira check verde final', () => {
    const { container } = render(
      <DfeColetaStatus status="COLETANDO" progresso={progresso({ fase: 'concluido' })} />,
    )
    expect(screen.getByText('Finalizando vínculo')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeTruthy()
  })

  it('resumo sem progresso e status terminais têm rótulo próprio', () => {
    const { rerender } = render(<DfeColetaStatus status="RESUMO" />)
    expect(screen.getByText('Aguardando XML')).toBeTruthy()

    rerender(<DfeColetaStatus status="COMPLETO" />)
    expect(screen.getByText('Completo')).toBeTruthy()

    rerender(<DfeColetaStatus status="CANCELADO" />)
    expect(screen.getByText('Cancelado')).toBeTruthy()
  })

  it('classifica os status que ainda podem receber XML', () => {
    expect(statusEmColeta('COLETANDO')).toBe(true)
    expect(statusEmColeta('RESUMO')).toBe(true)
    expect(statusEmColeta('AGUARDANDO_CIENCIA')).toBe(true)
    expect(statusEmColeta('COMPLETO')).toBe(false)
    expect(statusEmColeta('CANCELADO')).toBe(false)
  })
})
