import { describe, expect, it } from 'vitest'
import {
  COMPETENCE_PRESETS,
  clientLegalNameMatches,
  confidenceOf,
  defaultFieldName,
  extractionStrategyForRole,
  extractUniqueCnpj,
  isValidCnpj,
  normalizeAnchorFieldNames,
  normalizeWizardAnchors,
  onlyDigits,
  parseCompetenceWizard,
  roleAvailableInStep,
  roleForNewAnchor,
  roleOfAnchor,
  revenueCollectionIssues,
  scoreTemplateIdentity,
  validateWizard,
  variabilityOf,
  wizardStepForRole,
} from '@/lib/robot-wizard'
import { MIGRATIONS } from '../../electron/main/db/migrations'
import type { AnchorHit, DocumentAnchor } from '@shared/types'

function anchor(
  overrides: Partial<DocumentAnchor> & { fieldName: string; type: DocumentAnchor['type'] },
): DocumentAnchor {
  return {
    page: 1,
    bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
    multiline: true,
    confidence: 'medium',
    strategy: 'region-text',
    ...overrides,
  }
}

function hit(fieldName: string, value: string, confidence = 85): AnchorHit {
  return {
    fieldName,
    value,
    confidence,
    method: 'region-text',
    bbox: { x: 0.1, y: 0.1, width: 0.2, height: 0.05 },
    strategy: 'region-text',
  }
}

