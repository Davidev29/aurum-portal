/**
 * Núcleo lexical puro do AurumBit Portal.
 *
 * Sem dependências de Node/Electron/banco. Usado pelo motor no main
 * (`electron/main/lexical/`) e por funções puras no renderer. A normalização
 * é equivalente à de `anchor-suggestions.ts#normalizeText` (fixada por teste
 * de paridade); não altera `normalizeText` nem `normalizeDfeSearchText`.
 */

export const LEXICAL_STOPWORDS = new Set<string>(['de', 'da', 'do', 'para', 'com'])

export interface LexicalField {
  text: string
  weight: number
}

export interface LexicalDocument {
  id: string
  name: string
  fields: LexicalField[]
}

export interface LexicalMatch {
  id: string
  score: number
  matched: string[]
}

export interface RankOptions {
  limit?: number
  /** Orçamento de tempo em ms (padrão 50). */
  timeBudgetMs?: number
  /** Orçamento de tokens processados (padrão 100000). */
  tokenBudget?: number
}

const K1 = 1.2
const B = 0.75
const TRIGRAM_WEIGHT = 0.25

export function normalizeLexical(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokenizeLexical(value: string): string[] {
  const normalized = normalizeLexical(value)
  // Hífen e barra são quebradiços: tudo que não é alfanumérico vira separador.
  const raw = normalized.split(/[^a-z0-9]+/)
  const out: string[] = []
  for (const token of raw) {
    if (!token) continue
    if (LEXICAL_STOPWORDS.has(token)) continue
    out.push(token)
  }
  return out
}

/**
 * Trigramas para rótulo curto e ruído de OCR. Não se aplicam a números
 * longos (CNPJ, chave, competência) — esses têm parser próprio.
 */
export function trigramsLexical(value: string): string[] {
  const normalized = normalizeLexical(value)
  if (/\d{4,}/.test(normalized)) return []
  const compact = normalized.replace(/\s+/g, '')
  if (compact.length === 0) return []
  if (compact.length < 3) return [compact]
  const set = new Set<string>()
  for (let i = 0; i + 3 <= compact.length; i += 1) {
    set.add(compact.slice(i, i + 3))
  }
  return [...set]
}

interface PreparedDoc {
  id: string
  name: string
  /** token -> frequência ponderada (soma de pesos de campo). */
  tf: Map<string, number>
  /** tokens trigramas -> frequência (0/1 por trigram). */
  tri: Set<string>
  length: number
}

function prepareDoc(doc: LexicalDocument): PreparedDoc {
  const tf = new Map<string, number>()
  let length = 0
  for (const field of doc.fields) {
    const tokens = tokenizeLexical(field.text)
    for (const token of tokens) {
      tf.set(token, (tf.get(token) ?? 0) + field.weight)
      length += field.weight
    }
  }
  const tri = new Set<string>()
  for (const field of doc.fields) {
    if (/\d{4,}/.test(field.text)) continue
    for (const t of trigramsLexical(field.text)) tri.add(t)
  }
  return { id: doc.id, name: doc.name, tf, tri, length: Math.max(1, length) }
}

/**
 * Ranking determinístico. Retorna top `limit` (padrão 3). Em caso de estouro
 * de tempo/tokens, devolve lista vazia (fail-safe).
 */
export function rankLexical(
  query: string,
  documents: LexicalDocument[],
  options: RankOptions = {},
): LexicalMatch[] {
  const limit = options.limit ?? 3
  const timeBudgetMs = options.timeBudgetMs ?? 50
  const tokenBudget = options.tokenBudget ?? 100_000
  const start = Date.now()

  const qTokens = tokenizeLexical(query)
  const qTris = trigramsLexical(query)
  if (qTokens.length === 0 && qTris.length === 0) return []
  if (documents.length === 0) return []

  let tokensProcessed = 0

  const prepared = documents.map((doc) => {
    const p = prepareDoc(doc)
    tokensProcessed += p.tf.size + p.tri.size
    return p
  })

  // df por token
  const df = new Map<string, number>()
  for (const p of prepared) {
    for (const token of p.tf.keys()) {
      df.set(token, (df.get(token) ?? 0) + 1)
    }
  }
  const triDf = new Map<string, number>()
  for (const p of prepared) {
    for (const t of p.tri) {
      triDf.set(t, (triDf.get(t) ?? 0) + 1)
    }
  }

  const N = prepared.length
  const avgLen = prepared.reduce((s, p) => s + p.length, 0) / N

  const results: { id: string; name: string; score: number; matched: Set<string> }[] = []

  for (const p of prepared) {
    if (Date.now() - start > timeBudgetMs) return []
    if (tokensProcessed > tokenBudget) return []

    let score = 0
    const matched = new Set<string>()

    for (const q of qTokens) {
      const docTf = p.tf.get(q) ?? 0
      if (docTf <= 0) continue
      const docFreq = df.get(q) ?? 0
      const idf = Math.log((N - docFreq + 0.5) / (docFreq + 0.5) + 1)
      const tfNorm = (docTf * (K1 + 1)) / (docTf + K1 * (1 - B + B * (p.length / avgLen)))
      score += idf * tfNorm
      matched.add(q)
    }

    // Trigramas: bônus pequeno para rótulos com ruído de OCR, sem números longos.
    if (qTris.length > 0 && p.tri.size > 0) {
      let triMatches = 0
      for (const t of qTris) {
        if (p.tri.has(t)) triMatches += 1
      }
      if (triMatches > 0) {
        const triScore = (triMatches / qTris.length) * TRIGRAM_WEIGHT
        score += triScore
        // evidência: adiciona um marcador genérico apenas se houve match exato vazio
        if (matched.size === 0) matched.add('trigram')
      }
    }

    results.push({ id: p.id, name: p.name, score: Math.round(score * 1000) / 1000, matched })
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.name !== b.name) return a.name < b.name ? -1 : 1
    return a.id < b.id ? -1 : 1
  })

  return results.slice(0, limit).map((r) => ({
    id: r.id,
    score: r.score,
    matched: [...r.matched],
  }))
}

