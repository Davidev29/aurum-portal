import { describe, expect, it, vi } from 'vitest'
import type { AnchorHit, DocumentAnchor, DocumentAnchorType, DocumentTemplate } from '@shared/types'
import {
  describeRecognition,
  recognizeDocument,
  templateStructure,
  type RecognitionClient,
  type RecognitionObligation,
} from '../../src/lib/document-recognition'

const BBOX = { x: 0.1, y: 0.1, width: 0.2, height: 0.05 }

function anchor(
  fieldName: string,
  type: DocumentAnchorType,
  anchorText = fieldName,
): DocumentAnchor {
  return {
    page: 1,
    bbox: BBOX,
    anchorText,
    fieldName,
    type,
    strategy: 'region-text',
    multiline: false,
    confidence: 'high',
  }
}

function template(
  id: string,
  overrides: Partial<DocumentTemplate> = {},
  anchors: DocumentAnchor[] = [
    anchor('tipo_1', 'documentType', 'tipo'),
    anchor('cnpj_cliente', 'partner', 'cnpj'),
    anchor('competencia', 'competence', 'competencia'),
  ],
): DocumentTemplate {
  return {
    id,
    name: `Molde ${id}`,
    version: 1,
    serviceId: null,
    obligationId: 'o1',
    active: true,
    hasVisualSource: false,
    sourceFileName: null,
    anchors,
    layoutSignature: `sig-${id}`,
    regime: 'generic',
    revenueCollectionEnabled: false,
    revenueCollectionSources: [],
    revenueSourceLabel: null,
    createdBy: 'test',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function hit(fieldName: string, value: string, confidence = 95): AnchorHit {
  return {
    fieldName,
    value,
    confidence,
    method: 'region-text',
    bbox: BBOX,
    strategy: 'region-text',
  }
}

/** Fake de extração: o valor vem do texto-âncora, preservado nos nomes sintéticos. */
function extractorFor(values: Record<string, string>) {
  return vi.fn(async ({ anchors }: { anchors: DocumentAnchor[] }) => ({
    values: anchors.map((item) => hit(item.fieldName, values[item.anchorText ?? ''] ?? '')),
    confidence: 94,
  }))
}

const CLIENT: RecognitionClient = {
  id: 'c1',
  name: 'ACME COMÉRCIO LTDA',
  document: '11222333000181',
  status: 'active',
}
const OBLIGATION: RecognitionObligation = {
  id: 'o1',
  sigla: 'ISS',
  name: 'ISS mensal',
  active: true,
}
const FULL_DOCUMENT = {
  tipo: 'CERTIFICADO DE ESCRITURAÇÃO',
  cnpj: '11.222.333/0001-81',
  competencia: '11/2026',
}

function run(
  templates: DocumentTemplate[],
  options: {
    values?: Record<string, string>
    clients?: RecognitionClient[]
    obligations?: RecognitionObligation[]
    extractor?: ReturnType<typeof extractorFor>
  } = {},
) {
  const extract = options.extractor ?? extractorFor(options.values ?? FULL_DOCUMENT)
  return recognizeDocument({
    stagingPath: 'staging\\documento.pdf',
    templates,
    clients: options.clients ?? [CLIENT],
    obligations: options.obligations ?? [OBLIGATION],
    extract,
    nowYear: 2026,
  })
}

describe('reconhecimento de documentos', () => {
  it('sem moldes: no-templates e mensagem própria', async () => {
    const outcome = await run([])
    expect(outcome.kind).toBe('no-templates')
    expect(describeRecognition(outcome)).toContain('Nenhum molde')
  })

  it('moldes existem, mas nenhum layout similar: não parametrizado', async () => {
    const outcome = await run([template('t1')], { values: {} })
    expect(outcome.kind).toBe('no-layout')
    if (outcome.kind === 'no-layout') expect(outcome.evaluated).toBe(1)
    expect(describeRecognition(outcome)).toContain('Nenhum molde reconheceu')
  })

  it('layout + cliente + obrigação + competência: reconhecido', async () => {
    const outcome = await run([template('t1')])
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.best.template.id).toBe('t1')
    expect(outcome.client).toEqual({ kind: 'found', client: CLIENT })
    expect(outcome.obligationId).toBe('o1')
    expect(outcome.competence).toBe('2026-11')
    expect(outcome.gap).toBeNull()
    expect(outcome.clientNameVerified).toBeUndefined()
    expect(outcome.confidence).toBeGreaterThan(0)
    expect(describeRecognition(outcome)).toBeNull()
  })

  it('layout reconhecido sem NENHUM cliente cadastrado: cliente não identificado (nunca “não parametrizado”)', async () => {
    const outcome = await run([template('t1')], { clients: [] })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.client).toMatchObject({ kind: 'unknown', reason: 'no-clients' })
    expect(outcome.best.extractedCnpj).toBe('11222333000181')
    expect(outcome.gap).toBe('client')
    const message = describeRecognition(outcome)
    expect(message).toContain('nenhum cliente está cadastrado')
    expect(message).not.toContain('Não parametrizado')
  })

  it('CNPJ válido sem cliente ativo correspondente: não cadastrado', async () => {
    const outcome = await run([template('t1')], {
      clients: [{ ...CLIENT, id: 'outro', document: '12345678000195' }],
    })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.client).toMatchObject({ kind: 'unknown', reason: 'not-registered' })
  })

  it('dois layouts da MESMA obrigação (prefeituras diferentes) não viram ambiguidade', async () => {
    const prefeituraA = template('a', { obligationId: 'o1' }, [
      anchor('tipo_a', 'documentType', 'tipo'),
      anchor('cnpj_a', 'partner', 'cnpj'),
      anchor('comp_a', 'competence', 'competencia'),
    ])
    const prefeituraB = template('b', { obligationId: 'o1' }, [
      anchor('tipo_b', 'documentType', 'tipo'),
      anchor('cnpj_b', 'partner', 'cnpj'),
      anchor('comp_b', 'competence', 'competencia'),
    ])
    const outcome = await run([prefeituraA, prefeituraB])
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.obligationId).toBe('o1')
    expect(['a', 'b']).toContain(outcome.best.template.id)
  })

  it('layouts de obrigações diferentes com mesma evidência: ambíguo', async () => {
    const um = template('um', { obligationId: 'o1' })
    const dois = template('dois', { obligationId: 'o2' })
    const outcome = await run([um, dois], {
      values: { tipo: 'CERTIFICADO', cnpj: '', competencia: '' },
      obligations: [OBLIGATION, { ...OBLIGATION, id: 'o2', sigla: 'PIS' }],
    })
    expect(outcome.kind).toBe('ambiguous-layout')
    if (outcome.kind === 'ambiguous-layout') expect(outcome.candidates).toHaveLength(2)
    expect(describeRecognition(outcome)).toContain('Mais de um molde')
  })

  it('empate entre obrigações é desempatado pelo CNPJ que casa com cliente', async () => {
    const lêCnpj = template('le', { obligationId: 'o1' })
    const semCnpj = template('nao-le', { obligationId: 'o2' }, [
      anchor('tipo_2', 'documentType', 'tipo'),
    ])
    const outcome = await run([semCnpj, lêCnpj], {
      values: FULL_DOCUMENT,
      obligations: [OBLIGATION, { ...OBLIGATION, id: 'o2', sigla: 'PIS' }],
    })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.best.template.id).toBe('le')
    expect(outcome.obligationId).toBe('o1')
  })

  it('razão social divergente: tri-estado false e mensagem específica', async () => {
    const comNome = template('t1', {}, [
      anchor('tipo_1', 'documentType', 'tipo'),
      anchor('cnpj_cliente', 'partner', 'cnpj'),
      anchor('razao_social', 'clientName', 'nome'),
      anchor('competencia', 'competence', 'competencia'),
    ])
    const outcome = await run([comNome], {
      values: { ...FULL_DOCUMENT, nome: 'OUTRA EMPRESA LTDA' },
    })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.clientNameVerified).toBe(false)
    expect(describeRecognition(outcome)).toContain('razão social')
  })

  it('CNPJ usado por dois clientes ativos: cliente ambíguo', async () => {
    const outcome = await run([template('t1')], {
      clients: [CLIENT, { ...CLIENT, id: 'c2', name: 'BETA LTDA' }],
    })
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.client.kind).toBe('ambiguous')
    expect(describeRecognition(outcome)).toContain('Mais de um cliente')
  })

  it('molde sem obrigação ativa: gap de obrigação', async () => {
    const outcome = await run([template('t1', { obligationId: null })])
    expect(outcome.kind).toBe('layout-matched')
    if (outcome.kind !== 'layout-matched') return
    expect(outcome.obligationId).toBeNull()
    expect(outcome.gap).toBe('obligation')
    expect(describeRecognition(outcome)).toContain('obrigação')
  })

  it('molde inativo é ignorado', async () => {
    const outcome = await run([template('t1', { active: false })])
    expect(outcome.kind).toBe('no-layout')
    if (outcome.kind === 'no-layout') expect(outcome.evaluated).toBe(0)
  })

  it('layouts idênticos extraem uma única vez (dedupe por assinatura)', async () => {
    const extract = extractorFor(FULL_DOCUMENT)
    const a = template('a', { layoutSignature: 'mesma' })
    const b = template('b', { layoutSignature: 'mesma' })
    const outcome = await run([a, b], { extractor: extract })
    expect(outcome.kind).toBe('layout-matched')
    expect(extract).toHaveBeenCalledTimes(1)
  })

  it('falha da extração em lote cai para a extração individual sem perder o molde', async () => {
    const extract = vi.fn(async ({ anchors }: { anchors: DocumentAnchor[] }) => {
      if (anchors.length > 1) throw new Error('lote indisponível')
      const item = anchors[0]!
      return {
        values: [
          hit(item.fieldName, FULL_DOCUMENT[item.anchorText as keyof typeof FULL_DOCUMENT] ?? ''),
        ],
        confidence: 94,
      }
    })
    const outcome = await run([template('t1')], { extractor: extract })
    expect(outcome.kind).toBe('layout-matched')
    expect(extract.mock.calls.length).toBeGreaterThan(1)
  })

  it('templateStructure exige identidade e recusa identificadores duplicados', () => {
    expect(templateStructure(template('ok')).candidate).toBe(true)
    // Sem CNPJ o layout ainda é candidato: a linha dirá "CNPJ não lido",
    // nunca "Não parametrizado".
    expect(
      templateStructure(
        template('sem-cnpj', {}, [anchor('tipo_1', 'documentType'), anchor('comp', 'competence')]),
      ).candidate,
    ).toBe(true)
    expect(
      templateStructure(
        template('dois-cnpj', {}, [
          anchor('tipo_1', 'documentType'),
          anchor('a', 'partner'),
          anchor('b', 'partner'),
        ]),
      ),
    ).toMatchObject({ candidate: false, reason: 'mais de um CNPJ' })
    expect(
      templateStructure(template('sem-identidade', {}, [anchor('cnpj', 'partner')])),
    ).toMatchObject({ candidate: false })
  })
})
