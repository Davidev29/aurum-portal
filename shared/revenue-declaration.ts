/**
 * Leitura de faturamento/receita bruta em declarações fiscais (PGDAS, ECF,
 * DEFIS e afins) — lógica pura, sem dependências, compartilhável entre main e
 * renderer.
 *
 * O PGDAS costuma listar os últimos 24 meses; ECF e outras declarações trazem
 * um ou vários meses. O parser abstrai cada lista como um BLOCO de meses
 * (competência AAAA-MM + valor em centavos) e consolida tudo por competência.
 *
 * Heurísticas assumidas (e por quê):
 * - Mesmo mês repetido no bloco (fichas de PGDAS por atividade): fica o MAIOR
 *   valor e um diagnóstico `mes-duplicado`. NÃO somamos os componentes: somar
 *   inflaria a receita quando a mesma linha se repete por engano.
 * - Entre blocos, o mesmo mês também fica com o maior valor e é diagnosticado
 *   como `competencia-em-blocos-diferentes` (dois blocos podem ser visões da
 *   mesma declaração, não parcelas independentes).
 * - CNPJ/CPF (sequências longas com `/`, `-` ou 14 dígitos crus) nunca viram
 *   valor monetário.
 * - Linhas sem competência válida ou sem valor válido são ignoradas com
 *   diagnóstico; o parser nunca lança e nunca inventa um mês (fail-closed).
 */

export interface RevenueMonth {
  /** Competência no formato AAAA-MM. */
  competence: string
  /** Valor da receita em centavos (inteiro, nunca negativo). */
  valueCentavos: number
}

export interface RevenueBlock {
  /** Linha que abriu o bloco (texto original aparado). */
  label: string
  months: RevenueMonth[]
  maxMonth: RevenueMonth | null
  minMonth: RevenueMonth | null
}

export interface RevenueParseResult {
  blocks: RevenueBlock[]
  /** Consolidado por competência (maior valor entre blocos), em ordem cronológica. */
  months: RevenueMonth[]
  maxMonth: RevenueMonth | null
  minMonth: RevenueMonth | null
  retificadora: boolean
  declaredCompetence: string | null
  diagnostics: string[]
}

/** Limite de sanidade: uma declaração real não passa disso. */
const MAX_LINES = 2_000
/** 24 meses do PGDAS com folga; evita laço inflado em texto malformado. */
const MAX_MONTHS_PER_BLOCK = 240
const MIN_YEAR = 1990

const MONTH_ABBREVIATIONS: Record<string, number> = {
  jan: 1,
  fev: 2,
  mar: 3,
  abr: 4,
  mai: 5,
  jun: 6,
  jul: 7,
  ago: 8,
  set: 9,
  out: 10,
  nov: 11,
  dez: 12,
}

const BLOCK_ANCHORS = [
  'receita bruta',
  'receitas brutas',
  'faturamento',
  'receita total',
  'base de calculo',
  // Na PGDAS, 2.2.1 e 2.2.2 são blocos separados da mesma receita.
  'mercado interno',
  'mercado externo',
]
const SECTION_TERMINATORS = [
  'total de tributos',
  'imposto',
  'aliquota',
  'declaracao encerrada',
  'deducoes',
  // 2.3 da PGDAS: folha de salários não é faturamento.
  'folha de salarios',
]

/**
 * Valor monetário pt-BR → centavos.
 *
 * Aceita `R$ 1.234,56`, `1.234,56`, `1234,56`, `1.234` (reais inteiros) e
 * `1.234,5` (um decimal). Recusa vazio, negativos, mais de 2 casas decimais,
 * CNPJ cru de 14 dígitos e qualquer coisa com letras/separadores estranhos.
 * Um inteiro solto (`1234`) é aceito como reais e vira 123400 centavos: quem
 * chama decide se o contexto é realmente um valor.
 */
