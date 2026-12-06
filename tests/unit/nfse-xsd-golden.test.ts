import { describe, expect, it } from 'vitest'
import { buildDpsXml } from '../../electron/main/nfse/infrastructure/dps-builder'
import {
  createPythonXsdValidator,
  resolveXsdDir,
} from '../../electron/main/nfse/infrastructure/xsd-validator'

const validator = createPythonXsdValidator()

const dpsId = `DPS${'3550308'}${'1'}${'11222333000181'}${'00001'}${String(1).padStart(15, '0')}`
const baseInput = (overrides: Record<string, unknown> = {}) => ({
  dpsId,
  serie: '00001',
  nDps: 1,
  dCompet: '2026-11-01',
  dhEmi: '2026-11-20T10:00:00-03:00',
  tpAmb: '2',
  prestador: {
    cnpj: '11222333000181',
    xNome: 'Prestador Teste',
    cMun: '3550308',
    uf: 'SP',
    im: '12345',
    regime: 'simples_nacional',
  },
  tomador: {
    tipo: 'identificado',
    documento: '04252011000110',
    nome: 'Tomador Teste',
    cMun: '3550308',
    uf: 'SP',
    cep: '01310100',
    logradouro: 'Av Paulista',
    numero: '1000',
    municipio: 'Sao Paulo',
    email: 't@t.com',
  },
  cTribNac: '010101',
  cTribMun: null,
  cLocPrestacao: '3550308',
  nbs: '101011100',
  xDesc: 'Servico de teste',
  vServ: 1000,
  vDescIncond: 0,
  vDescCond: 0,
  deducao: 0,
  vBC: 1000,
  pAliq: 5,
  vISS: 50,
  issRetido: false,
  cst: '000',
  cClassTrib: '000001',
  cIndOp: '100301',
  obra: null,
  observacao: null,
  indDest: 0,
  dest: null,
  interm: null,
  subst: null,
  cMotivoEmisTI: null,
  chNFSeRej: null,
  comExt: null,
  vAjusteBCIBSCBSComExt: null,
  ...overrides,
})

describe('NFS-e — golden XSD (DPS v1.01) por cenário', () => {
  it.skipIf(!validator)('validador real disponível', () => {
    expect(validator).not.toBeNull()
    expect(resolveXsdDir('v1.01')).not.toBeNull()
  })

  const cenarios: Array<{ nome: string; overrides: Record<string, unknown> }> = [
    { nome: 'simples_nacional (padrão)', overrides: {} },
    {
      nome: 'mei',
      overrides: {
        prestador: {
          cnpj: '11222333000181',
          xNome: 'P',
          cMun: '3550308',
          uf: 'SP',
          im: '1',
          regime: 'mei',
        },
      },
    },
    {
      nome: 'lucro_presumido',
      overrides: {
        prestador: {
          cnpj: '11222333000181',
          xNome: 'P',
          cMun: '3550308',
          uf: 'SP',
          im: '1',
          regime: 'lucro_presumido',
        },
        cst: '000',
        cClassTrib: '000001',
      },
    },
    {
      nome: 'imune_isento',
      overrides: {
        prestador: {
          cnpj: '11222333000181',
          xNome: 'P',
          cMun: '3550308',
          uf: 'SP',
          im: '1',
          regime: 'imune_isento',
        },
        cst: '410',
        cClassTrib: '000001',
        pAliq: 2,
      },
    },
    {
      nome: 'obra (construção civil)',
      overrides: {
        cTribNac: '070101',
        obra: {
          cno: '1234567',
          cep: '01310100',
          logradouro: 'Rua X',
          numero: '1',
          cidade: 'Sao Paulo',
          cMun: '3550308',
          uf: 'SP',
        },
      },
    },
    {
      nome: 'tomador exterior',
      overrides: {
        tomador: { tipo: 'exterior', nome: 'Foreign Co', nifExterior: '12345', paisISO2: 'US' },
      },
    },
    { nome: 'tomador não identificado', overrides: { tomador: { tipo: 'nao_identificado' } } },
  ]

  for (const c of cenarios) {
    it.skipIf(!validator)(
      `DPS válido contra XSD: ${c.nome}`,
      async () => {
        const xml = buildDpsXml(baseInput(c.overrides) as any)
        const v = validator!
        const result = await v(xml, { ambiente: 'homologacao', schemaName: 'dps' })
        if (!result.ok) {
          // eslint-disable-next-line no-console
          console.error('XSD FAIL', c.nome, JSON.stringify(result.issues))
        }
        expect(result.ok).toBe(true)
        expect(result.validatedByRealEngine).toBe(true)
      },
      30000,
    )
  }

  it.skipIf(!validator)(
    'XML malformado é rejeitado pelo validador real',
    async () => {
      const v = validator!
      const result = await v('<DPS><lixo/></DPS>', { ambiente: 'homologacao', schemaName: 'dps' })
      expect(result.ok).toBe(false)
      expect(result.validatedByRealEngine).toBe(true)
    },
    30000,
  )
})
