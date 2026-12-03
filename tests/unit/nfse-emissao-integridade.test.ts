import { describe, expect, it } from 'vitest'
import {
  normalizePortalError,
  profileToDraftUpdates,
  type NfseProfilePayload,
} from '@shared/nfse-emissao'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as sequencesRepo from '../../electron/main/db/repositories/nfse-sequences'
import { renderDanfsePdf } from '../../electron/main/nfse/infrastructure/danfse-renderer'

const PROFILE: NfseProfilePayload = {
  cTribNac: '171901',
  cTribMun: '001',
  nbs: '113022100',
  cIndOp: '030101',
  cst: '200',
  cClassTrib: '200052',
  aliquotaIss: '5,00',
  descricaoPadrao: 'Contabilidade',
  retencoes: {
    pisAliq: '0,65',
    cofinsAliq: '3,00',
    issRetidoPadrao: true,
  },
  construcaoCivil: {
    cno: '123',
    endereco: { cep: '60763433', cidade: 'Fortaleza', cMun: '2304400', uf: 'CE' },
  },
}

describe('NFS-e — integridade ponta a ponta', () => {
  it('aplica todos os campos do perfil aos campos corretos', () => {
    const out = profileToDraftUpdates(PROFILE)
    expect(out.fields.cTribNac).toBe('171901')
    expect(out.fields.nbs).toBe('113022100')
    expect(out.fields.cst).toBe('200')
    expect(out.fields.cClassTrib).toBe('200052')
    expect(out.fields.aliquotaIss).toBe('5,00')
    expect(out.fields.pisAliq).toBe('0,65')
    expect(out.issRetido).toBe(true)
    expect(out.obra?.cno).toBe('123')
    expect(out.obra?.cMun).toBe('2304400')
  })

  it('preserva campos digitados manualmente ao aplicar perfil', () => {
    const out = profileToDraftUpdates(PROFILE, {
      touched: new Set(['cTribNac', 'aliquotaIss', 'descricao']),
    })
    expect(out.fields.cTribNac).toBeUndefined()
    expect(out.fields.aliquotaIss).toBeUndefined()
    expect(out.fields.descricao).toBeUndefined()
    expect(out.fields.nbs).toBe('113022100')
  })

  it('normaliza erro do portal com codigo, mensagem e campo', () => {
    const erro = normalizePortalError({
      codigo: 'E0010',
      mensagem: 'Serie fora da faixa',
      campo: 'serie',
    })
    expect(erro.codigo).toBe('E0010')
    expect(erro.campo).toBe('serie')
  })

  it('alinha a numeracao local com NSU/numero do portal sem retroceder', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prestador', document: '11222333000181' })
      const base = {
        clientId: cli.id,
        serie: '00001',
        ambiente: 'homologacao',
        leiaute: '1.01',
      }
      sequencesRepo.sincronizarComPortal(db, { ...base, nsu: 'NSU-9', ultimoNumeroPortal: 9 })
      const next = sequencesRepo.allocateNext(db, base)
      expect(next.number).toBe(10)
      // portal atrasado não retrocede
      sequencesRepo.sincronizarComPortal(db, { ...base, nsu: 'NSU-1', ultimoNumeroPortal: 1 })
      const next2 = sequencesRepo.allocateNext(db, base)
      expect(next2.number).toBe(11)
    } finally {
      close()
    }
  })

  it('gera DANFSe local com PDF valido', async () => {
    const buf = await renderDanfsePdf({
      note: { dpsId: 'DPS000010000000001', competencia: '2026-11', situacao: 'homologada' },
      xml: '<vServ>100.00</vServ><xDesc>Teste</xDesc>',
    })
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(buf.length).toBeGreaterThan(500)
  })
})