export function parseCurrencyCentavos(text: string): number | null {
  if (typeof text !== 'string') return null
  const raw = text.trim().replace(/^R\$\s*/i, '')
  if (!raw || !/^[\d.,]+$/.test(raw)) return null

  const lastDot = raw.lastIndexOf('.')
  const lastComma = raw.lastIndexOf(',')
  let integerPart = raw
  let decimalPart = ''

  if (lastDot >= 0 && lastComma >= 0) {
    // O separador mais à direita é o decimal; o outro é de milhar.
    const decimalSep = lastDot > lastComma ? '.' : ','
    const otherSep = decimalSep === '.' ? ',' : '.'
    const cut = raw.lastIndexOf(decimalSep)
    integerPart = raw.slice(0, cut).split(otherSep).join('')
    decimalPart = raw.slice(cut + 1)
  } else if (lastComma >= 0) {
    const after = raw.slice(lastComma + 1)
    // Vírgula com 1–2 casas é decimal; 3 casas é ambíguo demais (recusa).
    if (after.length > 2) return null
    integerPart = raw.slice(0, lastComma).replace(/\./g, '')
    decimalPart = after
  } else if (lastDot >= 0) {
    const groups = raw.split('.')
    const after = groups[groups.length - 1] ?? ''
    if (groups.length > 1 && after.length <= 2) {
      // `76.229.38` (ponto decimal vindo da extração) ou `1.23`.
      integerPart = groups.slice(0, -1).join('')
      decimalPart = after
    } else {
      // Todos os grupos de 3: separador de milhar.
      integerPart = groups.join('')
    }
  }

  if (!/^\d+$/.test(integerPart) || !/^\d{0,2}$/.test(decimalPart)) return null
  // 14 dígitos crus têm cara de CNPJ: ambíguo demais para tratar como dinheiro.
  if (!raw.includes('.') && !raw.includes(',') && integerPart.length === 14) return null
  const cents = Number(integerPart) * 100 + Number(decimalPart.padEnd(2, '0') || '0')
  return Number.isSafeInteger(cents) ? cents : null
}

