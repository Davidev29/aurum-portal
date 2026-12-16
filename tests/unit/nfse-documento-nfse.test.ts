import { describe, expect, it } from 'vitest'
import {
  classificarDocumentoNfseXml,
  isDocumentoFiscalNfse,
} from '../../electron/main/nfse/domain/documento-nfse'

/** Chave NFS-e nacional: 50 posições alfanuméricas. */
const CHAVE = '23044002204839345000194000000000152612700001234567'

function nfseXml(chave = CHAVE): string {
  return `<?xml version="1.0" encoding="utf-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe Id="NFS${chave}"><DPS><infDPS><prest><CNPJ>11222333000181</CNPJ></prest><toma><CNPJ>99888777000166</CNPJ></toma><dCompet>2026-11-01</dCompet></infDPS></DPS><nNFSe>15</nNFSe></infNFSe></NFSe>`
}

/**
 * Evento NFS-e no leiaute oficial: o tipo está no Id do infEvento
 * (EVT + chave + tpEvento + sequência) e no elemento específico e<tpEvento>.
 * NÃO existe tag <tpEvento> no XML.
 */
function eventoXml(
  tpEvento: string,
  opts: {
    sequencia?: string
    chave?: string
    chaveNoPedido?: string | null
    descricao?: string
  } = {},
): string {
  const sequencia = opts.sequencia ?? '001'
  const chave = opts.chave ?? CHAVE
  const chavePedido = opts.chaveNoPedido === undefined ? chave : opts.chaveNoPedido
  return `<evento versao="1.02" xmlns="http://www.sped.fazenda.gov.br/nfse"><infEvento Id="EVT${chave}${tpEvento}${sequencia}"><verAplic>NFSE-1.0</verAplic><nSeqEvento>${sequencia}</nSeqEvento><dhProc>2026-12-10T11:00:00-03:00</dhProc><pedRegEvento versao="1.02"><infPedReg Id="PRE${chave}${tpEvento}"><dhEvento>2026-12-10T10:00:00-03:00</dhEvento><CNPJAutor>11222333000181</CNPJAutor>${
    chavePedido ? `<chNFSe>${chavePedido}</chNFSe>` : ''
  }<e${tpEvento}><xDesc>${opts.descricao ?? 'Evento NFS-e'}</xDesc></e${tpEvento}></infPedReg></pedRegEvento></infEvento></evento>`
}

describe('classificador de documento NFS-e', () => {
  it('aceita somente NFSe/CompNfse com infNFSe como documento fiscal', () => {
    expect(classificarDocumentoNfseXml(nfseXml())).toMatchObject({ tipo: 'nfse', raiz: 'nfse' })
    expect(isDocumentoFiscalNfse(nfseXml())).toBe(true)
    expect(
      classificarDocumentoNfseXml('<CompNfse><infNfse><nNFSe>1</nNFSe></infNfse></CompNfse>').tipo,
    ).toBe('nfse')
    // NFSe sem o bloco oficial não é documento fiscal.
    expect(classificarDocumentoNfseXml('<NFSe><foo /></NFSe>').tipo).toBe('desconhecido')
  })

  it('reconhece evento e extrai chave/tipo/sequência do Id oficial EVT', () => {
    const doc = classificarDocumentoNfseXml(eventoXml('101101'))
    expect(doc.tipo).toBe('evento')
    expect(doc.evento).toMatchObject({
      chaveNfse: CHAVE,
      tpEvento: '101101',
      sequencia: '001',
      situacao: 'cancelada',
    })
  })

  it('efeito é allowlist por código: 101103 e 105105 NÃO cancelam (texto engana)', () => {
    const analise = classificarDocumentoNfseXml(
      eventoXml('101103', { descricao: 'Solicitação de Análise Fiscal para Cancelamento' }),
    )
    expect(analise.evento?.tpEvento).toBe('101103')
    expect(analise.evento?.situacao).toBeNull()

    const indeferido = classificarDocumentoNfseXml(
      eventoXml('105105', { descricao: 'Cancelamento Indeferido por Análise Fiscal' }),
    )
    expect(indeferido.evento?.situacao).toBeNull()

    expect(classificarDocumentoNfseXml(eventoXml('105104')).evento?.situacao).toBe('cancelada')
    expect(classificarDocumentoNfseXml(eventoXml('305101')).evento?.situacao).toBe('cancelada')
    expect(classificarDocumentoNfseXml(eventoXml('105102')).evento?.situacao).toBe('substituida')
    expect(classificarDocumentoNfseXml(eventoXml('203202')).evento?.situacao).toBeNull()
  })

  it('chNFSe divergente do Id é fail-closed: chaveNfse nula', () => {
    const outra = '33045572204839345000194000000000152612700009999999'
    const doc = classificarDocumentoNfseXml(eventoXml('101101', { chaveNoPedido: outra }))
    expect(doc.tipo).toBe('evento')
    expect(doc.evento?.chaveNfse).toBeNull()
  })

  it('pedido de registro (PRE) não é evento registrado: nunca altera situação', () => {
    const doc = classificarDocumentoNfseXml(
      `<pedRegEvento versao="1.02" xmlns="http://www.sped.fazenda.gov.br/nfse"><infPedReg Id="PRE${CHAVE}101101"><chNFSe>${CHAVE}</chNFSe><e101101><xDesc>Cancelamento</xDesc></e101101></infPedReg></pedRegEvento>`,
    )
    expect(doc.tipo).toBe('evento')
    expect(doc.evento?.situacao).toBeNull()
  })

  it('DPS e XML desconhecido nunca são nota', () => {
    expect(
      classificarDocumentoNfseXml(
        `<DPS xmlns="http://www.sped.fazenda.gov.br/nfse"><infDPS><dCompet>2026-11-01</dCompet></infDPS></DPS>`,
      ).tipo,
    ).toBe('dps')
    expect(classificarDocumentoNfseXml('<resNFe><chNFe>1</chNFe></resNFe>').tipo).toBe(
      'desconhecido',
    )
    expect(classificarDocumentoNfseXml('').tipo).toBe('desconhecido')
    expect(classificarDocumentoNfseXml('não é xml').tipo).toBe('desconhecido')
  })
})
