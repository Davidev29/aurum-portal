import type { AnchorHit, DocumentAnchor, DocumentTemplate } from '@shared/types'
import { onlyDigits } from '@shared/client-identity'
import {
  buildRecognitionEvidence,
  competenceInRange,
  type ProofId,
  type ProofState,
  type RecognitionEvidence,
} from '@shared/recognition-evidence'
import {
  clientLegalNameMatches,
  extractUniqueCnpj,
  formatCnpj,
  IDENTITY_MAX,
  parseCompetenceWizard,
  roleOfAnchor,
} from './robot-wizard'

/**
 * Orquestrador de reconhecimento de documentos da conferência.
 *
 * Fluxo (agéntico, em etapas explícitas):
 *  1. PLANEJAR  — só entram moldes ativos com ao menos 1 identidade e sem
 *                 identificadores duplicados (CNPJ, competência, razão social).
 *  2. SONdar    — extrai as âncoras de TODOS os layouts em poucas chamadas,
 *                 agrupando layouts idênticos (layoutSignature) e usando nomes
 *                 sintéticos que são remapeados de volta ao molde de origem.
 *  3. AVALIAR   — cada molde recebe uma nota de evidência (identidade lida,
 *                 CNPJ válido, CNPJ de cliente ativo, razão social, competência,
 *                 obrigação ativa, especificidade e confiança média).
 *  4. DECIDIR   — sem layout, ambíguo ou reconhecido; o cliente é resolvido por
 *                 CNPJ (encontrado / desconhecido / ambíguo) e a obrigação vem
 *                 do molde. Vários layouts da MESMA obrigação nunca viram
 *                 ambiguidade: é o mesmo destino.
 *
 * Puro e testável: a extração é injetada (`extract`), sem IPC direto.
 */

export interface RecognitionClient {
  id: string
  name: string
  document: string
  status?: string
}

export interface RecognitionObligation {
  id: string
  sigla?: string
  name?: string
  active?: boolean
}

export interface ExtractPreviewFn {
  (input: { stagingPath: string; anchors: DocumentAnchor[] }): Promise<{
    values: AnchorHit[]
    confidence: number
  }>
}

export interface RecognitionProgress {
  phase: 'probe' | 'score'
  current: number
  total: number
}

export interface RecognizeDocumentInput {
  stagingPath: string
  templates: DocumentTemplate[]
  clients: RecognitionClient[]
  obligations: RecognitionObligation[]
  extract: ExtractPreviewFn
  /** Limite do contrato IPC de âncoras por chamada (anchorsSchema máx. 200). */
  maxAnchorsPerProbe?: number
  onProgress?: (progress: RecognitionProgress) => void
  isCancelled?: () => boolean
  /** Ano de referência para interpretar competência (testes). */
  nowYear?: number
}

export interface TemplateEvaluation {
  template: DocumentTemplate
  hits: AnchorHit[]
  /** Média de confiança das âncoras de identidade quando todas foram lidas. */
  identityScore: number
  identityRead: boolean
  identityAnchors: number
  identityReadCount: number
  rawCnpj: string | null
  extractedCnpj: string | null
  clientMatches: RecognitionClient[]
  clientNameValue: string | null
  clientNameMatchesClient: boolean | null
  competence: string | null
  obligation: RecognitionObligation | null
  anchorsRead: number
  anchorsTotal: number
  missingAnchorFields: string[]
  averageConfidence: number
  /** Nota de evidência (inteiro, comparável). */
  score: number
  /** Score normalizado 0..1 para telemetria; ordinal, nunca probabilidade. */
  normalizedScore: number
}

export type ClientUnknownReason = 'no-clients' | 'cnpj-unread' | 'cnpj-invalid' | 'not-registered'

export type ClientResolution =
  | { kind: 'found'; client: RecognitionClient }
  | { kind: 'unknown'; cnpj: string | null; reason: ClientUnknownReason }
  | { kind: 'ambiguous'; cnpj: string; clients: RecognitionClient[] }

