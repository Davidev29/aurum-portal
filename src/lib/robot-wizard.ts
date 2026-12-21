import type {
  AnchorConfidence,
  AnchorHit,
  AnchorStrategy,
  DocumentAnchor,
  DocumentAnchorType,
} from '@shared/types'
import { onlyDigits } from '@shared/client-identity'

export {
  clientLegalNameMatches,
  extractUniqueCnpj,
  isValidCnpj,
  onlyDigits,
} from '@shared/client-identity'

/**
 * Regras puras do wizard de parametrização do Robô (etapas 1–4).
 * Sem I/O, sem React — testável em `tests/unit/robot-wizard.test.ts`.
 */

/** Papéis do wizard. `unassigned` = marcado no documento, sem papel ainda. */
export type WizardRole =
  'identity' | 'cnpj' | 'clientName' | 'competence' | 'value' | 'barcode' | 'revenue' | 'unassigned'

export const WIZARD_ROLE_LABEL: Record<WizardRole, string> = {
  identity: 'Identidade do documento',
  cnpj: 'CNPJ do cliente',
  clientName: 'Razão social do cliente',
  competence: 'Competência',
  value: 'Valor da guia',
  barcode: 'Código de barras',
  revenue: 'Faturamento',
  unassigned: 'Sem papel',
}

export const IDENTITY_MAX = 3

export type WizardStep = 0 | 1 | 2 | 3 | 4

/** Corrige chaves duplicadas de versões antigas sem mudar geometria/papel. */
export function normalizeAnchorFieldNames(anchors: DocumentAnchor[]): DocumentAnchor[] {
  const used = new Set<string>()
  return anchors.map((anchor, index) => {
    const original = anchor.fieldName.trim() || `campo_${index + 1}`
    let fieldName = original.slice(0, 80)
    let suffix = 2
    while (used.has(fieldName)) {
      const ending = `_${suffix++}`
      fieldName = `${original.slice(0, 80 - ending.length)}${ending}`
    }
    used.add(fieldName)
    return fieldName === anchor.fieldName ? anchor : { ...anchor, fieldName }
  })
}

/** Reabre moldes antigos com estratégia coerente com o papel escolhido. */
export function normalizeWizardAnchors(
  anchors: DocumentAnchor[],
  competencePreset: CompetencePreset = 'numeric',
): DocumentAnchor[] {
  const preset = COMPETENCE_PRESETS.find((item) => item.id === competencePreset)!
  return normalizeAnchorFieldNames(anchors).map((anchor) => {
    const role = roleOfAnchor(anchor)
    if (role === 'unassigned') return anchor
    return {
      ...anchor,
      type: defaultAnchorType(role),
      strategy: extractionStrategyForRole(role),
      pattern: undefined,
      expectedFormat:
        role === 'cnpj'
          ? 'CNPJ'
          : role === 'competence'
            ? (anchor.expectedFormat ?? preset.expectedFormat)
            : undefined,
    }
  })
}

export interface WizardRoleCounts {
  identity: number
  cnpj: number
  clientName?: number
  competence: number
  value: number
  barcode: number
  revenue?: number
}

export type FinalizationTarget = 'value' | 'barcode'

/**
 * Papel atribuído a uma marcação nova no instante em que é criada.
 * A política é baseada somente na etapa atual e nos campos já registrados.
 */
export function roleForNewAnchor(
  step: WizardStep,
  counts: WizardRoleCounts,
  finalizationTarget: FinalizationTarget = 'value',
): Exclude<WizardRole, 'unassigned'> | null {
  if (step === 0) return counts.identity < IDENTITY_MAX ? 'identity' : null
  if (step === 1) {
    if (counts.cnpj === 0) return 'cnpj'
    if ((counts.clientName ?? 0) === 0) return 'clientName'
    return null
  }
  if (step === 2) return counts.competence === 0 ? 'competence' : null
  // Etapa 3: faturamento aceita VÁRIAS marcações (bloco inteiro ou mês a mês).
  if (step === 3) return 'revenue'
  return counts[finalizationTarget] === 0 ? finalizationTarget : null
}

export function wizardStepForRole(role: WizardRole): WizardStep | null {
  switch (role) {
    case 'identity':
      return 0
    case 'cnpj':
      return 1
    case 'clientName':
      return 1
    case 'competence':
      return 2
    case 'revenue':
      return 3
    case 'value':
    case 'barcode':
      return 4
    case 'unassigned':
      return null
  }
}

export function roleAvailableInStep(role: WizardRole, step: WizardStep): boolean {
  return wizardStepForRole(role) === step
}