function competenceFromParts(month: number, year: number): string | null {
  if (!Number.isInteger(month) || month < 1 || month > 12) return null
  const maxYear = new Date().getFullYear() + 5
  if (!Number.isInteger(year) || year < MIN_YEAR || year > maxYear) return null
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/**
 * Competência → AAAA-MM.
 *
 * Aceita `MM/AAAA`, `MM.AAAA`, `AAAA-MM`, `MM-AAAA` e mês abreviado pt-BR
 * (`jan/2026`, `JAN 2026`, `fev.2026`). Valida mês 1..12 e ano
 * 1990..(ano atual + 5).
 */
export function parseCompetenceToken(text: string): string | null {
  if (typeof text !== 'string') return null
  const raw = text.trim()
  if (!raw) return null

  let match = /^(\d{4})-(\d{1,2})$/.exec(raw)
  if (match) return competenceFromParts(Number(match[2]), Number(match[1]))

  match = /^(\d{1,2})[/.](\d{4})$/.exec(raw)
  if (match) return competenceFromParts(Number(match[1]), Number(match[2]))

  match = /^(\d{1,2})-(\d{4})$/.exec(raw)
  if (match) return competenceFromParts(Number(match[1]), Number(match[2]))

  match = /^([a-z]{3})[/\s.-]+(\d{4})$/i.exec(raw)
  if (match) {
    const monthToken = match[1]
    const yearToken = match[2]
    if (!monthToken || !yearToken) return null
    const month = MONTH_ABBREVIATIONS[monthToken.toLowerCase()] ?? 0
    return competenceFromParts(month, Number(yearToken))
  }

  return null
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/** `retificadora`, `retificação`, `retificado`, `retificar` (sem acento, caixa livre). */
export function detectRetificadora(text: string): boolean {
  if (typeof text !== 'string') return false
  return /\bretific/.test(normalizeText(text))
}

interface CompetenceMatch {
  raw: string
  start: number
  end: number
  competence: string | null
}

/**
 * Varre competências na linha com posição. O lookbehind/lookahead evita casar
 * pedaços de CNPJ, datas completas e números maiores.
 */
const COMPETENCE_SCAN_RE =
  /(?<![\w.,/-])(?:(\d{4})-(\d{1,2})|(\d{1,2})[/.](\d{4})|(\d{1,2})-(\d{4})|(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[/\s.-]+(\d{4}))(?!\d|[.,/-]\d)/gi

function findCompetenceMatches(line: string): CompetenceMatch[] {
  const matches: CompetenceMatch[] = []
  for (const match of line.matchAll(COMPETENCE_SCAN_RE)) {
    const raw = match[0] ?? ''
    const start = match.index ?? 0
    const [
      ,
      yearMonthYear,
      yearMonthMonth,
      monthYearMonth,
      monthYearYear,
      monthDashMonth,
      monthDashYear,
      monthName,
      monthNameYear,
    ] = match

    let competence: string | null = null
    if (yearMonthYear !== undefined && yearMonthMonth !== undefined) {
      competence = competenceFromParts(Number(yearMonthMonth), Number(yearMonthYear))
    } else if (monthYearMonth !== undefined && monthYearYear !== undefined) {
      competence = competenceFromParts(Number(monthYearMonth), Number(monthYearYear))
    } else if (monthDashMonth !== undefined && monthDashYear !== undefined) {
      competence = competenceFromParts(Number(monthDashMonth), Number(monthDashYear))
    } else if (monthName !== undefined && monthNameYear !== undefined) {
      const month = MONTH_ABBREVIATIONS[monthName.toLowerCase()] ?? 0
      competence = competenceFromParts(month, Number(monthNameYear))
    }

    matches.push({ raw, start, end: start + raw.length, competence })
  }
  return matches
}

interface CurrencySpan {
  raw: string
  start: number
  end: number
  cents: number
}

/**
 * Candidatos a valor monetário na linha, já sem sobreposição com competências
 * e sem pedaços de CNPJ/CPF (separadores `/`, `-` ou letras encostados).
 */
function findCurrencySpans(line: string, competences: CompetenceMatch[]): CurrencySpan[] {
  const spans: CurrencySpan[] = []
  const scan =
    /(?:R\$\s*)?(?:\d{1,3}(?:\.\d{3})+\.\d{1,2}|\d{1,3}(?:,\d{3})+\.\d{1,2}|\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,3}(?:,\d{3})+|\d+[.,]\d{1,2}|\d+)/gi
  let match: RegExpExecArray | null
  while ((match = scan.exec(line))) {
    const raw = match[0] ?? ''
    const start = match.index
    const end = start + raw.length
    if (competences.some((competence) => start < competence.end && end > competence.start)) {
      continue
    }
    const before = start > 0 ? (line[start - 1] ?? '') : ''
    const after = end < line.length ? (line[end] ?? '') : ''
    if (before && /[\w.,/_-]/.test(before)) continue
    if (after && /[\w/-]/.test(after)) continue
    // Convenção contábil de negativo: (1.000,00).
    if (before === '(' && after === ')') continue
    const cents = parseCurrencyCentavos(raw)
    if (cents === null) continue
    spans.push({ raw, start, end, cents })
  }
  return spans
}

interface PairExtraction {
  pairs: RevenueMonth[]
  hasCompetence: boolean
  hasCurrency: boolean
  invalidCompetences: string[]
}

/**
 * Duplas mês+valor de uma linha.
 *
 * Preferência: o valor imediatamente depois da competência (até a próxima).
 * Se não houver, aceita um valor antes dela (ex.: `1.000,00 01/2026`), mas só
 * com separador decimal/vírgula — inteiro solto antes é ambíguo demais.
 */
function extractPairs(line: string): PairExtraction {
  const competences = findCompetenceMatches(line)
  const valid: Array<CompetenceMatch & { competence: string }> = []
  for (const match of competences) {
    if (match.competence) valid.push({ ...match, competence: match.competence })
  }
  const currencies = findCurrencySpans(line, competences)
  const consumed = new Set<number>()
  const pairs: RevenueMonth[] = []

  for (let index = 0; index < valid.length; index++) {
    const current = valid[index]
    if (!current) continue
    const next = valid[index + 1]
    const afterEnd = next ? next.start : line.length
    let chosen = -1

    for (let currencyIndex = 0; currencyIndex < currencies.length; currencyIndex++) {
      if (consumed.has(currencyIndex)) continue
      const currency = currencies[currencyIndex]
      if (!currency) continue
      if (currency.start >= current.end && currency.end <= afterEnd) {
        chosen = currencyIndex
        break
      }
    }

    if (chosen < 0) {
      const beforeStart = index > 0 ? (valid[index - 1]?.end ?? 0) : 0
      for (let currencyIndex = currencies.length - 1; currencyIndex >= 0; currencyIndex--) {
        if (consumed.has(currencyIndex)) continue
        const currency = currencies[currencyIndex]
        if (!currency) continue
        if (currency.start < beforeStart || currency.end > current.start) continue
        if (!currency.raw.includes(',') && !currency.raw.includes('.')) continue
        chosen = currencyIndex
        break
      }
    }

    if (chosen < 0) continue
    const chosenCurrency = currencies[chosen]
    if (!chosenCurrency) continue
    consumed.add(chosen)
    pairs.push({ competence: current.competence, valueCentavos: chosenCurrency.cents })
  }

  const invalidCompetences = [
    ...new Set(competences.filter((match) => !match.competence).map((match) => match.raw)),
  ]

  return {
    pairs,
    hasCompetence: valid.length > 0,
    hasCurrency: currencies.length > 0,
    invalidCompetences,
  }
}

export interface PaRevenue {
  /** Competência da declaração (quando conhecida), à qual o valor pertence. */
  competence: string | null
  valueCentavos: number
  /** Linha que provou o valor. */
  label: string
}

/**
 * Faturamento do Período de Apuração (PA) quando o mês da declaração NÃO está
 * no bloco de meses anteriores. É o caso típico da PGDAS: a seção 2.2 lista os
 * meses anteriores (ex.: 11/2025..10/2026) e a 2.1 traz o RPA do mês corrente
 * (11/2026) sem token de mês na linha.
 *
 * Prioriza a linha mais específica:
 * 1. "Receita Bruta do PA (RPA)";
 * 2. "Total de Receitas Brutas" (coluna Total ou soma interno + externo);
 * 3. "Receita" do Demonstrativo.
 * Linhas "acumuladas" são ignoradas — elas não são o faturamento do mês.
 */
export function extractPaRevenue(
  lines: string[],
  declaredCompetence: string | null,
): PaRevenue | null {
  let best: { priority: number; value: number; label: string } | null = null
  const usable = lines.slice(0, 400)
  for (let index = 0; index < usable.length; index += 1) {
    const line = usable[index] ?? ''
    const normalized = normalizeText(line)
    if (/\bacumulad/.test(normalized)) continue
    const priority = /\brpa\b|receita bruta do pa/.test(normalized)
      ? 0
      : /total de receitas brutas/.test(normalized)
        ? 1
        : /^receita\s*:/.test(normalized) || /\breceita\b.*r\$/.test(normalized)
          ? 2
          : -1
    if (priority < 0) continue
    const values = findCurrencySpans(line, findCompetenceMatches(line)).map((span) => span.cents)
    if (values.length === 0) {
      // Rótulo numa linha e valores na seguinte (extração quebra a tabela).
      const next = usable[index + 1] ?? ''
      values.push(...findCurrencySpans(next, findCompetenceMatches(next)).map((span) => span.cents))
    }
    if (values.length === 0) continue
    let value: number
    if (
      priority === 1 &&
      /mercado interno/.test(normalized) &&
      /mercado externo/.test(normalized)
    ) {
      // Coluna Total explícita já é a soma; sem ela, soma os dois mercados.
      value =
        /\btotal\b/.test(normalized) && values.length >= 3
          ? (values[values.length - 1] ?? 0)
          : (values[0] ?? 0) + (values[1] ?? 0)
    } else {
      value = priority === 2 ? (values[0] ?? 0) : (values[values.length - 1] ?? 0)
    }
    if (!best || priority < best.priority) {
      best = { priority, value, label: line.trim().slice(0, 120) }
    }
  }
  if (!best) return null
  return { competence: declaredCompetence, valueCentavos: best.value, label: best.label }
}

function pickMax(months: RevenueMonth[]): RevenueMonth | null {
  let best: RevenueMonth | null = null
  for (const month of months) {
    if (!best) {
      best = month
      continue
    }
    if (month.valueCentavos > best.valueCentavos) best = month
    else if (month.valueCentavos === best.valueCentavos && month.competence > best.competence) {
      best = month
    }
  }
  return best
}

function pickMin(months: RevenueMonth[]): RevenueMonth | null {
  // Com um único mês, "menor receita" não diz nada: devolve null.
  if (months.length <= 1) return null
  let best: RevenueMonth | null = null
  for (const month of months) {
    if (!best) {
      best = month
      continue
    }
    if (month.valueCentavos < best.valueCentavos) best = month
    else if (month.valueCentavos === best.valueCentavos && month.competence < best.competence) {
      best = month
    }
  }
  return best
}

interface MutableBlock {
  label: string
  months: RevenueMonth[]
  positionByCompetence: Map<string, number>
}

function collectLine(
  line: string,
  lineNumber: number,
  block: MutableBlock,
  addDiagnostic: (diagnostic: string) => void,
): void {
  const extraction = extractPairs(line)
  for (const raw of extraction.invalidCompetences) {
    addDiagnostic(`competencia-invalida:${raw}`)
  }
  if (extraction.hasCurrency && !extraction.hasCompetence) {
    addDiagnostic(`linha-sem-competencia:${lineNumber}`)
  } else if (extraction.hasCompetence && !extraction.hasCurrency) {
    addDiagnostic(`linha-sem-valor:${lineNumber}`)
  }

  for (const pair of extraction.pairs) {
    const existing = block.positionByCompetence.get(pair.competence)
    if (existing !== undefined) {
      const current = block.months[existing]
      if (current && pair.valueCentavos > current.valueCentavos) {
        block.months[existing] = pair
      }
      addDiagnostic(`mes-duplicado:${pair.competence}`)
      continue
    }
    if (block.months.length >= MAX_MONTHS_PER_BLOCK) {
      addDiagnostic('limite-de-meses-por-bloco')
      continue
    }
    block.positionByCompetence.set(pair.competence, block.months.length)
    block.months.push(pair)
  }
}

function finalizeBlock(block: MutableBlock): RevenueBlock {
  return {
    label: block.label,
    months: block.months,
    maxMonth: pickMax(block.months),
    minMonth: pickMin(block.months),
  }
}

/**
 * Natureza do bloco: na PGDAS, Mercado Interno e Mercado Externo são receitas
 * diferentes do MESMO faturamento do cliente. Blocos internos e externos da
 * mesma competência são SOMADOS; qualquer outra repetição continua sendo o
 * maior valor (nunca soma componentes de atividades).
 */
function revenueNature(label: string): 'interno' | 'externo' | 'geral' {
  const normalized = normalizeText(label)
  if (normalized.includes('externo')) return 'externo'
  if (normalized.includes('interno')) return 'interno'
  return 'geral'
}

function findDeclaredCompetence(lines: string[]): string | null {
  for (const line of lines) {
    const normalized = normalizeText(line)
    if (!/(declaracao|competencia|periodo)/.test(normalized)) continue
    for (const match of findCompetenceMatches(line)) {
      if (match.competence) return match.competence
    }
  }
  return null
}

/**
 * Lê blocos de faturamento/receita bruta de uma declaração já extraída em
 * linhas. Nunca lança: o que não casa vira ausência + diagnóstico.
 */
export function parseRevenueBlocks(lines: string[]): RevenueParseResult {
  const source = Array.isArray(lines) ? lines : []
  const diagnostics: string[] = []
  const seen = new Set<string>()
  const addDiagnostic = (diagnostic: string): void => {
    if (seen.has(diagnostic)) return
    seen.add(diagnostic)
    diagnostics.push(diagnostic)
  }

  if (source.length > MAX_LINES) addDiagnostic('limite-de-linhas')
  const usable = source.slice(0, MAX_LINES)
  const blocks: RevenueBlock[] = []
  let current: MutableBlock | null = null

  const flush = (): void => {
    if (current && current.months.length > 0) blocks.push(finalizeBlock(current))
    current = null
  }

  for (let index = 0; index < usable.length; index++) {
    const line = usable[index] ?? ''
    const normalized = normalizeText(line)

    if (BLOCK_ANCHORS.some((anchor) => normalized.includes(anchor)) || /\brba\b/.test(normalized)) {
      flush()
      current = { label: line.trim(), months: [], positionByCompetence: new Map() }
      collectLine(line, index + 1, current, addDiagnostic)
      continue
    }

    if (SECTION_TERMINATORS.some((terminator) => normalized.includes(terminator))) {
      flush()
      continue
    }

    if (current) collectLine(line, index + 1, current, addDiagnostic)
  }
  flush()

  const byCompetence = new Map<
    string,
    Array<{ blockIndex: number; nature: string; value: number }>
  >()
  const blockByCompetence = new Map<string, number>()
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
    const block = blocks[blockIndex]
    if (!block) continue
    const nature = revenueNature(block.label)
    for (const month of block.months) {
      const previousBlock = blockByCompetence.get(month.competence)
      if (previousBlock === undefined) {
        blockByCompetence.set(month.competence, blockIndex)
      } else if (previousBlock !== blockIndex) {
        addDiagnostic(`competencia-em-blocos-diferentes:${month.competence}`)
      }
      const list = byCompetence.get(month.competence) ?? []
      list.push({ blockIndex, nature, value: month.valueCentavos })
      byCompetence.set(month.competence, list)
    }
  }

  const consolidated = new Map<string, RevenueMonth>()
  for (const [competence, entries] of byCompetence) {
    const byNature = new Map<string, number>()
    for (const entry of entries) {
      byNature.set(entry.nature, Math.max(byNature.get(entry.nature) ?? 0, entry.value))
    }
    const interno = byNature.get('interno')
    const externo = byNature.get('externo')
    let value: number
    if (interno !== undefined && externo !== undefined) {
      // Faturamento do cliente = interno + externo (receitas distintas na PGDAS).
      value = interno + externo
      addDiagnostic(`soma-mercado-interno-externo:${competence}`)
    } else {
      value = Math.max(...byNature.values())
    }
    consolidated.set(competence, { competence, valueCentavos: value })
  }

  const months = [...consolidated.values()].sort((a, b) => a.competence.localeCompare(b.competence))

  return {
    blocks,
    months,
    maxMonth: pickMax(months),
    minMonth: pickMin(months),
    retificadora: detectRetificadora(usable.join('\n')),
    declaredCompetence: findDeclaredCompetence(usable),
    diagnostics,
  }
}