export type RecognitionOutcome =
  | { kind: 'no-templates' }
  | { kind: 'no-layout'; evaluated: number; bestPartial: TemplateEvaluation | null }
  | { kind: 'ambiguous-layout'; candidates: TemplateEvaluation[] }
  | {
      kind: 'layout-matched'
      best: TemplateEvaluation
      client: ClientResolution
      obligationId: string | null
      competence: string | null
      /** 0..100, calibrável para exibição (não é a confiança de protocolo). */
      confidence: number
      /** Certificado de provas: nível ordinal, denominador variável e motivos. */
      evidence: RecognitionEvidence
      clientNameVerified: boolean | undefined
      /** O que falta depois do layout: cliente, obrigação, competência. */
      gap: 'client' | 'obligation' | 'competence' | null
    }
  | { kind: 'cancelled' }

/** Teto do score bruto para normalização (ordinal, não probabilidade). */
export const RECOGNITION_SCORE_CEILING = 2400

export interface TemplateStructure {
  candidate: boolean
  reason?: string
}

/** Regras estruturais mínimas para um molde participar do reconhecimento. */
export function templateStructure(template: DocumentTemplate): TemplateStructure {
  if (!template.active) return { candidate: false, reason: 'molde inativo' }
  const anchors = template.anchors
  if (anchors.length === 0) return { candidate: false, reason: 'sem âncoras' }
  const identity = anchors.filter((anchor) => roleOfAnchor(anchor) === 'identity')
  if (identity.length === 0) return { candidate: false, reason: 'sem âncora de identidade' }
  if (identity.length > IDENTITY_MAX) {
    return { candidate: false, reason: 'identidade acima do máximo permitido' }
  }
  // CNPJ/competência ausentes NÃO descartam o layout: ele ainda pode ser o
  // documento certo e a linha mostra "Cliente não identificado" ou
  // "Competência não identificada" em vez de "Não parametrizado".
  if (anchors.filter((anchor) => roleOfAnchor(anchor) === 'cnpj').length > 1) {
    return { candidate: false, reason: 'mais de um CNPJ' }
  }
  if (anchors.filter((anchor) => roleOfAnchor(anchor) === 'competence').length > 1) {
    return { candidate: false, reason: 'mais de uma competência' }
  }
  if (anchors.filter((anchor) => roleOfAnchor(anchor) === 'clientName').length > 1) {
    return { candidate: false, reason: 'mais de uma razão social' }
  }
  return { candidate: true }
}

function average(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function weightedAverage(values: number[], weights: number[]): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0)
  if (total <= 0) return average(values)
  return values.reduce((sum, value, index) => sum + value * (weights[index] ?? 1), 0) / total
}

/** Chave de raridade: texto da âncora quando existe, senão o nome do campo. */
export function anchorRarityKey(anchor: Pick<DocumentAnchor, 'fieldName' | 'anchorText'>): string {
  return (anchor.anchorText ?? anchor.fieldName).trim().toLowerCase()
}

/**
 * Peso IDF suave por âncora a partir do corpus de moldes: uma âncora presente em
 * todos os moldes vale ~1; uma exclusiva vale mais. Só nomes/estrutura entram na
 * conta — nunca valores lidos do documento.
 */
export function templateAnchorRarity(templates: DocumentTemplate[]): Map<string, number> {
  const documentFrequency = new Map<string, number>()
  for (const template of templates) {
    for (const anchor of template.anchors) {
      const key = anchorRarityKey(anchor)
      documentFrequency.set(key, (documentFrequency.get(key) ?? 0) + 1)
    }
  }
  const total = Math.max(1, templates.length)
  const weights = new Map<string, number>()
  for (const [key, count] of documentFrequency) {
    weights.set(key, 1 + Math.log(1 + total / (1 + count)))
  }
  return weights
}

function rarityWeight(anchor: DocumentAnchor, weights: Map<string, number>): number {
  return weights.get(anchorRarityKey(anchor)) ?? 1
}

function emptyHit(anchor: DocumentAnchor): AnchorHit {
  return {
    fieldName: anchor.fieldName,
    value: '',
    confidence: 0,
    method: anchor.strategy,
    bbox: anchor.bbox,
    strategy: anchor.strategy,
  }
}

