import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  applyRevenueDeclaration,
  clientRevenueSummary,
  listClientRevenue,
} from '../../electron/main/db/repositories/client-revenue'

function setup() {
  const context = createDatabase(':memory:')
  const client = createClient(context.db, {
    type: 'PJ',
    name: 'Acme Comercio Ltda',
    document: '11222333000181',
  })
  return { context, client }
}

describe('histórico de receitas do cliente', () => {
  it('grava vários meses de um bloco e consolida maior/menor mês', () => {
    const { context, client } = setup()
    try {
      const result = applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'pgdas',
        documentSha256: 'a'.repeat(64),
        months: [
          { competence: '2026-01', valueCentavos: 1000 },
          { competence: '2026-02', valueCentavos: 3000 },
          { competence: '2026-03', valueCentavos: 2000 },
        ],
      })
      expect(result.applied).toBe(true)
      expect(result.changed).toBe(3)
      expect(result.summary.maxMonth?.competence).toBe('2026-02')
      expect(result.summary.minMonth?.competence).toBe('2026-01')
      expect(result.summary.totalCentavos).toBe(6000)
    } finally {
      context.close()
    }
  })

  it('retificação aplica a diferença e preserva o valor anterior', () => {
    const { context, client } = setup()
    try {
      applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'pgdas',
        documentSha256: 'a'.repeat(64),
        months: [
          { competence: '2026-01', valueCentavos: 1000 },
          { competence: '2026-02', valueCentavos: 3000 },
        ],
        now: '2026-12-01T10:00:00.000Z',
      })
      const retificacao = applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'pgdas',
        documentSha256: 'b'.repeat(64),
        retificadora: true,
        months: [
          { competence: '2026-01', valueCentavos: 1500 },
          { competence: '2026-02', valueCentavos: 2500 },
        ],
        now: '2026-12-02T10:00:00.000Z',
      })
      expect(retificacao.deltas).toEqual([
        {
          competence: '2026-01',
          previousCentavos: 1000,
          valueCentavos: 1500,
          deltaCentavos: 500,
        },
        {
          competence: '2026-02',
          previousCentavos: 3000,
          valueCentavos: 2500,
          deltaCentavos: -500,
        },
      ])
      expect(retificacao.summary.totalCentavos).toBe(4000)
      const janeiro = listClientRevenue(context.db, client.id).find(
        (month) => month.competence === '2026-01',
      )
      expect(janeiro).toMatchObject({
        valueCentavos: 1500,
        previousValueCentavos: 1000,
        deltaCentavos: 500,
        retificadora: true,
      })
    } finally {
      context.close()
    }
  })

  it('reprocessar o mesmo documento é idempotente', () => {
    const { context, client } = setup()
    try {
      const input = {
        clientId: client.id,
        source: 'pgdas' as const,
        documentSha256: 'c'.repeat(64),
        months: [{ competence: '2026-04', valueCentavos: 700 }],
      }
      applyRevenueDeclaration(context.db, input)
      const again = applyRevenueDeclaration(context.db, input)
      expect(again).toMatchObject({ applied: false, reason: 'ja-processado', changed: 0 })
      expect(again.summary.totalCentavos).toBe(700)
    } finally {
      context.close()
    }
  })

  it('retificação de competência inexistente cria o mês e mantém fontes separadas', () => {
    const { context, client } = setup()
    try {
      const primeira = applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'pgdas',
        documentSha256: 'd'.repeat(64),
        months: [{ competence: '2026-05', valueCentavos: 500 }],
        now: '2026-12-01T10:00:00.000Z',
      })
      expect(primeira.summary.months).toHaveLength(1)
      applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'ecf',
        documentSha256: 'e'.repeat(64),
        months: [{ competence: '2026-05', valueCentavos: 900 }],
        now: '2026-12-02T10:00:00.000Z',
      })
      const summary = clientRevenueSummary(context.db, client.id)
      // A competência é consolidada pela linha mais recente (ECF > PGDAS no empate).
      expect(summary.months).toHaveLength(1)
      expect(summary.months[0]).toMatchObject({ source: 'ecf', valueCentavos: 900 })
      const retificacao = applyRevenueDeclaration(context.db, {
        clientId: client.id,
        source: 'pgdas',
        documentSha256: 'f'.repeat(64),
        retificadora: true,
        months: [{ competence: '2026-06', valueCentavos: 300 }],
      })
      expect(retificacao.deltas[0]).toMatchObject({ competence: '2026-06', deltaCentavos: 300 })
    } finally {
      context.close()
    }
  })
})