// ---------------------------------------------------------------------------
// Sugestão de cliente (F4) — função pura sobre lista já carregada.
// ---------------------------------------------------------------------------

export interface ClientLike {
  id: string
  name: string
  document: string
  status?: string
}

export function suggestClients(
  query: string,
  clients: ClientLike[],
  limit = 3,
): Array<{ id: string; name: string; score: number; matched: string[] }> {
  const active = clients.filter((c) => (c.status ?? 'active') === 'active')
  const docs: LexicalDocument[] = active.map((c) => ({
    id: c.id,
    name: c.name,
    fields: [{ text: c.name, weight: 1 }],
  }))
  const ranked = rankLexical(query, docs, { limit })
  return ranked.map((r) => {
    const client = active.find((c) => c.id === r.id)!
    return { id: client.id, name: client.name, score: r.score, matched: r.matched }
  })
}

// ---------------------------------------------------------------------------
// Apoio ao Robô (F5) — dicionário lexical, nunca sobrepõe roleForNewAnchor.
// ---------------------------------------------------------------------------

const ROLE_KEYWORDS: Array<{ role: string; keywords: string[] }> = [
  { role: 'competence', keywords: ['competencia', 'periodo', 'referencia', 'mes', 'ano'] },
  { role: 'cnpj', keywords: ['cnpj', 'cpf', 'documento', 'cliente'] },
  { role: 'clientName', keywords: ['razao', 'social', 'nome', 'empresa'] },
  { role: 'value', keywords: ['valor', 'total', 'imposto', 'devido'] },
  { role: 'barcode', keywords: ['codigo', 'barras', 'protocolo', 'recibo'] },
  { role: 'identity', keywords: ['guia', 'nota', 'documento', 'tipo'] },
]

export function suggestRoleForText(text: string): string | null {
  const tokens = tokenizeLexical(text)
  if (tokens.length === 0) return null
  let best: { role: string; hits: number } | null = null
  for (const entry of ROLE_KEYWORDS) {
    const hits = entry.keywords.filter((k) => tokens.includes(k)).length
    if (hits > 0 && (!best || hits > best.hits)) best = { role: entry.role, hits }
  }
  return best?.role ?? null
}

export function suggestFieldNameForRole(role: string, index = 1): string {
  const map: Record<string, string> = {
    identity: `tipo_${index}`,
    cnpj: 'cnpj_cliente',
    clientName: 'razao_social_cliente',
    competence: 'competencia',
    value: 'valor_guia',
    barcode: 'codigo_barras',
  }
  return map[role] ?? `campo_${index}`
}

/**
 * Aviso de molde quase duplicado: compara texto de âncoras (anchorText) entre
 * o novo molde e os existentes. Retorna ids de moldes com score alto (>= 0.6).
 */
export function findNearDuplicateTemplates(
  newAnchorTexts: string[],
  existing: Array<{ id: string; name: string; anchorTexts: string[] }>,
  threshold = 0.6,
): Array<{ id: string; name: string; score: number }> {
  const query = newAnchorTexts.join(' ')
  if (!query.trim()) return []
  const docs: LexicalDocument[] = existing.map((t) => ({
    id: t.id,
    name: t.name,
    fields: [{ text: t.anchorTexts.join(' '), weight: 1 }],
  }))
  const ranked = rankLexical(query, docs, { limit: existing.length, timeBudgetMs: 50 })
  const out: Array<{ id: string; name: string; score: number }> = []
  for (const r of ranked) {
    // normaliza score para 0..1 aproximado
    const normalized = Math.min(1, Math.max(0, r.score / 10))
    if (normalized >= threshold) {
      const t = existing.find((e) => e.id === r.id)!
      out.push({ id: t.id, name: t.name, score: normalized })
    }
  }
  return out
}
