import type { DfeSaidaCoverage } from './repositories/dfe-saida-coverage'

/**
 * Inteligência fiscal da coleta de notas EMITIDAS (SAÍDA) — decisões puras.
 *
 * Regras embutidas (sem I/O, sem relógio escondido: `nowMs` é injetado):
 * - A distribuição nacional nunca entrega a NF-e ao emitente (NT 2014.002);
 *   SAÍDA só vem do portal SEFAZ/DT-e (SIGET) ou de importação.
 * - SIGET processa a solicitação de forma assíncrona (até ~48h): solicitar,
 *   aguardar o processamento, só então baixar.
 * - Empresa emissora conhecida (já tem SAÍDA arquivada): mantém o mês
 *   corrente e o anterior sob coleta ativa.
 * - Empresa sem SAÍDA conhecida: sondagem — solicita a competência para
 *   descobrir; download vazio em 2 tentativas ⇒ "sem-movimento" (não martela
 *   o portal todo mês sem necessidade).
 * - Documento presente sempre vence o estado: mês com SAÍDA arquivada é
 *   "baixado" (autocorreção), mesmo que a linha diga pendente/solicitado.
 * - Falha de portal nunca vira loop: backoff exponencial por tentativa e
 *   intervenção manual após `MAX_ATTEMPTS`.
 */

export const SAIDA_SIGET_PROCESSING_MS = 48 * 60 * 60 * 1000
export const SAIDA_PROBE_MONTHS_BACK = 2
export const SAIDA_MAX_ATTEMPTS = 5
export const SAIDA_DOWNLOAD_GRACE_MS = 15 * 60 * 1000

/** Backoff progressivo por tentativa de portal (1h, 4h, 12h, 24h, 72h teto). */
export function backoffMsForAttempt(attempts: number, manual = false): number {
  const table = [60 * 60_000, 4 * 60 * 60_000, 12 * 60 * 60_000, 24 * 60 * 60_000, 72 * 60 * 60_000]
  const base = table[Math.min(Math.max(attempts, 0), table.length - 1)]!
  return manual ? Math.min(base * 2, 72 * 60 * 60_000) : base
}

export function addMonths(competencia: string, delta: number): string {
  const m = competencia.match(/^(\d{4})-(\d{2})$/)
  if (!m) return competencia
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function currentCompetencia(nowMs: number): string {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date(nowMs))
    if (/^\d{4}-\d{2}$/.test(fmt)) return fmt
  } catch {
    /* fallback UTC abaixo */
  }
  return new Date(nowMs).toISOString().slice(0, 7)
}

/** Janela inicial de cobertura: mês corrente e os dois anteriores. */
export function coverageWindow(nowMs: number, monthsBack = SAIDA_PROBE_MONTHS_BACK): string[] {
  const current = currentCompetencia(nowMs)
  const out: string[] = []
  for (let i = monthsBack; i >= 0; i--) out.push(addMonths(current, -i))
  return out
}

export interface SaidaCompanyFacts {
  companyId: string
  /** CNPJ-âncora de 14 dígitos (cadastro ou certificado); '' quando nenhum. */
  cnpj: string
  active: boolean
  hasCertificate: boolean
  /** Já existe SAÍDA arquivada desta empresa (emissora conhecida). */
  knownEmitter: boolean
}

export type SaidaActionKind =
  | 'criar-pendente'
  | 'marcar-baixado'
  | 'marcar-sem-movimento'
  | 'solicitar'
  | 'baixar'
  | 'aguardar-processamento'
  | 'aguardar-retry'
  | 'intervencao'
  | 'pular-sem-certificado'
  | 'concluido'

export interface SaidaDecision {
  kind: SaidaActionKind
  companyId: string
  cnpj: string
  competencia: string
  reason: string
  /** Prioridade de execução no portal (menor primeiro). */
  priority: number
}

export interface DecideSaidaInput {
  companies: SaidaCompanyFacts[]
  coverage: DfeSaidaCoverage[]
  /** SAÍDA arquivada por empresa×competência (`companyId|AAAA-MM` → qtd). */
  docsByCompanyMonth: ReadonlyMap<string, number>
  nowMs: number
  monthsBack?: number
}

function parseMs(iso: string | null): number {
  if (!iso) return 0
  const t = Date.parse(iso)
  return Number.isFinite(t) ? t : 0
}