describe('robot-wizard: papéis e fixo/variável', () => {
  it('deriva o papel pelo tipo definido; âncora livre nunca ganha papel pelo nome', () => {
    expect(roleOfAnchor({ fieldName: 'tipo_guia', type: 'documentType' })).toBe('identity')
    expect(roleOfAnchor({ fieldName: 'cnpj_cliente', type: 'partner' })).toBe('cnpj')
    expect(roleOfAnchor({ fieldName: 'razao_social_cliente', type: 'clientName' })).toBe(
      'clientName',
    )
    expect(roleOfAnchor({ fieldName: 'razao_social_cliente', type: 'clientName' })).toBe(
      'clientName',
    )
    expect(roleOfAnchor({ fieldName: 'competencia', type: 'competence' })).toBe('competence')
    expect(roleOfAnchor({ fieldName: 'valor_guia', type: 'value' })).toBe('value')
    expect(roleOfAnchor({ fieldName: 'codigo_barras', type: 'protocol' })).toBe('barcode')
    expect(roleOfAnchor({ fieldName: 'campo_1', type: 'free' })).toBe('unassigned')
    expect(roleOfAnchor({ fieldName: 'cnpj_cliente', type: 'free' })).toBe('unassigned')
  })

  it('o tipo escolhido prevalece sobre nomes antigos de campo', () => {
    expect(roleOfAnchor({ fieldName: 'competencia', type: 'documentType' })).toBe('identity')
    expect(roleOfAnchor({ fieldName: 'campo_1', type: 'partner' })).toBe('cnpj')
  })

  it('mapeia cada papel para uma única etapa', () => {
    expect(wizardStepForRole('identity')).toBe(0)
    expect(wizardStepForRole('cnpj')).toBe(1)
    expect(wizardStepForRole('clientName')).toBe(1)
    expect(wizardStepForRole('competence')).toBe(2)
    expect(wizardStepForRole('value')).toBe(4)
    expect(wizardStepForRole('barcode')).toBe(4)
    expect(wizardStepForRole('unassigned')).toBeNull()
    expect(roleAvailableInStep('identity', 0)).toBe(true)
    expect(roleAvailableInStep('identity', 1)).toBe(false)
    expect(roleAvailableInStep('cnpj', 0)).toBe(false)
    expect(roleAvailableInStep('cnpj', 1)).toBe(true)
    expect(roleAvailableInStep('clientName', 1)).toBe(true)
    expect(roleAvailableInStep('unassigned', 0)).toBe(false)
  })

  it('normaliza chaves duplicadas de âncoras antigas, preservando geometria e papel', () => {
    const first = anchor({ fieldName: 'campo_1', type: 'documentType' })
    const second = anchor({
      fieldName: 'campo_1',
      type: 'documentType',
      bbox: { x: 0.4, y: 0.4, width: 0.2, height: 0.05 },
    })
    const normalized = normalizeAnchorFieldNames([first, second])
    expect(normalized.map((item) => item.fieldName)).toEqual(['campo_1', 'campo_1_2'])
    expect(normalized[0]?.bbox).toEqual(first.bbox)
    expect(normalized[1]?.bbox).toEqual(second.bbox)
    expect(normalized.every((item) => roleOfAnchor(item) === 'identity')).toBe(true)
  })

  it('corrige estratégia de moldes antigos para ler a área marcada, não um rótulo adjacente', () => {
    const oldIdentity = anchor({
      fieldName: 'campo_1',
      type: 'documentType',
      strategy: 'label-right',
      pattern: undefined,
    })
    const oldCnpj = anchor({
      fieldName: 'campo_2',
      type: 'partner',
      strategy: 'label-right',
      pattern: undefined,
    })
    const [identity, cnpj] = normalizeWizardAnchors([oldIdentity, oldCnpj])
    expect(identity?.strategy).toBe('region-text')
    expect(cnpj?.strategy).toBe('region-text')
    expect(cnpj?.pattern).toBeUndefined()
  })

  it('classifica cada campo no momento do arrasto e não reutiliza slots ocupados', () => {
    expect(roleForNewAnchor(0, { identity: 0, cnpj: 0, competence: 0, value: 0, barcode: 0 })).toBe(
      'identity',
    )
    expect(roleForNewAnchor(0, { identity: 2, cnpj: 0, competence: 0, value: 0, barcode: 0 })).toBe(
      'identity',
    )
    expect(
      roleForNewAnchor(0, { identity: 3, cnpj: 0, competence: 0, value: 0, barcode: 0 }),
    ).toBeNull()
    expect(roleForNewAnchor(1, { identity: 2, cnpj: 0, competence: 0, value: 0, barcode: 0 })).toBe(
      'cnpj',
    )
    expect(roleForNewAnchor(2, { identity: 2, cnpj: 1, competence: 0, value: 0, barcode: 0 })).toBe(
      'competence',
    )
    expect(roleForNewAnchor(1, { identity: 2, cnpj: 1, competence: 0, value: 0, barcode: 0 })).toBe(
      'clientName',
    )
    expect(
      roleForNewAnchor(1, {
        identity: 2,
        cnpj: 1,
        clientName: 1,
        competence: 0,
        value: 0,
        barcode: 0,
      }),
    ).toBeNull()
    expect(
      roleForNewAnchor(2, { identity: 2, cnpj: 1, competence: 1, value: 0, barcode: 0 }),
    ).toBeNull()
    expect(
      roleForNewAnchor(4, { identity: 2, cnpj: 1, competence: 1, value: 0, barcode: 0 }, 'value'),
    ).toBe('value')
    expect(
      roleForNewAnchor(4, { identity: 2, cnpj: 1, competence: 1, value: 0, barcode: 0 }, 'barcode'),
    ).toBe('barcode')
    expect(
      roleForNewAnchor(4, { identity: 2, cnpj: 1, competence: 1, value: 1, barcode: 0 }, 'value'),
    ).toBeNull()
    expect(
      roleForNewAnchor(4, { identity: 2, cnpj: 1, competence: 1, value: 1, barcode: 0 }, 'barcode'),
    ).toBe('barcode')
    expect(
      roleForNewAnchor(4, { identity: 2, cnpj: 1, competence: 1, value: 1, barcode: 1 }, 'barcode'),
    ).toBeNull()
    // Etapa 3 é faturamento: aceita várias marcações de receita.
    expect(
      roleForNewAnchor(3, { identity: 2, cnpj: 1, competence: 1, value: 0, barcode: 0 }, 'value'),
    ).toBe('revenue')
    expect(
      roleForNewAnchor(
        3,
        { identity: 2, cnpj: 1, competence: 1, value: 0, barcode: 0, revenue: 4 },
        'value',
      ),
    ).toBe('revenue')
  })

  it('etapa de faturamento não exige nada com a coleta desligada', () => {
    expect(revenueCollectionIssues(false, 0)).toEqual([])
    expect(revenueCollectionIssues(true, 0)).toHaveLength(1)
    expect(revenueCollectionIssues(true, 1)).toEqual([])
  })

  it('confere razão social com normalização apenas de acentos, caixa e pontuação', () => {
    expect(clientLegalNameMatches('ACME COMÉRCIO LTDA.', 'Acme Comercio Ltda')).toBe(true)
    expect(clientLegalNameMatches('Razão Social: ACME COMÉRCIO LTDA.', 'Acme Comercio Ltda')).toBe(
      true,
    )
    expect(clientLegalNameMatches('ACME COMERCIO', 'ACME COMERCIO LTDA')).toBe(false)
    expect(clientLegalNameMatches('', 'ACME COMERCIO LTDA')).toBe(false)
  })

  it('permite a razão social opcional, mas limita o molde a uma âncora', () => {
    const cnpj = anchor({ fieldName: 'cnpj_cliente', type: 'partner' })
    const legalName = anchor({ fieldName: 'razao_social_cliente', type: 'clientName' })
    expect(validateWizard([cnpj, legalName]).step2).toEqual([])
    expect(
      validateWizard([cnpj, legalName, { ...legalName, fieldName: 'nome_legal_2' }]).step2,
    ).toContain('Use no máximo 1 campo de razão social.')
    expect(normalizeWizardAnchors([legalName])[0]?.strategy).toBe('region-text')
  })

  it('só reconhece o molde quando todos os campos de identidade foram lidos', () => {
    const identity1 = anchor({ fieldName: 'campo_1', type: 'documentType' })
    const identity2 = anchor({ fieldName: 'campo_2', type: 'documentType' })
    expect(
      scoreTemplateIdentity(
        [identity1, identity2],
        [hit('campo_1', 'Certidão de ISS'), hit('campo_2', 'Município de Fortaleza')],
      ),
    ).toBe(85)
    expect(scoreTemplateIdentity([identity1, identity2], [hit('campo_1', 'Certidão de ISS')])).toBe(
      null,
    )
    // Campo configurado como variável pode ter confiança baixa e ainda conta;
    // o valor precisa existir e a leitura não pode ser zero.
    expect(scoreTemplateIdentity([identity1], [hit('campo_1', 'Texto variável', 40)])).toBe(40)
    expect(scoreTemplateIdentity([identity1], [hit('campo_1', '', 0)])).toBeNull()
    expect(scoreTemplateIdentity([], [])).toBeNull()
  })

  it('fixo/variável viaja em confidence sem migração', () => {
    expect(variabilityOf('high')).toBe('fixed')
    expect(variabilityOf('low')).toBe('variable')
    expect(variabilityOf('medium')).toBe('unset')
    expect(confidenceOf('fixed')).toBe('high')
    expect(confidenceOf('variable')).toBe('low')
    expect(defaultFieldName('cnpj')).toBe('cnpj_cliente')
  })

  it('lê a região marcada inteira para todos os papéis', () => {
    expect(extractionStrategyForRole('identity')).toBe('region-text')
    expect(extractionStrategyForRole('cnpj')).toBe('region-text')
    expect(extractionStrategyForRole('competence')).toBe('region-text')
    expect(extractionStrategyForRole('value')).toBe('region-text')
    expect(extractionStrategyForRole('barcode')).toBe('region-text')
  })
})

