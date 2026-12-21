import { describe, expect, it } from 'vitest'
import {
  buildRecognitionEvidence,
  competenceInRange,
  evidenceCountLabel,
  evidenceLevel,
  proofCounts,
  PROOF_IDS,
  withAutoStatus,
  type ProofId,
  type ProofState,
} from '../../shared/recognition-evidence'
import { templateAnchorRarity } from '../../src/lib/document-recognition'

function provas(entries: Partial<Record<ProofId, ProofState>>) {
  return entries
}

describe('contrato de evidência do reconhecimento', () => {
  it('nível ordinal N0–N4 e denominador variável', () => {
    expect(evidenceLevel(provas({ 'identity-anchors': 'fail' }), [])).toBe(0)
    expect(evidenceLevel(provas({ 'identity-anchors': 'pass' }), ['identity-anchors'])).toBe(1)
    expect(
      evidenceLevel(provas({ 'identity-anchors': 'pass', 'cnpj-client': 'pass' }), [
        'identity-anchors',
        'cnpj-client',
      ]),
    ).toBe(2)
    expect(
      evidenceLevel(
        provas({
          'identity-anchors': 'pass',
          'cnpj-client': 'pass',
          'obligation-active': 'pass',
          'competence-parsed': 'pass',
        }),
        ['identity-anchors', 'cnpj-client', 'obligation-active', 'competence-parsed'],
      ),
    ).toBe(4)
    // Prova aplicável não verificada segura em N3.
    expect(
      evidenceLevel(
        provas({
          'identity-anchors': 'pass',
          'cnpj-client': 'pass',
          'obligation-active': 'pass',
          'competence-parsed': 'pass',
          'client-name': 'unknown',
        }),
        [
          'identity-anchors',
          'cnpj-client',
          'obligation-active',
          'competence-parsed',
          'client-name',
        ],
      ),
    ).toBe(3)
  })

  it('n/a não conta no denominador; unknown conta', () => {
    const evidence = buildRecognitionEvidence({
      templateId: 't1',
      provas: { 'identity-anchors': 'pass', 'cnpj-valid': 'n/a', 'client-name': 'unknown' },
      applicable: ['identity-anchors', 'cnpj-valid', 'client-name'],
    })
    expect(proofCounts(evidence)).toEqual({ passed: 1, applicable: 2 })
    expect(evidenceCountLabel(evidence)).toBe('1/2 provas')
    expect(evidence.status).toBe('review')
  })

  it('auto só com selo verificado', () => {
    const verified = buildRecognitionEvidence({
      templateId: 't1',
      provas: {
        'identity-anchors': 'pass',
        'cnpj-client': 'pass',
        'obligation-active': 'pass',
        'competence-parsed': 'pass',
      },
      applicable: ['identity-anchors', 'cnpj-client', 'obligation-active', 'competence-parsed'],
    })
    expect(verified.status).toBe('verificado')
    expect(withAutoStatus(verified, true).status).toBe('auto')
    expect(withAutoStatus(verified, false).status).toBe('verificado')
    const review = buildRecognitionEvidence({
      templateId: 't1',
      provas: { 'identity-anchors': 'fail' },
      applicable: ['identity-anchors'],
    })
    expect(withAutoStatus(review, true).status).not.toBe('auto')
  })

  it('competência na faixa: 1990-01 até o mês atual', () => {
    const now = { year: 2026, monthIndex0: 11 }
    expect(competenceInRange('1990-01', now)).toBe(true)
    expect(competenceInRange('1989-12', now)).toBe(false)
    expect(competenceInRange('2026-12', now)).toBe(true)
    expect(competenceInRange('2027-01', now)).toBe(false)
    expect(competenceInRange('2026-13', now)).toBe(false)
    expect(competenceInRange(null, now)).toBe(false)
  })

  it('raridade por âncora: texto comum vale menos que texto exclusivo', () => {
    const base = {
      page: 1,
      bbox: { x: 0, y: 0, width: 0.1, height: 0.1 },
      strategy: 'region-text' as const,
      multiline: false,
      confidence: 'high' as const,
    }
    const templates = [
      {
        id: 'a',
        name: 'A',
        active: true,
        anchors: [
          { ...base, fieldName: 'tipo_a', type: 'documentType' as const, anchorText: 'COMUM' },
          { ...base, fieldName: 'cnpj_a', type: 'partner' as const, anchorText: 'EXCLUSIVO' },
        ],
      },
      {
        id: 'b',
        name: 'B',
        active: true,
        anchors: [
          { ...base, fieldName: 'tipo_b', type: 'documentType' as const, anchorText: 'COMUM' },
        ],
      },
    ] as unknown as Parameters<typeof templateAnchorRarity>[0]
    const weights = templateAnchorRarity(templates)
    expect(weights.get('comum')).toBeLessThan(weights.get('exclusivo')!)
    expect(PROOF_IDS).toContain('no-duplicate')
  })
})