/** Convenção de nomes — o papel sobrevive a renomeações via `type` + prefixo. */
export function defaultFieldName(role: Exclude<WizardRole, 'unassigned'>, index = 1): string {
  switch (role) {
    case 'identity':
      return `tipo_${index}`
    case 'cnpj':
      return 'cnpj_cliente'
    case 'clientName':
      return 'razao_social_cliente'
    case 'competence':
      return 'competencia'
    case 'value':
      return 'valor_guia'
    case 'barcode':
      return 'codigo_barras'
    case 'revenue':
      return `faturamento_${index}`
  }
}

export function roleOfAnchor(anchor: Pick<DocumentAnchor, 'fieldName' | 'type'>): WizardRole {
  switch (anchor.type) {
    case 'competence':
      return 'competence'
    case 'value':
      return 'value'
    case 'protocol':
      return 'barcode'
    case 'partner':
      return 'cnpj'
    case 'clientName':
      return 'clientName'
    case 'documentType':
      return 'identity'
    case 'revenue':
      return 'revenue'
    case 'free':
      // Nome nunca atribui um papel: âncoras livres são legado não resolvido.
      return 'unassigned'
  }
}

/** Match do molde exige que TODOS os campos de identidade configurados sejam lidos. */
export function scoreTemplateIdentity(anchors: DocumentAnchor[], hits: AnchorHit[]): number | null {
  const identityAnchors = anchors.filter((anchor) => roleOfAnchor(anchor) === 'identity')
  if (identityAnchors.length === 0 || identityAnchors.length > IDENTITY_MAX) return null
  const identityHits = identityAnchors.map((anchor) =>
    hits.find((hit) => hit.fieldName === anchor.fieldName),
  )
  if (identityHits.some((hit) => !hit?.value.trim() || hit.confidence <= 0)) return null
  return identityHits.reduce((sum, hit) => sum + (hit?.confidence ?? 0), 0) / identityHits.length
}

/** Fixo/variável viaja em `confidence` (sem migração): high=fixo, low=variável. */
export type Variability = 'fixed' | 'variable' | 'unset'

export function variabilityOf(confidence: AnchorConfidence): Variability {
  if (confidence === 'high') return 'fixed'
  if (confidence === 'low') return 'variable'
  return 'unset'
}

export function confidenceOf(variability: Variability): AnchorConfidence {
  if (variability === 'fixed') return 'high'
  if (variability === 'variable') return 'low'
  return 'medium'
}

export function defaultAnchorType(role: WizardRole): DocumentAnchorType {
  switch (role) {
    case 'identity':
      return 'documentType'
    case 'cnpj':
      return 'partner'
    case 'clientName':
      return 'clientName'
    case 'competence':
      return 'competence'
    case 'value':
      return 'value'
    case 'barcode':
      return 'protocol'
    case 'revenue':
      return 'revenue'
    default:
      return 'free'
  }
}

/** A seleção do usuário representa a região completa a ler. */
export function extractionStrategyForRole(
  _role: Exclude<WizardRole, 'unassigned'>,
): AnchorStrategy {
  return 'region-text'
}

/* ---------------- CNPJ ---------------- */

export function formatCnpj(digits14: string): string {
  const digits = onlyDigits(digits14)
  if (digits.length !== 14) return digits14
  return `${digits.slice(0, 2)}.${digits.slice(2, 5)}.${digits.slice(5, 8)}/${digits.slice(8, 12)}-${digits.slice(12)}`
}

/* ---------------- Competência (o que importa é o mês) ---------------- */

const MONTH_ABBR_PT: Record<string, string> = {
  jan: '01',
  janeiro: '01',
  fev: '02',
  fevereiro: '02',
  mar: '03',
  marco: '03',
  abr: '04',
  abril: '04',
  mai: '05',
  maio: '05',
  jun: '06',
  junho: '06',
  jul: '07',
  julho: '07',
  ago: '08',
  agosto: '08',
  set: '09',
  setembro: '09',
  out: '10',
  outubro: '10',
  nov: '11',
  novembro: '11',
  dez: '12',
  dezembro: '12',
}

export type CompetencePreset = 'abbr' | 'numeric' | 'range'

export const COMPETENCE_PRESETS: Array<{
  id: CompetencePreset
  label: string
  example: string
  pattern: string
  expectedFormat: string
}> = [
  {
    id: 'abbr',
    label: 'JAN/AAAA',
    example: 'JAN/2026',
    pattern: '(JAN|FEV|MAR|ABR|MAI|JUN|JUL|AGO|SET|OUT|NOV|DEZ)[./\\s-]*((?:19|20)\\d{2})',
    expectedFormat: 'MMM/AAAA',
  },
  {
    id: 'numeric',
    label: 'MM/AAAA',
    example: '01/2026',
    pattern: '\\b(0[1-9]|1[0-2])[./-]((?:19|20)\\d{2})\\b',
    expectedFormat: 'MM/AAAA',
  },
  {
    id: 'range',
    label: 'Período (vale o mês inicial)',
    example: '01.01.2026 a 31.01.2026',
    pattern: '\\b(\\d{2})[./-](\\d{2})[./-]((?:19|20)\\d{2})\\b',
    expectedFormat: 'DD.MM.AAAA a DD.MM.AAAA',
  },
]

