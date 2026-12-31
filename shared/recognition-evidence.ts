/**
 * Contrato único de evidência do reconhecimento de documentos.
 *
 * A confiança deixa de ser um número heurístico e passa a ser um certificado:
 * um nível ordinal (N0–N4) derivado de provas independentes, cada uma com
 * estado explícito. `n/a` (não aplicável ao molde) nunca se confunde com
 * `unknown` (aplicável, mas não lido). O número/probabilidade é derivado na
 * leitura e só existe depois da calibração.
 *
 * Puro: usado no renderer, no Main e nos testes.
 */

/** Sobe quando a semântica das provas mudar; entra na chave de caches e no histórico. */
export const RECOGNITION_ENGINE_VERSION = 'recognition-2026-12-1'

export const PROOF_IDS = [
  'layout-signature',
  'identity-anchors',
  'cnpj-valid',
  'cnpj-client',
  'client-name',
  'competence-parsed',
  'competence-range',
  'obligation-active',
  'protocol-official',
  'no-duplicate',
] as const

export type ProofId = (typeof PROOF_IDS)[number]

/** `n/a` = o molde não configura a prova; `unknown` = aplicável e não verificada. */
export type ProofState = 'pass' | 'fail' | 'unknown' | 'n/a'

export type RecognitionEvidenceStatus = 'verificado' | 'auto' | 'review' | 'rejected'

export interface RecognitionEvidence {
  /** 0 = sem layout; 4 = todas as provas aplicáveis passaram. */
  nivel: 0 | 1 | 2 | 3 | 4
  status: RecognitionEvidenceStatus
  provas: Partial<Record<ProofId, ProofState>>
  /** Provas aplicáveis a ESTE molde/contexto: o denominador é variável. */
  applicable: ProofId[]
  reasons: string[]
  templateId: string | null
  engineVersion: string
}

export const PROOF_LABELS: Record<ProofId, string> = {
  'layout-signature': 'Assinatura do layout',
  'identity-anchors': 'Âncoras de identidade',
  'cnpj-valid': 'CNPJ válido',
  'cnpj-client': 'CNPJ do cliente',
  'client-name': 'Razão social',
  'competence-parsed': 'Competência lida',
  'competence-range': 'Competência na faixa',
  'obligation-active': 'Obrigação ativa',
  'protocol-official': 'Protocolo oficial',
  'no-duplicate': 'Sem duplicidade',
}

export const PROOF_STATE_LABELS: Record<ProofState, string> = {
  pass: 'OK',
  fail: 'Falhou',
  unknown: 'Não verificado',
  'n/a': 'N/A',
}

/** Conta provas efetivamente aplicáveis: passes e total. */
export function proofCounts(evidence: Pick<RecognitionEvidence, 'provas' | 'applicable'>): {
  passed: number
  applicable: number
} {
  let passed = 0
  let applicable = 0
  for (const id of evidence.applicable) {
    const state = evidence.provas[id]
    if (state === 'n/a') continue
    applicable += 1
    if (state === 'pass') passed += 1
  }
  return { passed, applicable }
}

/** "5/5 provas" com denominador variável; nunca fixa 7/7. */
export function evidenceCountLabel(evidence: RecognitionEvidence): string {
  const { passed, applicable } = proofCounts(evidence)
  return `${passed}/${applicable} provas`
}

/**
 * Nível ordinal:
 * - N1: identidade lida;
 * - N2: cliente resolvido pelo CNPJ;
 * - N3: obrigação e competência resolvidas;
 * - N4: todas as provas aplicáveis passaram.
 */
export function evidenceLevel(
  provas: Partial<Record<ProofId, ProofState>>,
  applicable: ProofId[],
): 0 | 1 | 2 | 3 | 4 {
  // `n/a` = prova explicitamente não configurada no molde; nunca barra a
  // progressão. Ausência de valor (prova não coletada) barra como `unknown`.
  const blocks = (id: ProofId): boolean => {
    const state = provas[id]
    return state !== 'pass' && state !== 'n/a'
  }
  if (blocks('identity-anchors')) return 0
  if (blocks('cnpj-client')) return 1
  if (blocks('obligation-active') || blocks('competence-parsed')) return 2
  let level: 0 | 1 | 2 | 3 | 4 = 3
  const allPassed = applicable.every((id) => {
    const state = provas[id]
    return state === 'pass' || state === 'n/a'
  })
  if (allPassed) level = 4
  return level
}

/** Monta a evidência com nível/status derivados (nunca aceita nível do chamador). */
export function buildRecognitionEvidence(input: {
  templateId: string | null
  provas: Partial<Record<ProofId, ProofState>>
  applicable: ProofId[]
  reasons?: string[]
  engineVersion?: string
}): RecognitionEvidence {
  const nivel = evidenceLevel(input.provas, input.applicable)
  return {
    nivel,
    status: nivel === 0 ? 'rejected' : nivel === 4 ? 'verificado' : 'review',
    provas: input.provas,
    applicable: input.applicable,
    reasons: input.reasons ?? [],
    templateId: input.templateId,
    engineVersion: input.engineVersion ?? RECOGNITION_ENGINE_VERSION,
  }
}

/** Promove para `auto` só com selo verificado; `auto` é aceite sem revisão. */
export function withAutoStatus(
  evidence: RecognitionEvidence,
  eligible: boolean,
): RecognitionEvidence {
  return eligible && evidence.status === 'verificado' ? { ...evidence, status: 'auto' } : evidence
}

/** Competência `AAAA-MM` dentro de [1990-01, mês atual]. */
export function competenceInRange(
  competence: string | null | undefined,
  now: { year: number; monthIndex0: number } = {
    year: new Date().getFullYear(),
    monthIndex0: new Date().getMonth(),
  },
): boolean {
  if (!competence || !/^\d{4}-\d{2}$/.test(competence)) return false
  const year = Number(competence.slice(0, 4))
  const month = Number(competence.slice(5, 7))
  if (month < 1 || month > 12) return false
  const value = year * 12 + (month - 1)
  const min = 1990 * 12
  const max = now.year * 12 + now.monthIndex0
  return value >= min && value <= max
}

export function isRecognitionEvidence(value: unknown): value is RecognitionEvidence {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    typeof record.nivel === 'number' &&
    record.nivel >= 0 &&
    record.nivel <= 4 &&
    typeof record.status === 'string' &&
    Array.isArray(record.applicable) &&
    typeof record.provas === 'object' &&
    record.provas !== null
  )
}
