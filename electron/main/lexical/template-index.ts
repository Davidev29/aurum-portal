import { listTemplates } from '../db/repositories/document-templates'
import { listObligations } from '../db/repositories/obligations'
import type { AppDatabase } from '../db/database'
import type { DocumentTemplate } from '../../../shared/types'
import { rankLexical, type LexicalDocument, type LexicalMatch } from '../../../shared/lexical'
import type { PageText } from '../documents/anchor-suggestions'

export interface TemplateRankResult {
  enabled: boolean
  templates: Array<{ templateId: string; score: number; matched: string[] }>
  tookMs: number
}

export class TemplateIndex {
  private db: AppDatabase
  private cachedSignature = ''
  private templates: DocumentTemplate[] = []
  private obligationNameById = new Map<string, string>()

  constructor(db: AppDatabase) {
    this.db = db
  }

  invalidate(): void {
    this.cachedSignature = ''
  }

  private ensureFresh(): void {
    const templates = listTemplates(this.db)
    const obligations = listObligations(this.db, { active: 'all' })
    const sig = `${templates.length}|${templates
      .map((t) => t.updatedAt)
      .sort()
      .join(',')}`
    if (sig === this.cachedSignature) return
    this.templates = templates
    this.obligationNameById = new Map(
      obligations.map((o) => [o.id, `${o.sigla ?? ''} ${o.name ?? ''}`.trim()]),
    )
    this.cachedSignature = sig
  }

  /**
   * Ranqueia moldes ativos a partir do texto do documento (pages).
   * Nunca filtra a sondagem: é sugestão.
   */
  rank(
    pages: PageText[],
    timeBudgetMs = 50,
  ): Array<{ templateId: string; score: number; matched: string[] }> {
    this.ensureFresh()
    const query = pages.flatMap((p) => p.items.map((i) => i.text)).join(' ')
    if (!query.trim()) return []

    const docs: LexicalDocument[] = this.templates.map((t) => {
      const fields: { text: string; weight: number }[] = []
      // anchorText peso 3
      for (const a of t.anchors) {
        if (a.anchorText) fields.push({ text: a.anchorText, weight: 3 })
        if (a.fieldName) fields.push({ text: a.fieldName, weight: 1 })
      }
      // nome do molde peso 1
      fields.push({ text: t.name, weight: 1 })
      // obrigação peso 1
      if (t.obligationId) {
        const oname = this.obligationNameById.get(t.obligationId)
        if (oname) fields.push({ text: oname, weight: 1 })
      }
      return { id: t.id, name: t.name, fields }
    })

    const ranked: LexicalMatch[] = rankLexical(query, docs, { limit: 3, timeBudgetMs })
    return ranked.map((r) => ({ templateId: r.id, score: r.score, matched: r.matched }))
  }
}
