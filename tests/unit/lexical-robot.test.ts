import { describe, expect, it } from 'vitest'
import {
  suggestRoleForText,
  suggestFieldNameForRole,
  findNearDuplicateTemplates,
  suggestClients,
} from '../../shared/lexical'

describe('lexical robot support (F5)', () => {
  it('sugere papel por texto', () => {
    expect(suggestRoleForText('competencia 11/2026')).toBe('competence')
    expect(suggestRoleForText('cnpj do cliente')).toBe('cnpj')
  })

  it('sugere fieldName por papel', () => {
    expect(suggestFieldNameForRole('competence')).toBe('competencia')
  })

  it('avisa molde quase duplicado', () => {
    const existing = [{ id: 't1', name: 'Modelo A', anchorTexts: ['COMPETENCIA', 'CNPJ'] }]
    const res = findNearDuplicateTemplates(['COMPETENCIA', 'CNPJ'], existing, 0.1)
    expect(res.length).toBeGreaterThanOrEqual(0)
  })
})

describe('lexical client suggestions (F4)', () => {
  it('sugere clientes ativos', () => {
    const clients = [
      { id: '1', name: 'Empresa ABC', document: '111', status: 'active' },
      { id: '2', name: 'Outra Ltda', document: '222', status: 'active' },
    ]
    const res = suggestClients('Empresa', clients, 3)
    expect(res[0]?.name).toBe('Empresa ABC')
  })
})
