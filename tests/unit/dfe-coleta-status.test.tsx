// @vitest-environment jsdom
import * as React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DfeColetaCandidatoLegenda,
  DfeColetaStatus,
  statusEmColeta,
} from '../../src/components/dfe/dfe-coleta-status'
import type { DfeColetaCandidato, DfeColetaProgresso } from '../../src/lib/dfe-api'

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

  it('não gira na fila; gira quando a nota começa a ser processada', () => {
    const { container, rerender } = render(
      <DfeColetaStatus status="COLETANDO" progresso={progresso({ fase: 'na-fila' })} />,
    )
    expect(screen.getByText('Na fila')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeNull()

    rerender(<DfeColetaStatus status="COLETANDO" progresso={progresso({ fase: 'baixando' })} />)
    expect(screen.getByText('Baixando XML')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeTruthy()
    expect(container.querySelector('[data-coleta-pct]')?.getAttribute('data-coleta-pct')).toBe('70')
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

describe('DfeColetaCandidatoLegenda', () => {
  function candidato(patch: Partial<DfeColetaCandidato>): DfeColetaCandidato {
    return {
      chaveAcesso: '35261112345678000199550030000012341000012340',
      empresa: 'TABULEIRO LTDA',
      modelo: '65',
      numero: '1234',
      serie: '3',
      fase: 'baixando',
      detalhe: null,
      tentativas: 1,
      proximaEm: null,
      atualizadoEm: null,
      posicao: 1,
      naFila: 298,
      executando: true,
      ...patch,
    }
  }

  it('mostra a nota candidata do momento com posição real na fila', () => {
    const { container } = render(<DfeColetaCandidatoLegenda candidato={candidato({})} />)
    expect(screen.getByText('Agora:')).toBeTruthy()
    expect(screen.getByText('NFC-e 1234')).toBeTruthy()
    expect(screen.getByText('TABULEIRO LTDA')).toBeTruthy()
    expect(screen.getByText('· Baixando XML')).toBeTruthy()
    expect(screen.getByText('· 1/298 na fila')).toBeTruthy()
    expect(screen.getByText('· tentativa 1')).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeTruthy()
  })

  it('sem execução vira "Próxima" e não gira o spinner', () => {
    const { container } = render(
      <DfeColetaCandidatoLegenda
        candidato={candidato({
          executando: false,
          fase: 'aguardando',
          proximaEm: new Date().toISOString(),
        })}
      />,
    )
    expect(screen.getByText('Próxima:')).toBeTruthy()
    expect(screen.getByText('· Aguardando XML')).toBeTruthy()
    expect(screen.getByText(/retoma/)).toBeTruthy()
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  it('sem candidato não renderiza nada', () => {
    const { container } = render(<DfeColetaCandidatoLegenda candidato={null} />)
    expect(container.textContent).toBe('')
  })
})
