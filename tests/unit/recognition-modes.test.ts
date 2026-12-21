import { describe, expect, it } from 'vitest'
import {
  lexicalModeComputes,
  lexicalModeRecords,
  lexicalModeVisible,
  parseRecognitionLexicalMode,
} from '../../shared/recognition-modes'
import { CaseIndex, caseKey } from '../../electron/main/lexical/case-index'

describe('modos do motor lexical', () => {
  it('off não calcula; shadow calcula e grava sem mostrar; advisory mostra', () => {
    expect(parseRecognitionLexicalMode(undefined)).toBe('off')
    expect(parseRecognitionLexicalMode('ON')).toBe('off')
    expect(lexicalModeComputes('off')).toBe(false)
    expect(lexicalModeComputes('shadow')).toBe(true)
    expect(lexicalModeComputes('advisory')).toBe(true)
    expect(lexicalModeVisible('shadow')).toBe(false)
    expect(lexicalModeRecords('shadow')).toBe(true)
    expect(lexicalModeVisible('advisory')).toBe(true)
  })
})

describe('CaseIndex - recuperação dupla', () => {
  it('exata pela chave e por similaridade de nomes de âncora', () => {
    const index = new CaseIndex()
    index.addCase({
      layoutSignature: 'L1',
      clientId: 'C1',
      obligationId: 'O1',
      competence: 202611,
      templateId: 'T1',
      outcome: 'corrected',
      anchorNames: ['tipo guia', 'competencia', 'cnpj cliente'],
    })
    index.addCase({
      layoutSignature: 'L2',
      clientId: 'C2',
      obligationId: 'O2',
      competence: 202610,
      templateId: 'T2',
      outcome: 'accepted',
      anchorNames: ['recibo declaracao', 'competencia'],
    })

    expect(
      index
        .exact({ layoutSignature: 'L1', clientId: 'C1', competence: 202611 })
        .map((entry) => entry.outcome),
    ).toEqual(['corrected'])
    expect(index.exact({ layoutSignature: 'L1', clientId: 'C1', competence: 202610 })).toEqual([])

    // Similaridade usa nomes de âncora, nunca o hash do layout.
    expect(index.similar(['tipo', 'competencia', 'cnpj'])[0]?.record.layoutSignature).toBe('L1')
    expect(caseKey({ layoutSignature: 'L1', clientId: 'C1', competence: null })).toContain(
      'sem-competencia',
    )
    expect(index.size()).toBe(2)
    index.clear()
    expect(index.size()).toBe(0)
  })
})
