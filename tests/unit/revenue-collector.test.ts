import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { listClientRevenue } from '../../electron/main/db/repositories/client-revenue'
import {
  classifyRevenueSource,
  collectRevenueFromDeclaration,
} from '../../electron/main/documents/revenue-collector'
import type { ExtractionAdapter } from '../../electron/main/documents/extract-worker-client'
import type { DocumentAnchor } from '../../shared/types'

const REVENUE_ANCHOR: DocumentAnchor = {
  page: 1,
  bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.5 },
  fieldName: 'faturamento_1',
  type: 'revenue',
  strategy: 'region-text',
  multiline: true,
  confidence: 'high',
}

/** O adaptador devolve o texto do bloco na primeira âncora de receita. */
function adapterWith(text: string): ExtractionAdapter {
  return {
    extract: async ({ anchors }) =>
      anchors.map((anchor, index) => ({
        fieldName: anchor.fieldName,
        value: index === 0 ? text : '',
        confidence: index === 0 ? 95 : 0,
        method: 'region-text',
        bbox: anchor.bbox,
        strategy: 'region-text',
      })),
  }
}

const PGDAS = `DECLARACAO PGDAS-D
2.2. Receitas Brutas Anteriores (R$)
2.2.1 Mercado Interno
11/2025 0,00 12/2025 25.930,00 01/2026 40.000,00
2.2.2 Mercado Externo
11/2025 0,00 12/2025 5.000,00 01/2026 2.000,00
2.3. Folha de Salários Anteriores (R$)
11/2025 1.000,00 12/2025 2.000,00 01/2026 3.000,00`

function setup(text: string) {
  const context = createDatabase(':memory:')
  const client = createClient(context.db, {
    type: 'PJ',
    name: 'Acme Comercio Ltda',
    document: '11222333000181',
  })
  return { context, client, adapter: adapterWith(text) }
}

describe('coletor de faturamento de declarações', () => {
  it('classifica a declaração em bucket de armazenamento', () => {
    expect(classifyRevenueSource('PGDAS-D Simples Nacional')).toBe('pgdas')
    expect(classifyRevenueSource('ECF - Escrituração Contábil Fiscal')).toBe('ecf')
    expect(classifyRevenueSource('Certificado de escrituração')).toBe('outros')
  })

  it('lê o bloco inteiro, soma interno + externo e destaca a competência da declaração', async () => {
    const { context, client, adapter } = setup(PGDAS)
    try {
      const result = await collectRevenueFromDeclaration(
        { db: context.db, adapter },
        {
          stagingPath: 'staging\\pgdas.pdf',
          clientId: client.id,
          anchors: [REVENUE_ANCHOR],
          sourceLabel: 'PGDAS-D',
          declarationCompetence: '2025-12',
          documentSha256: 'a'.repeat(64),
        },
      )
      expect(result.collected).toBe(true)
      expect(result.sourceLabel).toBe('PGDAS-D')
      expect(result.parsed?.months).toEqual([
        { competence: '2025-11', valueCentavos: 0 },
        { competence: '2025-12', valueCentavos: 3_093_000 },
        { competence: '2026-01', valueCentavos: 4_200_000 },
      ])
      // Folha de salários não entra.
      expect(result.competenceMonth).toEqual({
        competence: '2025-12',
        valueCentavos: 3_093_000,
      })
      expect(listClientRevenue(context.db, client.id)).toHaveLength(3)
    } finally {
      context.close()
    }
  })

  it('retificação atualiza a competência e registra a diferença', async () => {
    const original = setup(PGDAS)
    try {
      const common = {
        stagingPath: 'staging\\pgdas.pdf',
        clientId: original.client.id,
        anchors: [REVENUE_ANCHOR],
        sourceLabel: 'PGDAS-D',
      }
      await collectRevenueFromDeclaration(
        { db: original.context.db, adapter: original.adapter },
        { ...common, documentSha256: 'a'.repeat(64) },
      )
      const retificadora = `PGDAS-D RETIFICADORA
Receita Bruta
12/2025 30.000,00`
      const result = await collectRevenueFromDeclaration(
        { db: original.context.db, adapter: adapterWith(retificadora) },
        { ...common, stagingPath: 'staging\\pgdas-ret.pdf', documentSha256: 'b'.repeat(64) },
      )
      expect(result.parsed?.retificadora).toBe(true)
      const dezembro = listClientRevenue(original.context.db, original.client.id).find(
        (month) => month.competence === '2025-12',
      )
      expect(dezembro).toMatchObject({
        valueCentavos: 3_000_000,
        previousValueCentavos: 3_093_000,
        deltaCentavos: -93_000,
        retificadora: true,
      })
    } finally {
      original.context.close()
    }
  })

  it('sem âncoras ou sem faturamento não coleta', async () => {
    const none = setup(PGDAS)
    try {
      const withoutAnchors = await collectRevenueFromDeclaration(
        { db: none.context.db, adapter: none.adapter },
        {
          stagingPath: 'staging\\pgdas.pdf',
          clientId: none.client.id,
          anchors: [],
          documentSha256: 'c'.repeat(64),
        },
      )
      expect(withoutAnchors).toMatchObject({ collected: false, reason: 'sem-ancoras' })
    } finally {
      none.context.close()
    }

    const noRevenue = setup('Certificado de escrituracao sem valores')
    try {
      const empty = await collectRevenueFromDeclaration(
        { db: noRevenue.context.db, adapter: noRevenue.adapter },
        {
          stagingPath: 'staging\\cert.pdf',
          clientId: noRevenue.client.id,
          anchors: [REVENUE_ANCHOR],
          documentSha256: 'd'.repeat(64),
        },
      )
      expect(empty).toMatchObject({ collected: false, reason: 'sem-faturamento' })
    } finally {
      noRevenue.context.close()
    }
  })

  it('mesmo documento duas vezes não reaplica os valores', async () => {
    const { context, client, adapter } = setup(PGDAS)
    try {
      const input = {
        stagingPath: 'staging\\pgdas.pdf',
        clientId: client.id,
        anchors: [REVENUE_ANCHOR],
        documentSha256: 'e'.repeat(64),
      }
      const first = await collectRevenueFromDeclaration({ db: context.db, adapter }, input)
      const second = await collectRevenueFromDeclaration({ db: context.db, adapter }, input)
      expect(first.collected).toBe(true)
      expect(second.collected).toBe(false)
      expect(second.applied?.reason).toBe('ja-processado')
    } finally {
      context.close()
    }
  })
})