function hitFor(
  template: DocumentTemplate,
  hits: AnchorHit[],
  role: string,
): AnchorHit | undefined {
  const anchor = template.anchors.find((item) => roleOfAnchor(item) === role)
  return anchor ? hits.find((hit) => hit.fieldName === anchor.fieldName) : undefined
}

/** Avalia um molde já extraído. Nunca lança: campo ausente vira evidência negativa. */
export function evaluateTemplate(
  template: DocumentTemplate,
  hits: AnchorHit[],
  clients: RecognitionClient[],
  obligations: RecognitionObligation[],
  nowYear = new Date().getFullYear(),
  rarity: Map<string, number> = new Map(),
): TemplateEvaluation {
  const identityAnchors = template.anchors.filter((anchor) => roleOfAnchor(anchor) === 'identity')
  const identityHits = identityAnchors.map((anchor) =>
    hits.find((hit) => hit.fieldName === anchor.fieldName),
  )
  const identityWeights = identityAnchors.map((anchor) => rarityWeight(anchor, rarity))
  const identityReadCount = identityHits.filter(
    (hit) => Boolean(hit?.value.trim()) && (hit?.confidence ?? 0) > 0,
  ).length
  const identityRead = identityAnchors.length > 0 && identityReadCount === identityAnchors.length
  const identityScore = identityRead
    ? Math.round(
        weightedAverage(
          identityHits.map((hit) => hit?.confidence ?? 0),
          identityWeights,
        ),
      )
    : 0
  const identityTotalWeight = identityWeights.reduce((sum, weight) => sum + weight, 0)
  const identityReadWeight = identityAnchors.reduce((sum, _anchor, index) => {
    const hit = identityHits[index]
    return Boolean(hit?.value.trim()) && (hit?.confidence ?? 0) > 0
      ? sum + (identityWeights[index] ?? 1)
      : sum
  }, 0)
  const identityCoverage = identityTotalWeight > 0 ? identityReadWeight / identityTotalWeight : 0

  const cnpjHit = hitFor(template, hits, 'cnpj')
  const rawCnpj = cnpjHit?.value.trim() || null
  const extractedCnpj = rawCnpj ? extractUniqueCnpj(rawCnpj) : null
  const clientMatches = extractedCnpj
    ? clients.filter(
        (client) =>
          (client.status ?? 'active') === 'active' && onlyDigits(client.document) === extractedCnpj,
      )
    : []

  const clientNameHit = hitFor(template, hits, 'clientName')
  const clientNameValue = clientNameHit?.value.trim() || null
  const clientNameMatchesClient =
    clientNameValue && clientMatches.length === 1
      ? clientLegalNameMatches(clientNameValue, clientMatches[0]!.name)
      : null

  const competenceHit = hitFor(template, hits, 'competence')
  const competence = competenceHit ? parseCompetenceWizard(competenceHit.value, nowYear) : null

  const obligation = template.obligationId
    ? (obligations.find((item) => item.id === template.obligationId && (item.active ?? true)) ??
      null)
    : null

  const anchorsRead = template.anchors.filter((anchor) =>
    hits.some((hit) => hit.fieldName === anchor.fieldName && hit.value.trim().length > 0),
  ).length
  const missingAnchorFields = template.anchors
    .filter(
      (anchor) =>
        !hits.some((hit) => hit.fieldName === anchor.fieldName && hit.value.trim().length > 0),
    )
    .map((anchor) => anchor.fieldName)
  const averageConfidence = Math.round(average(hits.map((hit) => hit.confidence)))

  // Evidência dominada pela identidade; CNPJ/cliente desempatam layouts
  // parecidos. Especificidade (mais âncoras de identidade) evita que um molde
  // genérico vença um layout completo por acaso.
  const score =
    (identityRead ? 1000 + identityScore * 4 : Math.round(identityCoverage * 100)) +
    identityAnchors.length * 25 +
    (extractedCnpj ? 120 : 0) +
    (clientMatches.length === 1 ? 240 : 0) +
    (clientNameValue ? 30 : 0) +
    (clientNameMatchesClient ? 90 : 0) +
    (competence ? 80 : 0) +
    (obligation ? 40 : 0) +
    Math.min(anchorsRead, 8) * 5 +
    Math.round(averageConfidence / 4)
  const normalizedScore = Math.min(1, Math.max(0, score / RECOGNITION_SCORE_CEILING))

  return {
    template,
    hits,
    identityScore,
    identityRead,
    identityAnchors: identityAnchors.length,
    identityReadCount,
    rawCnpj,
    extractedCnpj,
    clientMatches,
    clientNameValue,
    clientNameMatchesClient,
    competence,
    obligation,
    anchorsRead,
    anchorsTotal: template.anchors.length,
    missingAnchorFields,
    averageConfidence,
    score,
    normalizedScore,
  }
}

