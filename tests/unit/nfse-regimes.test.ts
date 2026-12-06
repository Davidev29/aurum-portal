import { describe, expect, it } from 'vitest'
import {
  validateFiscalEnquadramento,
  validateValores,
  validateObra,
} from '../../electron/main/nfse/domain/fiscal-values-policy'

describe('NFS-e — múltiplos regimes (enquadramento + valores)', () => {
  const base = {
    cTribNac: '010101',
    cTribMun: null,
    nbs: '101011100',
    cst: '000',
    cClassTrib: '000001',
    cIndOp: '100301',
  }

  it('simples_nacional aceita CST 000/200/410', () => {
    const map: Record<string, string> = { '000': '000001', '200': '200001', '410': '410001' }
    for (const cst of ['000', '200', '410']) {
      expect(() =>
        validateFiscalEnquadramento({
          ...base,
          cst,
          cClassTrib: map[cst] as string,
          regimeTributario: 'simples_nacional',
        }),
      ).not.toThrow()
    }
  })

  it('simples_nacional rejeita CST fora da lista', () => {
    expect(() =>
      validateFiscalEnquadramento({
        ...base,
        cst: '500',
        cClassTrib: '500001',
        regimeTributario: 'simples_nacional',
      }),
    ).toThrow()
  })

  it('mei aceita CST 000/200/410', () => {
    const map: Record<string, string> = { '000': '000001', '200': '200001', '410': '410001' }
    for (const cst of ['000', '200', '410']) {
      expect(() =>
        validateFiscalEnquadramento({
          ...base,
          cst,
          cClassTrib: map[cst] as string,
          regimeTributario: 'mei',
        }),
      ).not.toThrow()
    }
  })

  it('imune_isento exige CST 410', () => {
    expect(() =>
      validateFiscalEnquadramento({
        ...base,
        cst: '410',
        cClassTrib: '410001',
        regimeTributario: 'imune_isento',
      }),
    ).not.toThrow()
    expect(() =>
      validateFiscalEnquadramento({
        ...base,
        cst: '000',
        cClassTrib: '000001',
        regimeTributario: 'imune_isento',
      }),
    ).toThrow()
  })

  it('lucro_presumido e lucro_real aceitam qualquer CST válido', () => {
    for (const regime of ['lucro_presumido', 'lucro_real']) {
      expect(() =>
        validateFiscalEnquadramento({ ...base, cst: '000', regimeTributario: regime }),
      ).not.toThrow()
    }
  })

  it('cIndOp inexistente é rejeitado', () => {
    expect(() =>
      validateFiscalEnquadramento({
        ...base,
        cIndOp: '999999',
        regimeTributario: 'simples_nacional',
      }),
    ).toThrow()
  })

  it('cClassTrib incompatível com CST é rejeitado', () => {
    expect(() =>
      validateFiscalEnquadramento({
        ...base,
        cst: '200',
        cClassTrib: '000001',
        regimeTributario: 'simples_nacional',
      }),
    ).toThrow()
  })

  it('validateValores: ISS entre 2% e 5%', () => {
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 5, issRetido: false, tomadorTipo: 'identificado' }),
    ).not.toThrow()
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 1, issRetido: false, tomadorTipo: 'identificado' }),
    ).toThrow()
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 6, issRetido: false, tomadorTipo: 'identificado' }),
    ).toThrow()
  })

  it('validateValores: desconto+dedução não pode exceder vServ', () => {
    expect(() =>
      validateValores({
        vServ: 100,
        vDescIncond: 60,
        deducao: 50,
        pAliq: 5,
        issRetido: false,
        tomadorTipo: 'identificado',
      }),
    ).toThrow()
  })

  it('validateValores: ISS retido exige tomador identificado', () => {
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 5, issRetido: true, tomadorTipo: 'nao_identificado' }),
    ).toThrow()
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 5, issRetido: true, tomadorTipo: 'identificado' }),
    ).not.toThrow()
  })

  it('validateObra: cTribNac 07.x exige obra', () => {
    expect(() => validateObra('070101', null)).toThrow()
    expect(() => validateObra('070101', { cno: '1' })).not.toThrow()
    expect(() => validateObra('010101', null)).not.toThrow()
  })

  it('tomador exterior: ISS retido não se aplica', () => {
    expect(() =>
      validateValores({ vServ: 1000, pAliq: 5, issRetido: true, tomadorTipo: 'exterior' }),
    ).toThrow()
  })
})
