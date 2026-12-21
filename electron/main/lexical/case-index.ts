import { rankLexical, type LexicalDocument } from '../../../shared/lexical'

export type CaseOutcome = 'accepted' | 'corrected' | 'rejected'

/**
 * Caso de reconhecimento rotulado pela decisão humana.
 *
 * Nunca guarda o corpo do documento: `layoutSignature` é o hash do layout e
 * `anchorNames` são só os rótulos das âncoras. A chave exata responde "este
 * layout, este cliente, esta competência → qual desfecho"; a similaridade por
 * nomes de âncora sugere molde para documento novo. São duas recuperações
 * diferentes — ranquear texto sobre o hash do layout seria ruído.
 */
export interface CaseRecord {
  id: string
  /** Hash do layout (nunca conteúdo do documento). */
  layoutSignature: string
  clientId: string
  obligationId: string | null
  /** Inteiro `AAAAMM`; nunca string (ordena e indexa). */
  competence: number | null
  templateId: string | null
  outcome: CaseOutcome
  /** Rótulos das âncoras do layout, nunca valores lidos do documento. */
  anchorNames: string[]
  createdAt: string
}

export interface CaseKeyInput {
  layoutSignature: string
  clientId: string
  competence: number | null
}

/** Chave exata da calibração: layout + cliente + competência. */
export function caseKey(input: CaseKeyInput): string {
  return `${input.layoutSignature}|${input.clientId}|${input.competence ?? 'sem-competencia'}`
}

/** Índice de casos parecidos (F6) — em memória por sessão, sem texto de documento. */
export class CaseIndex {
  private cases: CaseRecord[] = []

  addCase(record: Omit<CaseRecord, 'id' | 'createdAt'> & { id?: string }): CaseRecord {
    const created: CaseRecord = {
      id: record.id ?? `case-${this.cases.length + 1}`,
      layoutSignature: record.layoutSignature,
      clientId: record.clientId,
      obligationId: record.obligationId,
      competence: record.competence,
      templateId: record.templateId,
      outcome: record.outcome,
      anchorNames: record.anchorNames,
      createdAt: new Date().toISOString(),
    }
    this.cases.push(created)
    return created
  }

  /** Recuperação exata para a calibração (mesma chave, mesmo desfecho histórico). */
  exact(input: CaseKeyInput): CaseRecord[] {
    const key = caseKey(input)
    return this.cases.filter(
      (entry) =>
        caseKey({
          layoutSignature: entry.layoutSignature,
          clientId: entry.clientId,
          competence: entry.competence,
        }) === key,
    )
  }

  /** Recuperação por similaridade sobre nomes de âncora (sugestão de molde). */
  similar(
    anchorNames: string[] | string,
    limit = 3,
  ): Array<{ caseId: string; score: number; matched: string[]; record: CaseRecord }> {
    const query = Array.isArray(anchorNames) ? anchorNames.join(' ') : anchorNames
    if (!query.trim() || this.cases.length === 0) return []
    const docs: LexicalDocument[] = this.cases.map((entry) => ({
      id: entry.id,
      name: entry.id,
      fields: [{ text: entry.anchorNames.join(' '), weight: 1 }],
    }))
    const ranked = rankLexical(query, docs, { limit })
    return ranked.map((match) => {
      const record = this.cases.find((entry) => entry.id === match.id)!
      return { caseId: match.id, score: match.score, matched: match.matched, record }
    })
  }

  clear(): void {
    this.cases = []
  }

  size(): number {
    return this.cases.length
  }
}