function sameTarget(a: TemplateEvaluation, b: TemplateEvaluation): boolean {
  // Destino só é "o mesmo" quando ambos foram resolvidos; dois valores nulos
  // (obrigação inativa, cliente ambíguo/desconhecido) NÃO são o mesmo destino.
  const obligationA = a.obligation?.id ?? null
  const obligationB = b.obligation?.id ?? null
  if (!obligationA || obligationA !== obligationB) return false
  const clientA = a.clientMatches.length === 1 ? a.clientMatches[0]!.id : null
  const clientB = b.clientMatches.length === 1 ? b.clientMatches[0]!.id : null
  if (!clientA || clientA !== clientB) return false
  return Boolean(a.extractedCnpj && a.extractedCnpj === b.extractedCnpj)
}

function resolveClient(best: TemplateEvaluation, clients: RecognitionClient[]): ClientResolution {
  if (best.extractedCnpj) {
    if (best.clientMatches.length === 1) {
      return { kind: 'found', client: best.clientMatches[0]! }
    }
    if (best.clientMatches.length > 1) {
      return { kind: 'ambiguous', cnpj: best.extractedCnpj, clients: best.clientMatches }
    }
    return {
      kind: 'unknown',
      cnpj: best.extractedCnpj,
      reason: clients.length === 0 ? 'no-clients' : 'not-registered',
    }
  }
  const digits = best.rawCnpj ? onlyDigits(best.rawCnpj) : ''
  return {
    kind: 'unknown',
    cnpj: null,
    reason: digits.length > 0 ? 'cnpj-invalid' : 'cnpj-unread',
  }
}

/** Erros de arquivo/PDF não são transitivos: refazer por âncora só spawna workers. */
function isFatalExtractionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = String((error as { code?: unknown }).code ?? '')
  if (['ENCRYPTED_PDF', 'INVALID_PDF', 'FILE_TOO_LARGE'].includes(code)) return true
  const message = String((error as { message?: unknown }).message ?? '')
  return /PDF criptografado|Formato de arquivo não suportado|Arquivo muito curto/i.test(message)
}

/** Plausibilidade comparável entre layouts (protocolo/duplicidade são do Main). */
function evaluationLevel(evaluation: TemplateEvaluation): number {
  if (!evaluation.identityRead) return 0
  if (evaluation.clientMatches.length !== 1) return 1
  // Razão social divergente reprova a identidade do cliente.
  if (evaluation.clientNameMatchesClient === false) return 1
  if (
    !evaluation.obligation ||
    !evaluation.competence ||
    !competenceInRange(evaluation.competence)
  ) {
    return 2
  }
  return 3
}

/**
 * Provas que o renderer consegue verificar. Assinatura do layout, protocolo
 * oficial e duplicidade são verificados no Main (lá a evidência é completa).
 */