/**
 * Normaliza textos variados para `AAAA-MM`. Intervalos usam o mês inicial.
 * Retorna `null` quando não há mês/ano plausível.
 */
export function parseCompetenceWizard(
  value: string,
  nowYear = new Date().getFullYear(),
): string | null {
  const text = value
    .trim()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
  if (!text) return null

  const abbr = text.match(/\b([a-z]{3,})[./\s-]*(?:de\s*)?((?:19|20)\d{2})\b/i)
  if (abbr) {
    const month = MONTH_ABBR_PT[abbr[1]!.toLowerCase()]
    const year = Number(abbr[2])
    if (month && year >= 1990 && year <= nowYear + 5) return `${year}-${month}`
  }

  // Intervalo "DD.MM.AAAA a DD.MM.AAAA" (ou com hífen/até): vale o mês inicial.
  const range = text.match(/(\d{1,2})[./-](\d{1,2})[./-]((?:19|20)\d{2})/)
  if (range) {
    const month = Number(range[2])
    const year = Number(range[3])
    if (month >= 1 && month <= 12 && year >= 1990 && year <= nowYear + 5) {
      return `${year}-${String(month).padStart(2, '0')}`
    }
    return null
  }

  const mmAaaa = text.match(/\b(0?[1-9]|1[0-2])[./-]?((?:19|20)\d{2})\b/)
  if (mmAaaa) {
    const month = Number(mmAaaa[1])
    const year = Number(mmAaaa[2])
    if (year >= 1990 && year <= nowYear + 5) {
      return `${year}-${String(month).padStart(2, '0')}`
    }
    return null
  }

  const aaaaMm = text.match(/\b((?:19|20)\d{2})[./-]?(0?[1-9]|1[0-2])\b/)
  if (aaaaMm) {
    const year = Number(aaaaMm[1])
    const month = Number(aaaaMm[2])
    if (year >= 1990 && year <= nowYear + 5 && month >= 1 && month <= 12) {
      return `${year}-${String(month).padStart(2, '0')}`
    }
  }

  return null
}

/* ---------------- Validação por etapa ---------------- */

export interface WizardValidation {
  step1: string[]
  step2: string[]
  step3: string[]
  step4: string[]
}

export function validateWizard(
  anchors: DocumentAnchor[],
  /** @deprecated Etapa 4 virou finalização — valor e código de barras são opcionais. */
  _isGuide?: boolean | null,
): WizardValidation {
  const byRole = new Map<WizardRole, DocumentAnchor[]>()
  for (const anchor of anchors) {
    const role = roleOfAnchor(anchor)
    const list = byRole.get(role) ?? []
    list.push(anchor)
    byRole.set(role, list)
  }
  const identity = byRole.get('identity') ?? []
  const cnpj = byRole.get('cnpj') ?? []
  const clientName = byRole.get('clientName') ?? []
  const competence = byRole.get('competence') ?? []

  const step1: string[] = []
  if (identity.length === 0) step1.push('Marque ao menos 1 campo de identidade no documento.')
  if (identity.length > IDENTITY_MAX) {
    step1.push(
      `Identidade aceita até ${IDENTITY_MAX} campos — remova ${identity.length - IDENTITY_MAX}.`,
    )
  }

  const step2: string[] = []
  if (cnpj.length === 0) step2.push('Marque o campo de CNPJ para identificar o cliente.')
  if (cnpj.length > 1) step2.push('Use apenas 1 campo de CNPJ.')
  if (clientName.length > 1) step2.push('Use no máximo 1 campo de razão social.')

  const step3: string[] = []
  if (competence.length === 0) step3.push('Marque o campo de competência.')
  if (competence.length > 1) step3.push('Use apenas 1 campo de competência.')

  // Etapa 4 é finalização: valor e código de barras são opcionais.
  const step4: string[] = []

  return { step1, step2, step3, step4 }
}

/** Regras da etapa de faturamento (vazia quando a coleta está desligada). */
export function revenueCollectionIssues(enabled: boolean, revenueAnchorCount: number): string[] {
  if (!enabled) return []
  return revenueAnchorCount === 0
    ? ['Marque no documento ao menos um bloco de faturamento (o bloco inteiro ou mês a mês).']
    : []
}
