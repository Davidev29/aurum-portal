import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import {
  createTemplate,
  getTemplate,
  listTemplates,
  updateTemplateVersion,
} from '../../electron/main/db/repositories/document-templates'
import type { DocumentAnchor } from '@shared/types'

const BBOX = { x: 0.1, y: 0.1, width: 0.2, height: 0.05 }
const SOURCE_HASH = 'a'.repeat(64)

function anchors(prefix: string): DocumentAnchor[] {
  return [
    {
      page: 1,
      bbox: BBOX,
      fieldName: `${prefix}_tipo`,
      type: 'documentType',
      strategy: 'region-text',
      multiline: false,
      confidence: 'high',
    },
    {
      page: 1,
      bbox: BBOX,
      fieldName: `${prefix}_cnpj`,
      type: 'partner',
      strategy: 'region-text',
      multiline: false,
      confidence: 'high',
    },
    {
      page: 1,
      bbox: BBOX,
      fieldName: `${prefix}_competencia`,
      type: 'competence',
      strategy: 'region-text',
      multiline: false,
      confidence: 'high',
    },
  ]
}

describe('múltiplos layouts por obrigação', () => {
  it('a mesma obrigação aceita vários moldes ativos (prefeituras diferentes)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const department = createDepartment(db, { name: 'Fiscal' })
      const obligation = createObligation(db, {
        departmentId: department.id,
        name: 'Encerramento fiscal',
        sigla: 'ENC-FISCAL',
        recurrence: 'mensal',
        dueRule: 'dia_fixo',
        diaFixo: 10,
        antecedenciaNotificacaoDias: 7,
      })
      const prefeituraA = createTemplate(db, {
        name: 'Encerramento fiscal · Prefeitura A',
        obligationId: obligation.id,
        regime: 'generic',
        anchors: anchors('a'),
        sourceHash: SOURCE_HASH,
      })
      const prefeituraB = createTemplate(db, {
        name: 'Encerramento fiscal · Prefeitura B',
        obligationId: obligation.id,
        regime: 'generic',
        anchors: anchors('b'),
        sourceHash: SOURCE_HASH,
      })

      expect(prefeituraA.id).not.toBe(prefeituraB.id)
      expect(prefeituraA.obligationId).toBe(obligation.id)
      expect(prefeituraB.obligationId).toBe(obligation.id)
      const daObrigacao = listTemplates(db).filter(
        (template) => template.obligationId === obligation.id,
      )
      expect(daObrigacao).toHaveLength(2)
      expect(daObrigacao.map((template) => template.name).sort()).toEqual([
        'Encerramento fiscal · Prefeitura A',
        'Encerramento fiscal · Prefeitura B',
      ])
    } finally {
      close()
    }
  })

  it('opções de coleta de faturamento persistem no molde e podem ser desligadas', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const created = createTemplate(db, {
        name: 'PGDAS',
        regime: 'simples',
        anchors: anchors('p'),
        sourceHash: SOURCE_HASH,
        revenueCollectionEnabled: true,
        revenueCollectionSources: ['pgdas', 'ecf'],
        revenueSourceLabel: 'PGDAS-D · estadual',
      })
      expect(created.revenueCollectionEnabled).toBe(true)
      expect(created.revenueCollectionSources).toEqual(['pgdas', 'ecf'])
      expect(created.revenueSourceLabel).toBe('PGDAS-D · estadual')
      expect(getTemplate(db, created.id)).toMatchObject({
        revenueCollectionEnabled: true,
        revenueCollectionSources: ['pgdas', 'ecf'],
        revenueSourceLabel: 'PGDAS-D · estadual',
      })

      const updated = updateTemplateVersion(db, {
        id: created.id,
        revenueCollectionEnabled: false,
        revenueCollectionSources: [],
      })
      expect(updated.revenueCollectionEnabled).toBe(false)
      expect(updated.revenueCollectionSources).toEqual([])
    } finally {
      close()
    }
  })
})