export function proofsForEvaluation(
  evaluation: TemplateEvaluation,
  client: ClientResolution,
): {
  provas: Partial<Record<ProofId, ProofState>>
  applicable: ProofId[]
  reasons: string[]
} {
  const template = evaluation.template
  const provas: Partial<Record<ProofId, ProofState>> = {}
  const applicable: ProofId[] = ['identity-anchors', 'obligation-active']
  const reasons: string[] = []

  provas['identity-anchors'] = evaluation.identityRead ? 'pass' : 'fail'
  if (!evaluation.identityRead) reasons.push('Âncoras de identidade não foram todas lidas.')

  provas['obligation-active'] = evaluation.obligation ? 'pass' : 'fail'
  if (!evaluation.obligation) reasons.push('Molde sem obrigação ativa vinculada.')

  const hasCnpj = template.anchors.some((anchor) => roleOfAnchor(anchor) === 'cnpj')
  if (hasCnpj) {
    applicable.push('cnpj-valid', 'cnpj-client')
    provas['cnpj-valid'] = evaluation.extractedCnpj ? 'pass' : 'fail'
    if (!evaluation.extractedCnpj) reasons.push('CNPJ não lido, inválido ou com mais de um valor.')
    provas['cnpj-client'] = client.kind === 'found' ? 'pass' : 'fail'
    if (client.kind === 'ambiguous') reasons.push('Mais de um cliente ativo usa o CNPJ lido.')
    else if (client.kind === 'unknown')
      reasons.push(
        client.reason === 'no-clients'
          ? 'Nenhum cliente cadastrado para o CNPJ lido.'
          : 'CNPJ lido não corresponde a cliente ativo.',
      )
  } else {
    provas['cnpj-valid'] = 'n/a'
    provas['cnpj-client'] = 'n/a'
  }

  const hasName = template.anchors.some((anchor) => roleOfAnchor(anchor) === 'clientName')
  if (hasName) {
    applicable.push('client-name')
    provas['client-name'] =
      evaluation.clientNameMatchesClient === true
        ? 'pass'
        : evaluation.clientNameMatchesClient === false
          ? 'fail'
          : 'unknown'
    if (evaluation.clientNameMatchesClient === false)
      reasons.push('Razão social lida diverge do cadastro do cliente.')
    else if (evaluation.clientNameMatchesClient === null)
      reasons.push('Razão social não verificada.')
  } else {
    provas['client-name'] = 'n/a'
  }

  const hasCompetence = template.anchors.some((anchor) => roleOfAnchor(anchor) === 'competence')
  if (hasCompetence) {
    applicable.push('competence-parsed')
    provas['competence-parsed'] = evaluation.competence ? 'pass' : 'fail'
    if (!evaluation.competence) reasons.push('Competência não reconhecida.')
    if (evaluation.competence) {
      applicable.push('competence-range')
      const inRange = competenceInRange(evaluation.competence)
      provas['competence-range'] = inRange ? 'pass' : 'fail'
      if (!inRange) reasons.push('Competência fora da faixa (1990-01 até o mês atual).')
    } else {
      provas['competence-range'] = 'n/a'
    }
  } else {
    provas['competence-parsed'] = 'n/a'
    provas['competence-range'] = 'n/a'
  }

  return { provas, applicable, reasons }
}

/**
 * Executa as quatro etapas e devolve a decisão estruturada.
 * A extração é injetada para permitir testes sem PDF/IPC.
 */