describe('robot-wizard: CNPJ', () => {
  it('valida dígito verificador e rejeita sequência', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true)
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false)
    expect(isValidCnpj('00000000000000')).toBe(false)
    expect(onlyDigits('a1b2')).toBe('12')
    expect(extractUniqueCnpj('CNPJ: 11.222.333/0001-81')).toBe('11222333000181')
    expect(extractUniqueCnpj('CNPJ: 11.222.333/0001-81 Inscrição 123')).toBe('11222333000181')
    expect(extractUniqueCnpj('11.222.333/0001-81 e 12.345.678/0001-95')).toBeNull()
  })
})

describe('robot-wizard: competência (o que importa é o mês)', () => {
  it('lê JAN/AAAA', () => {
    expect(parseCompetenceWizard('JAN/2026')).toBe('2026-01')
    expect(parseCompetenceWizard('dez-2025')).toBe('2025-12')
    expect(parseCompetenceWizard('Novembro de 2026')).toBe('2026-11')
  })

  it('lê MM/AAAA numérico', () => {
    expect(parseCompetenceWizard('01/2026')).toBe('2026-01')
    expect(parseCompetenceWizard('12.2025')).toBe('2025-12')
  })

  it('intervalo usa o mês inicial', () => {
    expect(parseCompetenceWizard('01.01.2026 a 31.01.2026')).toBe('2026-01')
    expect(parseCompetenceWizard('01/02/2026 - 28/02/2026')).toBe('2026-02')
  })

  it('rejeita mês impossível', () => {
    expect(parseCompetenceWizard('13/2026')).toBeNull()
    expect(parseCompetenceWizard('sem data')).toBeNull()
  })

  it('presets cobrem os 3 formatos pedidos', () => {
    expect(COMPETENCE_PRESETS.map((preset) => preset.id)).toEqual(['abbr', 'numeric', 'range'])
  })
})

