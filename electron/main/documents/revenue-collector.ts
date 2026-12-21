import type { DocumentAnchor } from '../../../shared/types'
import type { RevenueSource } from '../../../shared/revenue-collection'
import {
  extractPaRevenue,
  parseRevenueBlocks,
  type RevenueMonth,
  type RevenueParseResult,
} from '../../../shared/revenue-declaration'
import {
  applyRevenueDeclaration,
  type ApplyRevenueDeclarationResult,
} from '../db/repositories/client-revenue'
import type { AppDatabase } from '../db/database'
import type { ExtractionAdapter } from './extract-worker-client'

export interface RevenueCollectorDeps {
  db: AppDatabase
  adapter: ExtractionAdapter
}

export interface CollectRevenueInput {
  /** Caminho relativo seguro do documento no files root. */
  stagingPath: string
  clientId: string
  obligationId?: string | null
  /**
   * Âncoras de faturamento marcadas no molde: o bloco inteiro (vários meses numa
   * região) ou uma por mês. Várias são concatenadas antes do parsing.
   */
  anchors: DocumentAnchor[]
  /** Rótulo livre informado no molde (ex.: "PGDAS-D"). */
  sourceLabel?: string | null
  /** Usado quando o rótulo está vazio (normalmente o nome do molde). */
  fallbackSourceLabel?: string | null
  /** Competência da declaração lida no documento, para destacar o mês. */
  declarationCompetence?: string | null
  documentFileId?: string | null
  documentSha256: string
  declaredAt?: string | null
}

export interface CollectRevenueResult {
  collected: boolean
  reason?: 'sem-ancoras' | 'sem-texto' | 'sem-faturamento'
  source?: RevenueSource
  sourceLabel?: string | null
  /** Mês da declaração dentro do bloco (quando a competência foi lida). */
  competenceMonth?: RevenueMonth | null
  parsed?: RevenueParseResult
  applied?: ApplyRevenueDeclarationResult
}

/**
 * Classifica a declaração em um bucket de ARMAZENAMENTO. Não é a lista da UI:
 * o operador pode rotular qualquer tipo de documento, e `source_label` guarda
 * o rótulo exato.
 */
export function classifyRevenueSource(text: string): RevenueSource {
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
  if (/\bpgdas\b|simples nacional|declaracao mensal|\brba\b/.test(normalized)) return 'pgdas'
  if (/\becf\b|escrituracao contabil fiscal|livro e\b/.test(normalized)) return 'ecf'
  return 'outros'
}

/**
 * Lê as âncoras de faturamento do documento e aplica no histórico do cliente.
 * Uma declaração pode trazer 1 ou N meses; retificações atualizam a competência
 * e guardam valor anterior + diferença. Nunca lança por conteúdo inválido.
 */
export async function collectRevenueFromDeclaration(
  deps: RevenueCollectorDeps,
  input: CollectRevenueInput,
): Promise<CollectRevenueResult> {
  if (input.anchors.length === 0) return { collected: false, reason: 'sem-ancoras' }
  const hits = await deps.adapter.extract({
    stagingPath: input.stagingPath,
    anchors: input.anchors,
  })
  const text = hits
    .map((hit) => hit.value)
    .filter((value) => value.trim().length > 0)
    .join('\n')
  if (!text.trim()) return { collected: false, reason: 'sem-texto' }

  const parsed = parseRevenueBlocks(text.split(/\r?\n/))
  const declarationCompetence = input.declarationCompetence ?? parsed.declaredCompetence
  // O mês da PA pode não estar no bloco de meses anteriores (PGDAS 2.2):
  // completa com o valor da linha RPA/Total/Receita, quando existir.
  let months: RevenueMonth[] = parsed.months
  if (
    declarationCompetence &&
    !months.some((month) => month.competence === declarationCompetence)
  ) {
    const pa = extractPaRevenue(text.split(/\r?\n/), declarationCompetence)
    if (pa)
      months = [...months, { competence: declarationCompetence, valueCentavos: pa.valueCentavos }]
  }
  if (months.length === 0) {
    return { collected: false, reason: 'sem-faturamento', parsed }
  }
  const sourceLabel = input.sourceLabel?.trim() || input.fallbackSourceLabel?.trim() || null
  const source = classifyRevenueSource(`${sourceLabel ?? ''}\n${text}`)
  const competenceMonth = declarationCompetence
    ? (months.find((month) => month.competence === declarationCompetence) ?? null)
    : null

  const applied = applyRevenueDeclaration(deps.db, {
    clientId: input.clientId,
    obligationId: input.obligationId ?? null,
    source,
    sourceLabel,
    months,
    documentFileId: input.documentFileId ?? null,
    documentSha256: input.documentSha256,
    retificadora: parsed.retificadora,
    declaredAt: input.declaredAt ?? null,
  })
  return {
    collected: applied.applied,
    source,
    sourceLabel,
    competenceMonth,
    parsed,
    applied,
  }
}