export function decideSaidaActions(input: DecideSaidaInput): SaidaDecision[] {
  const { companies, coverage, docsByCompanyMonth, nowMs } = input
  const windowMonths = coverageWindow(nowMs, input.monthsBack ?? SAIDA_PROBE_MONTHS_BACK)
  const byKey = new Map(
    coverage.map((r) => [`${r.companyId}|${r.cnpj}|${r.competencia}`, r] as const),
  )
  const decisions: SaidaDecision[] = []

  for (const company of companies) {
    if (!company.active) continue
    const push = (kind: SaidaActionKind, competencia: string, reason: string, priority: number) => {
      decisions.push({
        kind,
        companyId: company.companyId,
        cnpj: company.cnpj,
        competencia,
        reason,
        priority,
      })
    }

    if (!company.cnpj || company.cnpj.length !== 14) {
      push(
        'pular-sem-certificado',
        windowMonths[windowMonths.length - 1]!,
        'empresa sem CNPJ-âncora de 14 dígitos para coletar emitidas',
        99,
      )
      continue
    }
    if (!company.hasCertificate) {
      push(
        'pular-sem-certificado',
        windowMonths[windowMonths.length - 1]!,
        'nenhum e-CNPJ válido vinculado à empresa no cofre',
        98,
      )
      continue
    }

    // Janela automática + meses históricos enfileirados pelo usuário
    // (recuperação de períodos passados). Sem isso, linhas antigas da
    // cobertura ficariam para sempre fora das decisões.
    const extraMonths = coverage
      .filter(
        (r) =>
          r.companyId === company.companyId &&
          r.cnpj === company.cnpj &&
          !windowMonths.includes(r.competencia),
      )
      .map((r) => r.competencia)
      .sort()
    const monthsForCompany = [...windowMonths, ...extraMonths]

    for (const competencia of monthsForCompany) {
      const row = byKey.get(`${company.companyId}|${company.cnpj}|${competencia}`)
      const docs = docsByCompanyMonth.get(`${company.companyId}|${competencia}`) ?? 0

      if (!row) {
        if (docs > 0)
          push(
            'marcar-baixado',
            competencia,
            'SAÍDA já arquivada para a competência (importação/portal anterior)',
            0,
          )
        else push('criar-pendente', competencia, 'competência sem cobertura de emitidas', 5)
        continue
      }

      // Documento presente sempre vence o estado (autocorreção).
      if (docs > 0 && row.status !== 'baixado') {
        push(
          'marcar-baixado',
          competencia,
          `${docs} nota(s) de saída já arquivada(s) para a competência`,
          0,
        )
        continue
      }

      if (row.status === 'baixado') {
        if (docs > 0) {
          push('concluido', competencia, `${docs} nota(s) de saída arquivada(s)`, 90)
        } else if (company.knownEmitter && row.attempts < 2) {
          push(
            'solicitar',
            competencia,
            'reparo: competência baixada sem documentos de empresa emissora conhecida',
            1,
          )
        } else {
          push(
            'marcar-sem-movimento',
            competencia,
            'download concluído sem documentos (tentativas esgotadas ou empresa não emissora)',
            10,
          )
        }
        continue
      }

      if (row.status === 'sem-movimento') {
        push('concluido', competencia, 'sem movimento de emitidas confirmado', 90)
        continue
      }

      if (row.attempts >= SAIDA_MAX_ATTEMPTS && row.status === 'erro') {
        push(
          'intervencao',
          competencia,
          `portal falhou em ${row.attempts} tentativas — verificar certificado/portal manualmente`,
          95,
        )
        continue
      }

      const retryDue = !row.nextRetryAt || parseMs(row.nextRetryAt) <= nowMs
      if (!retryDue) {
        push('aguardar-retry', competencia, `próxima tentativa de portal às ${row.nextRetryAt}`, 80)
        continue
      }

      const isCurrentWindow = windowMonths.includes(competencia)
      if (row.status === 'solicitado') {
        if (row.lastStep === 'baixar') {
          // Download já foi disparado: se nada chegou, tenta baixar de novo.
          // Re-solicitar reiniciaria a espera de 48 h e duplicaria o pedido.
          if (row.attempts < SAIDA_MAX_ATTEMPTS) {
            push(
              'baixar',
              competencia,
              'download anterior sem documentos — nova tentativa de download',
              isCurrentWindow ? 0 : 5,
            )
          } else {
            push(
              'marcar-sem-movimento',
              competencia,
              'download concluído sem documentos após o limite de tentativas',
              10,
            )
          }
        } else if (nowMs - parseMs(row.requestedAt) < SAIDA_SIGET_PROCESSING_MS) {
          push(
            'aguardar-processamento',
            competencia,
            'SEFAZ ainda processando a solicitação (SIGET leva até ~48h)',
            70,
          )
        } else {
          push(
            'baixar',
            competencia,
            'prazo de processamento da SEFAZ decorrido — baixar XMLs solicitados',
            isCurrentWindow ? 0 : 5,
          )
        }
        continue
      }

      // Linhas legadas com falha no download: tentar baixar de novo em vez de
      // re-solicitar (mesma regra do estado "solicitado" acima).
      if (row.status === 'erro' && row.lastStep === 'baixar') {
        push(
          'baixar',
          competencia,
          'falha anterior no download — nova tentativa de download',
          isCurrentWindow ? 0 : 5,
        )
        continue
      }

      // pendente ou erro com retry devido
      const isCurrentMonth = competencia === windowMonths[windowMonths.length - 1]
      // Janela automática (mês corrente + 2) fura a fila do histórico: um
      // período de 240 meses nunca pode atrasar a operação do mês corrente.
      const prioridadeFila = isCurrentWindow ? 1 : 6
      if (company.knownEmitter) {
        push(
          'solicitar',
          competencia,
          isCurrentMonth
            ? 'empresa emissora: coleta do mês corrente'
            : 'empresa emissora: fechamento da competência anterior',
          prioridadeFila,
        )
      } else {
        push(
          'solicitar',
          competencia,
          'sondagem de emitidas (empresa ainda sem SAÍDA arquivada conhecida)',
          isCurrentWindow ? 4 : 7,
        )
      }
    }
  }

  return decisions.sort(
    (a, b) => a.priority - b.priority || a.competencia.localeCompare(b.competencia),
  )
}