describe('robot-wizard: validação por etapa', () => {
  const identity = anchor({ fieldName: 'tipo_guia', type: 'documentType' })
  const cnpj = anchor({ fieldName: 'cnpj_cliente', type: 'partner' })
  const competence = anchor({ fieldName: 'competencia', type: 'competence' })
  const value = anchor({ fieldName: 'valor_guia', type: 'value' })
  const barcode = anchor({ fieldName: 'codigo_barras', type: 'protocol' })

  it('etapas 1–3 pedem os campos mínimos; etapa 4 (finalização) nunca bloqueia', () => {
    const empty = validateWizard([])
    expect(empty.step1.length).toBeGreaterThan(0)
    expect(empty.step2.length).toBeGreaterThan(0)
    expect(empty.step3.length).toBeGreaterThan(0)
    expect(empty.step4).toEqual([])
  })

  it('limita identidade a 3', () => {
    const many = validateWizard([
      identity,
      anchor({ fieldName: 'tipo_2', type: 'documentType' }),
      anchor({ fieldName: 'tipo_3', type: 'documentType' }),
      anchor({ fieldName: 'tipo_4', type: 'documentType' }),
      cnpj,
      competence,
    ])
    expect(many.step1.join(' ')).toMatch(/até 3/)
  })

  it('identidade + CNPJ + competência concluem; valor/barras são opcionais', () => {
    expect(validateWizard([identity, cnpj, competence])).toEqual({
      step1: [],
      step2: [],
      step3: [],
      step4: [],
    })
    expect(validateWizard([identity, cnpj, competence, value, barcode]).step4).toEqual([])
  })
})

describe('migração v17 (molde ↔ obrigação)', () => {
  it('é aditiva: só ADD COLUMN + índice, sem DROP nem reescrita', () => {
    const v17 = MIGRATIONS.find((migration) => migration.version === 17)
    expect(v17).toBeDefined()
    expect(v17!.sql).toMatch(/ALTER TABLE document_templates ADD COLUMN obligation_id/i)
    expect(v17!.sql).toMatch(/CREATE INDEX IF NOT EXISTS doc_templates_obligation_idx/i)
    expect(v17!.sql).not.toMatch(/\bDROP\b/i)
  })
})

describe('migração v18 (source visual e arquivamento de moldes)', () => {
  it('adiciona source/active e deixa nomes livres após arquivamento', () => {
    const v18 = MIGRATIONS.find((migration) => migration.version === 18)
    expect(v18).toBeDefined()
    expect(v18!.sql).toMatch(/ADD COLUMN active INTEGER NOT NULL DEFAULT 1/i)
    expect(v18!.sql).toMatch(/ADD COLUMN visual_source_path TEXT/i)
    expect(v18!.sql).toMatch(/ADD COLUMN visual_source_name TEXT/i)
    expect(v18!.sql).toMatch(/DROP INDEX IF EXISTS doc_templates_name_version_unique/i)
    expect(v18!.sql).toMatch(/WHERE active = 1/i)
  })
})
