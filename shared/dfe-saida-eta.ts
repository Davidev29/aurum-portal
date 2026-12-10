/**
 * Estimativa de conclusão da coleta de NF-e EMITIDAS (SAÍDA).
 *
 * Pura e determinística (`nowMs` injetado): espelha a inteligência do worker
 * (`dfe-saida-intelligence.ts`) sem I/O. Premissas explícitas:
 * - o SIGET/DT-e processa a solicitação de forma assíncrona em até ~48 h;
 * - o download tem uma carência curta antes de o worker decidir reparo/fim;
 * - o worker executa um teto de ações de portal por dia (fila serializada).
 *
 * É uma PREVISÃO, não um compromisso: erro de portal aplica backoff e pode
 * empurrar a data; após o teto de tentativas a competência exige intervenção
 * manual e não recebe data estimada.
 */

export const SAIDA_ETA_SIGET_PROCESSING_MS = 48 * 60 * 60 * 1000
export const SAIDA_ETA_DOWNLOAD_GRACE_MS = 15 * 60 * 1000
export const SAIDA_ETA_MAX_ATTEMPTS = 5
/** Mesmo teto default do worker (`maxPortalPerTick`) × tick diário. */
export const SAIDA_ETA_PORTAL_ACTIONS_PER_DAY = 2

const HORA_MS = 60 * 60 * 1000
const DIA_MS = 24 * HORA_MS

export interface SaidaEtaRowFacts {
  competencia: string
  status: string
  attempts: number
  requestedAt: string | null
  nextRetryAt: string | null
  lastStep: string | null
  docsCount?: number
  downloadedAt?: string | null
}

export type SaidaEtaPhase =
  | 'concluido'
  | 'sem-movimento'
  | 'aguardando-sefaz'
  | 'aguardando-download'
  | 'na-fila'
  | 'backoff'
  | 'intervencao'

export interface SaidaEtaRowEstimate {
  competencia: string
  phase: SaidaEtaPhase
  label: string
  nextActionAt: string | null
  estimatedCompletionAt: string | null
  /** true quando não há mais trabalho automático previsto para a linha. */
  terminal: boolean
}

export interface SaidaEtaSummary {
  total: number
  abertas: number
  concluidas: number
  emErro: number
  intervencoes: number
  nextActionAt: string | null
  estimatedCompletionAt: string | null
  label: string
}

export interface SaidaEtaCompanyRow extends SaidaEtaRowFacts {
  companyId: string
  cnpj: string
}

export interface SaidaEtaCompanySummary extends SaidaEtaSummary {
  companyId: string
  cnpjs: string[]
  statusCounts: Record<string, number>
  docsTotal: number
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : null
}

function toIso(ms: number | null): string | null {
  return ms == null ? null : new Date(ms).toISOString()
}

/**
 * Estima o próximo passo e a conclusão de UMA competência. Nunca lança:
 * linhas antigas/desconhecidas caem no ramo "na fila".
 */
export function estimateSaidaRow(row: SaidaEtaRowFacts, nowMs: number): SaidaEtaRowEstimate {
  const status = (row.status ?? 'pendente').toLowerCase()
  const retryAt = parseMs(row.nextRetryAt)
  const requestedAt = parseMs(row.requestedAt)

  if (status === 'baixado') {
    const doneAt = parseMs(row.downloadedAt) ?? nowMs
    return {
      competencia: row.competencia,
      phase: 'concluido',
      label: 'Baixado',
      nextActionAt: null,
      estimatedCompletionAt: toIso(doneAt),
      terminal: true,
    }
  }
  if (status === 'sem-movimento') {
    return {
      competencia: row.competencia,
      phase: 'sem-movimento',
      label: 'Sem movimento',
      nextActionAt: null,
      estimatedCompletionAt: toIso(nowMs),
      terminal: true,
    }
  }
  if (status === 'erro' && row.attempts >= SAIDA_ETA_MAX_ATTEMPTS && !retryAt) {
    return {
      competencia: row.competencia,
      phase: 'intervencao',
      label: 'Intervenção manual necessária',
      nextActionAt: null,
      estimatedCompletionAt: null,
      terminal: false,
    }
  }
  if (status === 'solicitado') {
    if (row.lastStep === 'baixar') {
      const ready = Math.max(nowMs, retryAt ?? nowMs)
      return {
        competencia: row.competencia,
        phase: 'aguardando-download',
        label: 'Aguardando download dos XMLs',
        nextActionAt: toIso(ready),
        estimatedCompletionAt: toIso(ready + HORA_MS),
        terminal: false,
      }
    }
    const sefazReady = requestedAt == null ? nowMs : requestedAt + SAIDA_ETA_SIGET_PROCESSING_MS
    const ready = Math.max(nowMs, sefazReady)
    return {
      competencia: row.competencia,
      phase: 'aguardando-sefaz',
      label: 'Aguardando processamento da SEFAZ (até 48 h)',
      nextActionAt: toIso(ready),
      estimatedCompletionAt: toIso(ready + SAIDA_ETA_DOWNLOAD_GRACE_MS + HORA_MS),
      terminal: false,
    }
  }
  if (status === 'erro') {
    const ready = retryAt ?? nowMs
    const emBackoff = retryAt != null && retryAt > nowMs
    return {
      competencia: row.competencia,
      phase: emBackoff ? 'backoff' : 'na-fila',
      label: emBackoff ? 'Nova tentativa agendada' : 'Erro mediado na fila',
      nextActionAt: toIso(ready),
      estimatedCompletionAt: toIso(ready + SAIDA_ETA_SIGET_PROCESSING_MS + HORA_MS),
      terminal: false,
    }
  }
  // pendente (ou status legado/desconhecido)
  const ready = retryAt != null && retryAt > nowMs ? retryAt : nowMs
  return {
    competencia: row.competencia,
    phase: 'na-fila',
    label: 'Na fila do portal',
    nextActionAt: toIso(ready),
    estimatedCompletionAt: toIso(ready + SAIDA_ETA_SIGET_PROCESSING_MS + HORA_MS),
    terminal: false,
  }
}