export async function recognizeDocument(
  input: RecognizeDocumentInput,
): Promise<RecognitionOutcome> {
  const candidates = input.templates.filter((template) => templateStructure(template).candidate)
  if (input.templates.length === 0) return { kind: 'no-templates' }
  if (candidates.length === 0) return { kind: 'no-layout', evaluated: 0, bestPartial: null }

  // Layouts idênticos (mesma assinatura) extraem uma vez só.
  const groups: Array<{ anchors: DocumentAnchor[]; templates: DocumentTemplate[] }> = []
  const groupBySignature = new Map<string, number>()
  for (const template of candidates) {
    const signature = template.layoutSignature || JSON.stringify(template.anchors)
    const existing = groupBySignature.get(signature)
    if (existing !== undefined) groups[existing]!.templates.push(template)
    else {
      groupBySignature.set(signature, groups.length)
      groups.push({ anchors: template.anchors, templates: [template] })
    }
  }

  const maxAnchors = Math.max(1, input.maxAnchorsPerProbe ?? 160)
  const entries: Array<{
    group: number
    index: number
    synthetic: string
    anchor: DocumentAnchor
  }> = []
  groups.forEach((group, groupIndex) => {
    group.anchors.forEach((anchor, index) => {
      entries.push({ group: groupIndex, index, synthetic: `p${groupIndex}_${index}`, anchor })
    })
  })
  const chunks: (typeof entries)[] = []
  for (let start = 0; start < entries.length; start += maxAnchors) {
    chunks.push(entries.slice(start, start + maxAnchors))
  }
  const hitsByGroup = groups.map((group) => group.anchors.map((anchor) => emptyHit(anchor)))

  for (const [chunkIndex, chunk] of chunks.entries()) {
    if (input.isCancelled?.()) return { kind: 'cancelled' }
    input.onProgress?.({ phase: 'probe', current: chunkIndex + 1, total: chunks.length })
    try {
      const result = await input.extract({
        stagingPath: input.stagingPath,
        anchors: chunk.map((entry) => ({ ...entry.anchor, fieldName: entry.synthetic })),
      })
      const byName = new Map(result.values.map((hit) => [hit.fieldName, hit]))
      for (const entry of chunk) {
        const hit = byName.get(entry.synthetic)
        if (hit)
          hitsByGroup[entry.group]![entry.index] = { ...hit, fieldName: entry.anchor.fieldName }
      }
    } catch (error) {
      if (isFatalExtractionError(error)) throw error
      // Um lote falhou: refaz só os grupos afetados, âncora a âncora se preciso.
      const failedGroups = new Set(chunk.map((entry) => entry.group))
      for (const groupIndex of failedGroups) {
        if (input.isCancelled?.()) return { kind: 'cancelled' }
        const group = groups[groupIndex]!
        try {
          const result = await input.extract({
            stagingPath: input.stagingPath,
            anchors: group.anchors,
          })
          const byName = new Map(result.values.map((hit) => [hit.fieldName, hit]))
          group.anchors.forEach((anchor, index) => {
            hitsByGroup[groupIndex]![index] = byName.get(anchor.fieldName) ?? emptyHit(anchor)
          })
        } catch (groupError) {
          if (isFatalExtractionError(groupError)) throw groupError
          for (const [index, anchor] of group.anchors.entries()) {
            try {
              const result = await input.extract({
                stagingPath: input.stagingPath,
                anchors: [anchor],
              })
              hitsByGroup[groupIndex]![index] =
                result.values.find((hit) => hit.fieldName === anchor.fieldName) ?? emptyHit(anchor)
            } catch {
              hitsByGroup[groupIndex]![index] = emptyHit(anchor)
            }
          }
        }
      }
    }
  }

  if (input.isCancelled?.()) return { kind: 'cancelled' }
  input.onProgress?.({ phase: 'score', current: 1, total: 1 })

  const nowYear = input.nowYear ?? new Date().getFullYear()
  const rarity = templateAnchorRarity(candidates)
  const evaluations = groups.flatMap((group, groupIndex) =>
    group.templates.map((template) =>
      evaluateTemplate(
        template,
        hitsByGroup[groupIndex]!,
        input.clients,
        input.obligations,
        nowYear,
        rarity,
      ),
    ),
  )
  // O nível de evidência vem ANTES da pontuação bruta: um molde completo
  // (nível 3) não perde para um molde parcial com confiança de leitura maior.
  const levelOf = new Map(evaluations.map((entry) => [entry, evaluationLevel(entry)]))
  evaluations.sort(
    (a, b) =>
      (levelOf.get(b) ?? 0) - (levelOf.get(a) ?? 0) ||
      b.score - a.score ||
      b.anchorsRead - a.anchorsRead ||
      b.identityAnchors - a.identityAnchors ||
      a.template.name.localeCompare(b.template.name, 'pt-BR'),
  )

  const best = evaluations[0] ?? null
  if (!best || !best.identityRead) {
    const partial = evaluations.find((item) => item.identityReadCount > 0) ?? best ?? null
    return { kind: 'no-layout', evaluated: evaluations.length, bestPartial: partial }
  }

  // Regra de conflito por evidência: só compete quem atinge o MESMO nível
  // máximo e aponta para outro destino. Layouts com provas reprovadas ficam
  // em nível inferior e não contaminam a ambiguidade.
  const bestLevel = levelOf.get(best) ?? 0
  const competing = evaluations.filter(
    (entry) =>
      entry !== best && (levelOf.get(entry) ?? 0) === bestLevel && !sameTarget(entry, best),
  )
  if (competing.length > 0) {
    return { kind: 'ambiguous-layout', candidates: [best, ...competing].slice(0, 3) }
  }

  const client = resolveClient(best, input.clients)
  const obligationId = best.obligation?.id ?? null
  const competence = best.competence
  const clientNameVerified = best.template.anchors.some(
    (anchor) => roleOfAnchor(anchor) === 'clientName',
  )
    ? client.kind === 'found' && best.clientNameMatchesClient === true
    : undefined
  const gap: 'client' | 'obligation' | 'competence' | null =
    client.kind !== 'found'
      ? 'client'
      : !obligationId
        ? 'obligation'
        : !competence
          ? 'competence'
          : null
  const { provas, applicable, reasons } = proofsForEvaluation(best, client)
  const evidence = buildRecognitionEvidence({
    templateId: best.template.id,
    provas,
    applicable,
    reasons,
  })

  return {
    kind: 'layout-matched',
    best,
    client,
    obligationId,
    competence,
    confidence: best.averageConfidence,
    evidence,
    clientNameVerified,
    gap,
  }
}

