import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as authzRepo from '../../electron/main/db/repositories/nfse-authorizations'
import * as jobsRepo from '../../electron/main/db/repositories/nfse-jobs'
import * as notesRepo from '../../electron/main/db/repositories/nfse-notes'
import { validateCpfCnpj, validateDpsId } from '../../electron/main/nfse/domain/validation-policy'
import { validateSerie, validateNDps } from '../../electron/main/nfse/domain/numbering-policy'
import { validateCompetencia } from '../../electron/main/nfse/domain/competencia-policy'
import {
  validateFiscalEnquadramento,
  validateValores,
  validateObra,
} from '../../electron/main/nfse/domain/fiscal-values-policy'
import { resolveMandate } from '../../electron/main/nfse/domain/mandate-policy'
import { emitirSchema } from '../../electron/main/nfse/domain/emitir-schema'
import {
  buildDpsXml,
  validateDpsXmlStructure,
  NFSE_VERSIONS,
} from '../../electron/main/nfse/infrastructure/dps-builder'
import { SefinNacionalAdapter } from '../../electron/main/nfse/infrastructure/sefin-adapter'
import { signDpsXml } from '../../electron/main/nfse/infrastructure/vault-signer'
import { isCclassTribOfCst } from '../../shared/nfse-catalogo'

const CPF_OK = '52998224725'
const CNPJ_OK = '11222333000181'

function baseInput(over: Record<string, unknown> = {}) {
  return {
    idempotencyKey: randomUUID(),
    clientId: 'cli-1',
    profileId: 'prof-1',
    tomador: {
      tipo: 'identificado',
      documento: CNPJ_OK,
      nome: 'Tomador SA',
      cep: '01310100',
      logradouro: 'Av Paulista',
      numero: '1000',
      municipio: 'São Paulo',
      cMun: '3550308',
      uf: 'SP',
    },
    competencia: '2026-11',
    dhEmi: '2026-11-20T10:00:00-03:00',
    serie: '00001',
    ambiente: 'homologacao',
    leiaute: '1.01',
    servico: { cTribNac: '010101', nbs: '101011100', xDesc: 'Consultoria fiscal' },
    valores: { vServ: 1000, pAliq: 5, issRetido: false },
    ibsCbs: { cst: '000', cClassTrib: '000001', cIndOp: '100301' },
    certificateId: 'cert-1',
    ...over,
  }
}

describe('Fase 1 — validação documental e numeração', () => {
  it('aceita CPF/CNPJ com DV válido e rejeita sequências', () => {
    expect(() => validateCpfCnpj(CPF_OK)).not.toThrow()
    expect(() => validateCpfCnpj(CNPJ_OK)).not.toThrow()
    expect(() => validateCpfCnpj('00000000000')).toThrow()
    expect(() => validateCpfCnpj('11111111111111')).toThrow()
    expect(() => validateCpfCnpj('123')).toThrow()
  })
  it('valida idDPS e rejeita sufixo -RE forjado', () => {
    expect(() => validateDpsId('DPS000011234567890')).not.toThrow()
    expect(() => validateDpsId('DPS123-RE')).toThrow()
  })
  it('bloqueia série reservada 50000-89999', () => {
    expect(() => validateSerie('00001')).not.toThrow()
    expect(() => validateSerie('60000')).toThrow()
    expect(() => validateNDps(0)).toThrow()
    expect(() => validateNDps(1)).not.toThrow()
  })
  it('competência usa datas reais (dCompet<=dhEmi)', () => {
    expect(() =>
      validateCompetencia({ competencia: '2026-11', dhEmi: '2026-11-20T10:00:00-03:00' }),
    ).not.toThrow()
    expect(() =>
      validateCompetencia({ competencia: '2026-12', dhEmi: '2026-11-20T10:00:00-03:00' }),
    ).toThrow()
    expect(() =>
      validateCompetencia({ competencia: '12/2026' as never, dhEmi: '2026-12-01T10:00:00-03:00' }),
    ).toThrow()
  })
  it('isCclassTribOfCst compara campo pai, não prefixo', () => {
    expect(isCclassTribOfCst('000001', '000')).toBe(true)
    expect(isCclassTribOfCst('200052', '410')).toBe(false)
  })
})

