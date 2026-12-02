import { describe, expect, it } from 'vitest'
import {
  NFSE_CCLASSTRIB_OPTIONS,
  NFSE_CINDOP_OPTIONS,
  NFSE_CINDOP_SERVICOS,
  NFSE_CST_OPTIONS,
  cclassTribsOfCst,
  cstOfCclassTrib,
  findCclassTrib,
  findCindOp,
  findCst,
  formatCclassTrib,
  formatCindOp,
  formatCst,
  isCclassTribOfCst,
  normalizeCclassTrib,
  normalizeCindOp,
  normalizeCst,
  searchCclassTrib,
  searchCindOp,
  searchCst,
} from '../../shared/nfse-catalogo'

describe('catalogos IBS/CBS da NFS-e', () => {
  it('tem contagens curadas e sem duplicatas', () => {
    expect(NFSE_CST_OPTIONS).toHaveLength(18)
    expect(NFSE_CCLASSTRIB_OPTIONS).toHaveLength(73)
    expect(NFSE_CINDOP_OPTIONS).toHaveLength(39)
    expect(NFSE_CINDOP_SERVICOS).toHaveLength(23)
    expect(new Set(NFSE_CCLASSTRIB_OPTIONS.map((item) => item.codigo)).size).toBe(73)
    expect(new Set(NFSE_CINDOP_OPTIONS.map((item) => item.codigo)).size).toBe(39)
    expect(
      [...NFSE_CCLASSTRIB_OPTIONS]
        .sort((a, b) => a.codigo.localeCompare(b.codigo))
        .map((item) => item.codigo),
    ).toEqual(NFSE_CCLASSTRIB_OPTIONS.map((item) => item.codigo))
  })

  it('formata e normaliza em digitos com tamanho fixo', () => {
    expect(normalizeCst('200')).toBe('200')
    expect(formatCst('20a0')).toBe('200')
    expect(normalizeCclassTrib('200.001')).toBe('200001')
    expect(formatCclassTrib('200001')).toBe('200001')
    expect(normalizeCindOp('100-301')).toBe('100301')
    expect(formatCindOp('100301')).toBe('100301')
  })

  it('encontra por codigo exato e rejeita incompletos', () => {
    expect(findCst('200')?.descricao).toMatch(/reduzida/i)
    expect(findCst('20')).toBeNull()
    expect(findCclassTrib('000001')?.cst).toBe('000')
    expect(findCclassTrib('00000')).toBeNull()
    expect(findCindOp('100301')?.servico).toBe(true)
    expect(findCindOp('010101')?.servico).toBe(false)
    expect(findCindOp('123')).toBeNull()
  })

  it('sugere por prefixo e por texto sem acento', () => {
    expect(searchCst('200', 8)[0]?.codigo).toBe('200')
    expect(searchCst('aliquota reduzida', 8).some((item) => item.codigo === '200')).toBe(true)
    expect(searchCclassTrib('2000', 8).every((item) => item.codigo.startsWith('2000'))).toBe(true)
    expect(
      searchCclassTrib('profissoes intelectuais', 8).some((item) => item.codigo === '200052'),
    ).toBe(true)
    expect(searchCindOp('1003', 8).every((item) => item.codigo.startsWith('1003'))).toBe(true)
    expect(searchCindOp('demais servicos', 8).some((item) => item.codigo === '100301')).toBe(true)
  })

  it('filtra cClassTrib pelo CST e preenche o CST pai', () => {
    expect(cclassTribsOfCst('200')).toHaveLength(34)
    expect(cclassTribsOfCst('200').every((item) => item.cst === '200')).toBe(true)
    expect(
      searchCclassTrib('', 50, { cst: '000' })
        .map((item) => item.codigo)
        .sort(),
    ).toEqual(['000001', '000006'])
    expect(cstOfCclassTrib('000001')?.codigo).toBe('000')
    expect(isCclassTribOfCst('200052', '200')).toBe(true)
    expect(isCclassTribOfCst('200052', '410')).toBe(false)
    expect(findCclassTrib('200052', { cst: '410' })).toBeNull()
  })

  it('cIndOp de bens fica fora do recorte padrao de servicos', () => {
    expect(searchCindOp('0101', 8).map((item) => item.codigo)).not.toContain('010101')
    expect(
      searchCindOp('0101', 8, { onlyServicos: false })
        .map((item) => item.codigo)
        .some((code) => code.startsWith('0101')),
    ).toBe(true)
  })
})
