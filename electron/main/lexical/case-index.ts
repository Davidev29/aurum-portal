import { rankLexical, type LexicalDocument, type LexicalMatch } from '../../../shared/lexical'

export interface CaseRecord {
  id: string
  signature: string
  clientId: string
  obligationId: string | null
  competence: string | null
  templateId: string | null
  createdAt: string
}

/**
 * Índice de casos parecidos (F6) — apenas em memória por sessão.
 * Nunca persiste texto de documento; a assinatura é derivada de campos de
 * identidade (cliente, obrigação, competência, CNPJ). Exige aprovação de
 * privacidade/produto para uso real; desligado por padrão.
 */
export class CaseIndex {
  private cases: CaseRecord[] = []

  addCase(record: Omit<CaseRecord, 'id' | 'createdAt'> & { id?: string }): CaseRecord {
    const created: CaseRecord = {
      id: record.id ?? `case-${this.cases.length + 1}`,
      signature: record.signature,
      clientId: record.clientId,
      obligationId: record.obligationId,
      competence: record.competence,
      templateId: record.templateId,
      createdAt: new Date().toISOString(),
    }
    this.cases.push(created)
    return created
  }

  clear(): void {
    this.cases = []
  }

  size(): number {
    return this.cases.length
  }

  similar(
    signature: string,
    limit = 3,
  ): Array<{ caseId: string; score: number; matched: string[]; record: CaseRecord }> {
    if (!signature.trim() || this.cases.length === 0) return []
    const docs: LexicalDocument[] = this.cases.map((c) => ({
      id: c.id,
      name: c.id,
      fields: [{ text: c.signature, weight: 1 }],
    }))
    const ranked: LexicalMatch[] = rankLexical(signature, docs, { limit })
    return ranked.map((r) => {
      const rec = this.cases.find((c) => c.id === r.id)!
      return { caseId: r.id, score: r.score, matched: r.matched, record: rec }
    })
  }
}
