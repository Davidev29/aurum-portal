import { describe, expect, it } from 'vitest'
import {
  contarColetas,
  direcaoDaColeta,
  filtrarColetas,
  formatValorNfseCentavos,
  nfseEventoLabel,
  nfseEventoStatusDisplay,
  type ColetaRow,
} from '../../src/lib/coletas-types'

function coleta(
  id: string,
  direcao?: ColetaRow['direcao'],
  tipoDocumento?: ColetaRow['tipoDocumento'],
): ColetaRow {
  return {
    id,
    chaveAcesso: `chave-${id}`,
    numero: id,
    competencia: '2026-12',
    emitenteNome: 'Emitente',
    emitenteDocumento: '11222333000181',
    valorCentavos: 1000,
    situacao: 'coletada',
    origem: 'api',
    xmlRelativePath: `xml/${id}.xml`,
    pdfRelativePath: `pdf/${id}.pdf`,
    direcao,
    tipoDocumento,
    pdfOrigem: 'auxiliar',
    createdAt: '2026-12-09T00:00:00.000Z',
  }
}

describe('helpers puros da coleta NFS-e', () => {
  const rows = [
    coleta('1', 'entrada'),
    coleta('2', 'saida'),
    coleta('3', 'indefinida'),
    coleta('4'),
  ]

  it('trata direção ausente como indefinida (nunca como entrada)', () => {
    expect(direcaoDaColeta({ direcao: undefined })).toBe('indefinida')
    expect(direcaoDaColeta({ direcao: 'entrada' })).toBe('entrada')
  })

  it('conta todas, entradas, saídas e indefinidas', () => {
    expect(contarColetas(rows)).toEqual({ todas: 4, entrada: 1, saida: 1, indefinida: 2 })
    expect(contarColetas([])).toEqual({ todas: 0, entrada: 0, saida: 0, indefinida: 0 })
  })

  it('filtra por direção e devolve tudo no filtro "todas"', () => {
    expect(filtrarColetas(rows, 'todas')).toHaveLength(4)
    expect(filtrarColetas(rows, 'entrada').map((r) => r.id)).toEqual(['1'])
    expect(filtrarColetas(rows, 'saida').map((r) => r.id)).toEqual(['2'])
    expect(filtrarColetas(rows, 'indefinida').map((r) => r.id)).toEqual(['3', '4'])
  })

  it('evento/outro nunca contam nem filtram como nota; indeterminado continua visível', () => {
    const comNaoNotas = [
      ...rows,
      coleta('5', 'indefinida', 'evento'),
      coleta('6', 'entrada', 'outro'),
      coleta('7', 'indefinida', 'indeterminado'),
    ]
    expect(contarColetas(comNaoNotas)).toEqual({
      todas: 5,
      entrada: 1,
      saida: 1,
      indefinida: 3,
    })
    expect(filtrarColetas(comNaoNotas, 'todas').map((r) => r.id)).not.toContain('5')
    expect(filtrarColetas(comNaoNotas, 'todas').map((r) => r.id)).not.toContain('6')
    expect(filtrarColetas(comNaoNotas, 'indefinida').map((r) => r.id)).toEqual(['3', '4', '7'])
  })

  it('rótulos de eventos NFS-e por código (nunca pelo texto livre)', () => {
    expect(nfseEventoLabel('101101')).toBe('Cancelamento')
    expect(nfseEventoLabel('105102')).toBe('Cancelamento por Substituição')
    expect(nfseEventoLabel('105105')).toBe('Cancelamento Indeferido')
    expect(nfseEventoLabel('203202')).toBe('Confirmação do Tomador')
    expect(nfseEventoLabel('999999', 'Evento municipal')).toBe('Evento municipal')
    expect(nfseEventoLabel('999999')).toBe('Evento 999999')
    expect(nfseEventoStatusDisplay('aplicado')).toMatchObject({ label: 'Aplicado à nota' })
    expect(nfseEventoStatusDisplay('pendente')).toMatchObject({ label: 'Aguardando nota' })
    expect(nfseEventoStatusDisplay('ignorado')).toMatchObject({ label: 'Informativo' })
  })

  it('valor em centavos formata moeda e ausência vira traço (nunca R$ 0,00)', () => {
    expect(formatValorNfseCentavos(154554)).toContain('1.545,54')
    expect(formatValorNfseCentavos(0)).toContain('0,00')
    expect(formatValorNfseCentavos(null)).toBe('—')
    expect(formatValorNfseCentavos(undefined)).toBe('—')
  })
})
