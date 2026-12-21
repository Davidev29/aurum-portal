import { describe, expect, it } from 'vitest'
import { recognizeDocument, type RecognitionOutcome } from '../../src/lib/document-recognition'
import type { AnchorHit, DocumentAnchor, DocumentTemplate } from '../../shared/types'

const CLIENT = { id: 'c1', name: 'ACME COMERCIO LTDA', document: '11222333000181' }
const OBLIGATION = { id: 'o1', sigla: 'CERT', name: 'Certificado', active: true }

function anchor(
  fieldName: string,
  type: DocumentAnchor['type'],
  anchorText: string,
): DocumentAnchor {
  return {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.3, height: 0.05 },
    anchorText,
    fieldName,
    type,
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  }
}

function template(id: string, obligationId = 'o1', anchors?: DocumentAnchor[]): DocumentTemplate {
  return {
    id,
    name: `Molde ${id}`,
    version: 1,
    serviceId: null,
    obligationId,
    active: true,
    hasVisualSource: false,
    sourceFileName: null,
    anchors: anchors ?? [
      anchor('tipo', 'documentType', 'CERTIFICADO'),
      anchor('cnpj', 'partner', 'CNPJ'),
      anchor('competencia', 'competence', 'COMPETENCIA'),
      anchor('razao', 'clientName', 'RAZAO SOCIAL'),
    ],
    layoutSignature: `sig-${id}`,
    regime: 'generic',
    revenueCollectionEnabled: false,
    revenueCollectionSources: [],
    revenueSourceLabel: null,
    createdBy: 'teste',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

const FULL: Record<string, string> = {
  CERTIFICADO: 'CERTIFICADO DE ESCRITURACAO',
  CNPJ: '11.222.333/0001-81',
  COMPETENCIA: '11/2026',
  'RAZAO SOCIAL': 'ACME COMERCIO LTDA',
}

function extractor(values: Record<string, string>) {
  return async ({ anchors }: { anchors: DocumentAnchor[] }) => ({
    values: anchors.map((entry): AnchorHit => ({
      fieldName: entry.fieldName,
      value: values[entry.anchorText ?? ''] ?? '',
      confidence: values[entry.anchorText ?? ''] ? 95 : 0,
      method: 'region-text',
      bbox: entry.bbox,
      strategy: 'region-text',
    })),
    confidence: 95,
  })
}

/** Ordem de força do desfecho: degradar nunca pode subir. */
function strength(outcome: RecognitionOutcome): number {
  switch (outcome.kind) {
    case 'no-templates':
      return 0
    case 'no-layout':
      return 1
    case 'ambiguous-layout':
      return 2
    case 'layout-matched':
      return 3
    case 'cancelled':
      return 0
  }
}

const STATUS_RANK = { rejected: 0, review: 1, verificado: 2, auto: 3 } as const

async function run(templates: DocumentTemplate[], values: Record<string, string>) {
  return recognizeDocument({
    stagingPath: 'staging\\doc.pdf',
    templates,
    clients: [CLIENT],
    obligations: [OBLIGATION],
    extract: extractor(values),
    nowYear: 2026,
  })
}

describe('harness de degradação do reconhecimento', () => {
  it('derrubar âncoras nunca fortalece a decisão nem troca o molde', async () => {
    const baseline = await run([template('t1')], FULL)
    expect(baseline.kind).toBe('layout-matched')
    if (baseline.kind !== 'layout-matched') return
    expect(baseline.evidence.status).toBe('verificado')

    // Degrada 25% dos valores (remove razão social e CNPJ).
    const degraded = await run([template('t1')], { ...FULL, 'RAZAO SOCIAL': '', CNPJ: '' })
    expect(strength(degraded)).toBeLessThanOrEqual(strength(baseline))
    if (degraded.kind !== 'layout-matched') return
    expect(degraded.best.template.id).toBe(baseline.best.template.id)
    expect(degraded.evidence.nivel).toBeLessThanOrEqual(baseline.evidence.nivel)
    expect(STATUS_RANK[degraded.evidence.status]).toBeLessThanOrEqual(
      STATUS_RANK[baseline.evidence.status],
    )
  })

  it('confusão de OCR no CNPJ (l por 1) rebaixa a evidência, nunca sobe', async () => {
    const baseline = await run([template('t1')], FULL)
    const degraded = await run([template('t1')], { ...FULL, CNPJ: '11.222.333/0001-8l' })
    expect(strength(degraded)).toBeLessThanOrEqual(strength(baseline))
    if (degraded.kind !== 'layout-matched') return
    expect(degraded.evidence.nivel).toBeLessThanOrEqual(4)
    expect(degraded.evidence.provas['cnpj-client']).not.toBe('pass')
  })

  it('ambiguidade não pode ser “resolvida” por degradação em aceite', async () => {
    const um = template('um', 'o1')
    const dois = template('dois', 'o2')
    const baseline = await run([um, dois], {
      CERTIFICADO: 'CERTIFICADO',
      CNPJ: '',
      COMPETENCIA: '',
      'RAZAO SOCIAL': '',
    })
    expect(baseline.kind).toBe('ambiguous-layout')

    // Degrada a identidade compartilhada: ambos perdem a leitura → sem layout.
    const degraded = await run([um, dois], {
      CERTIFICADO: '',
      CNPJ: '',
      COMPETENCIA: '',
      'RAZAO SOCIAL': '',
    })
    expect(strength(degraded)).toBeLessThanOrEqual(strength(baseline))
    expect(degraded.kind).not.toBe('layout-matched')
  })
})