describe('Fase 1 — contrato emitir (AAAA-MM fim-a-fim)', () => {
  it('aceita contrato completo e rejeita MM/AAAA', () => {
    expect(emitirSchema.safeParse(baseInput()).success).toBe(true)
    const bad = baseInput({ competencia: '11/2026' })
    expect(emitirSchema.safeParse(bad).success).toBe(false)
  })
  it('exige certificateId e idempotencyKey UUID', () => {
    const { certificateId: _c, ...rest } = baseInput() as Record<string, unknown>
    void _c
    expect(emitirSchema.safeParse(rest).success).toBe(false)
    expect(emitirSchema.safeParse(baseInput({ idempotencyKey: 'emit:DPS1' })).success).toBe(false)
  })
})

describe('Fase 2 — enquadramento fiscal e valores', () => {
  it('bloqueia CST incompatível com Simples e cIndOp de bens', () => {
    expect(() =>
      validateFiscalEnquadramento({
        cTribNac: '010101',
        nbs: '101011100',
        cst: '000',
        cClassTrib: '000001',
        cIndOp: '100301',
        regimeTributario: 'simples_nacional',
      }),
    ).not.toThrow()
    expect(() =>
      validateFiscalEnquadramento({
        cTribNac: '010101',
        nbs: '101011100',
        cst: '000',
        cClassTrib: '000001',
        cIndOp: '010101',
        regimeTributario: 'simples_nacional',
      }),
    ).toThrow()
    expect(() =>
      validateFiscalEnquadramento({
        cTribNac: '010101',
        nbs: '101011100',
        cst: '000',
        cClassTrib: '200052',
        cIndOp: '100301',
        regimeTributario: 'simples_nacional',
      }),
    ).toThrow()
  })
  it('valores: vServ>0, teto dedução, alíquota 2-5%, ISS retido exige identificado', () => {
    expect(() =>
      validateValores({ vServ: -1, pAliq: 5, issRetido: false, tomadorTipo: 'identificado' }),
    ).toThrow()
    expect(() =>
      validateValores({
        vServ: 100,
        vDescIncond: 90,
        deducao: 20,
        pAliq: 5,
        issRetido: false,
        tomadorTipo: 'identificado',
      }),
    ).toThrow()
    expect(() =>
      validateValores({ vServ: 100, pAliq: 1, issRetido: false, tomadorTipo: 'identificado' }),
    ).toThrow()
    expect(() =>
      validateValores({ vServ: 100, pAliq: 5, issRetido: true, tomadorTipo: 'nao_identificado' }),
    ).toThrow()
    const out = validateValores({
      vServ: 1000,
      vDescIncond: 100,
      pAliq: 5,
      issRetido: false,
      tomadorTipo: 'identificado',
    })
    expect(out.vBC).toBe(900)
    expect(out.vISS).toBe(45)
  })
  it('obra obrigatória para 07.x', () => {
    expect(() => validateObra('070201', null)).toThrow()
    expect(() => validateObra('010101', null)).not.toThrow()
  })
})

describe('Fase 2 — builder DPS + XSD estrutural', () => {
  it('gera XML com grupos oficiais e valida estrutura; rejeita placeholder', () => {
    const xml = buildDpsXml({
      dpsId: 'DPS000010000000001',
      serie: '00001',
      nDps: 1,
      dCompet: '2026-11-01',
      dhEmi: '2026-11-20T10:00:00-03:00',
      prestador: {
        cnpj: '11222333000181',
        xNome: 'Prest',
        cMun: '3550308',
        uf: 'SP',
        regime: 'simples_nacional',
      },
      tomador: {
        tipo: 'identificado',
        documento: CNPJ_OK,
        nome: 'Tom',
        cMun: '3550308',
        uf: 'SP',
        cep: '01310100',
        logradouro: 'Av',
        numero: '1',
        municipio: 'SP',
      },
      cTribNac: '010101',
      nbs: '101011100',
      xDesc: 'Serviço',
      vServ: 1000,
      vBC: 1000,
      pAliq: 5,
      vISS: 50,
      issRetido: false,
      cst: '000',
      cClassTrib: '000001',
      cIndOp: '100301',
    })
    expect(() => validateDpsXmlStructure(xml)).not.toThrow()
    expect(xml).toContain(NFSE_VERSIONS.leiauteVersion)
    expect(() => validateDpsXmlStructure('<DPS><prestador>x</prestador></DPS>')).toThrow()
  })
})

