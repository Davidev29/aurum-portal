import { describe, expect, it } from 'vitest'
import { dfeQueryKeyDeveAtualizarEmSegundoPlano } from '../../src/lib/dfe-background-invalidation'

describe('bridge DF-e — segundo plano não invalida documento aberto', () => {
  it('atualiza listas, contadores e saúde', () => {
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'documents', 'all'])).toBe(true)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'counts', 'all'])).toBe(true)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'workerStatus'])).toBe(true)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'collectionHealth', 'all'])).toBe(true)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'nsu', 'empresa-1'])).toBe(true)
  })

  it('nunca invalida artefatos de documento aberto no modal (sem piscar)', () => {
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'document', 'doc-1'])).toBe(false)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'documentXml', 'doc-1'])).toBe(false)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'documentPdf', 'doc-1'])).toBe(false)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['dfe', 'documentEvents', 'doc-1'])).toBe(false)
  })

  it('ignora outras árvores de queries', () => {
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano(['nfse', 'coletas'])).toBe(false)
    expect(dfeQueryKeyDeveAtualizarEmSegundoPlano([])).toBe(false)
  })
})