/**
 * Agrega várias competências (de uma ou mais empresas) em um resumo com prazo.
 * A fila é serializada: cada linha aberta consome um slot de ação de portal
 * (`actionsPerDay`), então o prazo cresce honestamente com o tamanho da fila.
 */
export function summarizeSaidaEta(
  rows: readonly SaidaEtaRowFacts[],
  nowMs: number,
  options: { actionsPerDay?: number } = {},
): SaidaEtaSummary {
  const estimates = rows.map((row) => estimateSaidaRow(row, nowMs))
  const abertas = estimates.filter((e) => !e.terminal)
  const concluidas = estimates.length - abertas.length
  const intervencoes = estimates.filter((e) => e.phase === 'intervencao').length
  const emErro = rows.filter((r) => (r.status ?? '').toLowerCase() === 'erro').length

  const nextActionMs = estimates
    .map((e) => parseMs(e.nextActionAt))
    .filter((v): v is number => v != null)
  const nextActionAt = nextActionMs.length > 0 ? toIso(Math.min(...nextActionMs)) : null

  const actionsPerDay = Math.max(1, options.actionsPerDay ?? SAIDA_ETA_PORTAL_ACTIONS_PER_DAY)
  const slotMs = DIA_MS / actionsPerDay
  const executaveis = abertas
    .filter((e) => e.estimatedCompletionAt != null)
    .sort((a, b) => (parseMs(a.nextActionAt) ?? nowMs) - (parseMs(b.nextActionAt) ?? nowMs))

  let freeAt = nowMs
  let estimatedMs = nowMs
  let temExecutavel = false
  for (const estimate of executaveis) {
    temExecutavel = true
    const ready = parseMs(estimate.nextActionAt) ?? nowMs
    const completion = parseMs(estimate.estimatedCompletionAt) ?? ready
    const start = Math.max(ready, freeAt)
    // Mantém a duração própria da linha (espera da SEFAZ etc.) deslocada
    // para o instante em que ela realmente ganha o slot do portal.
    estimatedMs = Math.max(estimatedMs, start + Math.max(0, completion - ready))
    freeAt = start + slotMs
  }

  const label =
    rows.length === 0
      ? 'Sem competências enfileiradas'
      : abertas.length === 0
        ? 'Coleta concluída'
        : intervencoes > 0
          ? `${intervencoes} competência(s) exigem intervenção manual`
          : emErro > 0
            ? 'Em andamento com erros mediados'
            : 'Em andamento'

  return {
    total: estimates.length,
    abertas: abertas.length,
    concluidas,
    emErro,
    intervencoes,
    nextActionAt,
    // Só promete data quando há trabalho automático estimável: linhas em
    // intervenção manual não ganham um prazo inventado.
    estimatedCompletionAt: abertas.length === 0 || !temExecutavel ? null : toIso(estimatedMs),
    label,
  }
}

/** Resumo por empresa (ordem: prazo estimado, depois id) para a lista da UI. */
export function summarizeSaidaByCompany(
  rows: readonly SaidaEtaCompanyRow[],
  nowMs: number,
  options: { actionsPerDay?: number } = {},
): SaidaEtaCompanySummary[] {
  const byCompany = new Map<string, SaidaEtaCompanyRow[]>()
  for (const row of rows) {
    const list = byCompany.get(row.companyId) ?? []
    list.push(row)
    byCompany.set(row.companyId, list)
  }
  const out: SaidaEtaCompanySummary[] = []
  for (const [companyId, companyRows] of byCompany) {
    const statusCounts: Record<string, number> = {}
    for (const row of companyRows) {
      const status = (row.status ?? 'pendente').toLowerCase()
      statusCounts[status] = (statusCounts[status] ?? 0) + 1
    }
    out.push({
      companyId,
      cnpjs: [...new Set(companyRows.map((r) => r.cnpj).filter(Boolean))].sort(),
      statusCounts,
      docsTotal: companyRows.reduce((acc, r) => acc + (r.docsCount ?? 0), 0),
      ...summarizeSaidaEta(companyRows, nowMs, options),
    })
  }
  return out.sort((a, b) => {
    const aMs = parseMs(a.estimatedCompletionAt) ?? Number.MAX_SAFE_INTEGER
    const bMs = parseMs(b.estimatedCompletionAt) ?? Number.MAX_SAFE_INTEGER
    return aMs - bMs || a.companyId.localeCompare(b.companyId)
  })
}