/** Mensagem curta e honesta para a linha da conferência (null = sem alerta). */
export function describeRecognition(outcome: RecognitionOutcome): string | null {
  switch (outcome.kind) {
    case 'no-templates':
      return 'Nenhum molde está parametrizado no Robô.'
    case 'no-layout': {
      if (outcome.evaluated === 0) {
        return 'Nenhum molde está pronto para reconhecer: cada molde precisa de ao menos uma âncora de identidade.'
      }
      const partial = outcome.bestPartial
      if (!partial) return 'Nenhum molde reconheceu este documento.'
      const missing = partial.missingAnchorFields.slice(0, 3).join(', ')
      return `Nenhum molde reconheceu este documento. Mais próximo: “${partial.template.name}”${missing ? ` (faltou: ${missing})` : ''}.`
    }
    case 'ambiguous-layout': {
      const [first, second] = outcome.candidates
      return `Mais de um molde compatível: “${first?.template.name ?? '?'}” e “${second?.template.name ?? '?'}”. Acrescente um campo de identidade que diferencie os layouts.`
    }
    case 'layout-matched': {
      const { best, client, obligationId, competence } = outcome
      if (client.kind === 'ambiguous') {
        return `Mais de um cliente ativo usa o CNPJ ${formatCnpj(client.cnpj)}. Corrija o cadastro antes de protocolar.`
      }
      if (client.kind === 'unknown') {
        if (client.reason === 'no-clients') {
          return `Layout “${best.template.name}” reconhecido, mas nenhum cliente está cadastrado no sistema${client.cnpj ? ` (CNPJ ${formatCnpj(client.cnpj)})` : ''}.`
        }
        if (client.reason === 'not-registered') {
          return `Layout “${best.template.name}” reconhecido, mas o CNPJ ${formatCnpj(client.cnpj ?? '')} não corresponde a um cliente ativo.`
        }
        if (client.reason === 'cnpj-invalid') {
          return `Layout “${best.template.name}” reconhecido, mas o CNPJ lido é inválido ou ambíguo.`
        }
        return `Layout “${best.template.name}” reconhecido, mas o CNPJ do cliente não foi lido.`
      }
      if (!obligationId) {
        return `O molde “${best.template.name}” reconheceu o documento, mas não tem obrigação ativa vinculada.`
      }
      if (outcome.clientNameVerified === false) {
        return best.clientNameValue
          ? 'A razão social lida não confere com o cadastro associado ao CNPJ.'
          : 'A razão social não foi lida; confira a região marcada no molde.'
      }
      if (!competence) {
        return 'Cliente e obrigação identificados; faltou reconhecer a competência.'
      }
      if (outcome.evidence.status === 'review') {
        return outcome.evidence.reasons[0] ?? 'Documento requer revisão antes de protocolar.'
      }
      return null
    }
    case 'cancelled':
      return null
  }
}