describe('Fase 3/5 — assinatura e gateway fail-closed por ambiente', () => {
  it('produção sem signer aborta; homologação gera bloco Signature simulado', async () => {
    await expect(
      signDpsXml(null, 'cert-1', '<infDPS/>', { ambiente: 'producao' }),
    ).rejects.toThrow()
    const out = await signDpsXml(null, 'cert-1', '<infDPS>a</infDPS>', { ambiente: 'homologacao' })
    expect(out.signedXml).toContain('<Signature')
    expect(out.thumbprint).toBeTruthy()
    await expect(signDpsXml(null, null, '<infDPS/>')).rejects.toThrow()
  })
  it('gateway separa ambientes; produção sem transporte aborta', async () => {
    const hom = new SefinNacionalAdapter('homologacao')
    expect(hom.baseUrl).toContain('producaorestrita')
    const prod = new SefinNacionalAdapter('producao')
    expect(prod.baseUrl).toBe('https://sefin.nfse.gov.br')
    await expect(prod.emitirDps('<DPS/>', { ambiente: 'producao' })).rejects.toThrow()
    const r = await hom.emitirDps('<DPS/>', {
      ambiente: 'homologacao',
      idempotencyKey: randomUUID(),
    })
    expect(r.status).toBe(201)
    expect(r.protocolo).toMatch(/^SIM-/)
  })
})

describe('Fase 5/7 — mandato, idempotência e acervo imutável', () => {
  it('sem mandato vigente, resolveMandate nega (fail-closed)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prest', document: CNPJ_OK })
      expect(() =>
        resolveMandate(db, {
          clientId: cli.id,
          certificateId: 'c1',
          dhEmi: '2026-11-20T10:00:00-03:00',
          clientDocument: CNPJ_OK,
        }),
      ).toThrow(/MANDATO/)
      authzRepo.create(db, {
        clientId: cli.id,
        provider: 'RFB-NFSe',
        externalRef: 'proc-1',
        outorganteDocument: CNPJ_OK,
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        outorganteName: null,
        procuradorName: null,
        procuradorDocument: null,
        serviceName: null,
        evidenceHash: 'abc',
      })
      const m = resolveMandate(db, {
        clientId: cli.id,
        certificateId: 'c1',
        dhEmi: '2026-11-20T10:00:00-03:00',
        clientDocument: CNPJ_OK,
      })
      expect(m.externalRef).toBe('proc-1')
    } finally {
      close()
    }
  })
  it('mesma idempotencyKey retorna o mesmo job (sem duplicar)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prest', document: CNPJ_OK })
      const key = randomUUID()
      const j1 = jobsRepo.create(db, { idempotencyKey: key, clientId: cli.id, kind: 'nfse_emit' })
      const j2 = jobsRepo.create(db, { idempotencyKey: key, clientId: cli.id, kind: 'nfse_emit' })
      expect(j1.id).toBe(j2.id)
    } finally {
      close()
    }
  })
  it('XML canônico é imutável; seq de evento é max+1', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prest', document: CNPJ_OK })
      const note = notesRepo.create(db, { dpsId: 'DPS000010000000001', clientId: cli.id })
      notesRepo.addDocument(db, note.id, 'xml', 'a/b.xml', 'hash1', true)
      expect(() => notesRepo.addDocument(db, note.id, 'xml', 'a/c.xml', 'hash2', true)).toThrow(
        /imutavel/,
      )
      notesRepo.addEvent(db, note.id, 'emit', 1, {})
      expect(() => notesRepo.addEvent(db, note.id, 'status', 1, {})).toThrow()
    } finally {
      close()
    }
  })
})
