import { eq, inArray } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { dfeInboxItems, dfeNsuControl, dfeQuarantine, dfeServiceNsuControl } from '../db/schema'

/**
 * Reconciliação NSU × persistidos (Frente C2) — leitura pura, sem efeitos
 * colaterais: cruza o cursor de coleta (`ultNsu`/`maxNsu`) com os NSUs
 * efetivamente persistidos no inbox durável e com a quarentena aberta, por
 * chave (companyId, cnpjConsulta, ambiente, service).
 *
 * Cobre NF-e (`dfe_nsu_control`, service='nfe') e CT-e/MDF-e
 * (`dfe_service_nsu_control`). A chave é a união das cursores, dos itens do
 * inbox (trio applied/quarantined/duplicate) e da quarentena aberta — assim
 * uma quarentena sem cursor correspondente também aparece no relatório.
 * `checked` = nº de chaves distintas examinadas.
 *
 * Precedência documentada (evita ruído duplicado por chave):
 * - `lacuna-total`: ultNsu>0 e ZERO itens do trio no inbox. Supersede
 *   `lacuna` e `cursor-ahead` (com zero itens, totalLacunas = ultNsu).
 * - `lacuna`: ultNsu>0, há itens, mas faltam NSUs em 1..ultNsu.
 * - `cursor-ahead`: ultNsu > maior NSU do inbox (com ao menos 1 item).
 *   Informativo: a `lacuna` até ultNsu já cobre o intervalo ausente; o
 *   achado só destaca que o cursor avançou além de qualquer item persistido.
 * - `pendente`, `stale` e `quarantine` são independentes e podem coexistir
 *   com os achados acima na mesma chave.
 */

export type DfeReconciliationKind =
  'lacuna' | 'lacuna-total' | 'cursor-ahead' | 'pendente' | 'stale' | 'quarantine'

export interface DfeReconciliationContagens {
  /** Cursor atual (numérico, a partir do pad-15 persistido). */
  ultNsu: number
  /** Maior NSU informado pela SEFAZ nesta chave. */
  maxNsu: number
  /** Maior NSU presente no inbox (trio applied/quarantined/duplicate); 0 se nenhum. */
  maiorNsuInbox: number
  /** NSUs distintos (>0) presentes no inbox (trio), inclusive acima do cursor. */
  qtdNsusDistintos: number
  /** NSUs ausentes entre 1..ultNsu (0 quando ultNsu=0). */
  totalLacunas: number
  /** Primeiros NSUs ausentes (capado em {@link DFE_RECONCILIATION_LACUNA_LIST_CAP}). */
  lacunas: number[]
  /** maxNsu - ultNsu quando positivo (lotes ainda não coletados); senão 0. */
  pendente: number
  /** Itens em quarentena aberta nesta chave. */
  quarentenaAberta: number
  /** Quarentena aberta agrupada por reasonCode. */
  quarentenaPorReasonCode: Record<string, number>
  /** Última sync do cursor (ISO) ou null quando nunca sincronizou/sem cursor. */
  lastSyncAt: string | null
  /** Idade da última sync em dias completos; null sem lastSyncAt válido. */
  idadeSyncDias: number | null
}

export interface DfeReconciliationFinding {
  companyId: string
  cnpjConsulta: string
  ambiente: string
  service: string
  kind: DfeReconciliationKind
  /** Descrição curta pt-BR, sem segredos, hashes, paths ou chaves de acesso. */
  detalhe: string
  contagens: DfeReconciliationContagens
}

export interface DfeReconciliationReport {
  checked: number
  findings: DfeReconciliationFinding[]
  generatedAtISO: string
}

export interface ReconciliarColetaDfeOptions {
  nowMs?: number
  /** Idade máxima da última sync antes de `stale` (horas). Default 72h. */
  staleHours?: number
}

/** Teto da lista de NSUs ausentes embutida em cada achado. */
export const DFE_RECONCILIATION_LACUNA_LIST_CAP = 20
/** Limiar padrão de `stale`: última sync há mais de 72h. */
export const DFE_RECONCILIATION_DEFAULT_STALE_HOURS = 72

/** Status do inbox que contam como "persistido" para a reconciliação. */
const INBOX_PRESENT_STATUSES = ['applied', 'quarantined', 'duplicate'] as const

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

interface ReconciliationKeyState {
  companyId: string
  cnpjConsulta: string
  ambiente: string
  service: string
  cursor: { ultNsu: number; maxNsu: number; lastSyncAt: string | null } | null
  presentNsus: Set<number>
  quarantineByReasonCode: Map<string, number>
}

function parseNsu(value: string | null | undefined): number {
  const digits = (value ?? '').replace(/\D/g, '')
  if (!digits) return 0
  const parsed = Number(digits)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function normalizeCnpjConsulta(value: string | null | undefined): string {
  const raw = (value ?? '').trim()
  const digits = raw.replace(/\D/g, '')
  return digits || raw
}

function keyId(
  state: Pick<ReconciliationKeyState, 'companyId' | 'cnpjConsulta' | 'ambiente' | 'service'>,
): string {
  return [state.companyId, state.cnpjConsulta, state.ambiente, state.service].join('\u001f')
}

function compareKeys(
  a: Pick<ReconciliationKeyState, 'companyId' | 'cnpjConsulta' | 'ambiente' | 'service'>,
  b: Pick<ReconciliationKeyState, 'companyId' | 'cnpjConsulta' | 'ambiente' | 'service'>,
): number {
  return (
    a.companyId.localeCompare(b.companyId) ||
    a.cnpjConsulta.localeCompare(b.cnpjConsulta) ||
    a.ambiente.localeCompare(b.ambiente) ||
    a.service.localeCompare(b.service)
  )
}

/**
 * Calcula as lacunas em 1..ultNsu sem iterar o intervalo inteiro: caminha
 * pelos presentes ordenados (dentro do intervalo) e coleta os trechos
 * ausentes até o teto da lista. O total é aritmético (ultNsu - presentes
 * no intervalo), então ultNsu enorme não vira laço.
 */
function computeLacunas(
  presentSortedInRange: number[],
  ultNsu: number,
): { totalLacunas: number; lacunas: number[] } {
  if (ultNsu <= 0) return { totalLacunas: 0, lacunas: [] }
  const lacunas: number[] = []
  const pushGapUntil = (fromInclusive: number, toInclusive: number): void => {
    for (
      let gap = fromInclusive;
      gap <= toInclusive && lacunas.length < DFE_RECONCILIATION_LACUNA_LIST_CAP;
      gap++
    ) {
      lacunas.push(gap)
    }
  }
  let expected = 1
  for (const nsu of presentSortedInRange) {
    if (nsu > expected) pushGapUntil(expected, nsu - 1)
    if (nsu + 1 > expected) expected = nsu + 1
    if (expected > ultNsu) break
  }
  if (expected <= ultNsu) pushGapUntil(expected, ultNsu)
  return { totalLacunas: ultNsu - presentSortedInRange.length, lacunas }
}

/**
 * Reconcilia cursor × inbox × quarentena de todas as chaves conhecidas.
 * Puro de leitura: não escreve, não avança cursor, não resolve quarentena.
 * Bancos parciais (pré-v33/v34, sem alguma tabela) degradam para o que
 * existir em vez de lançar — quem chama (worker) ainda isola em try/catch.
 */
export function reconciliarColetaDfe(
  db: AppDatabase,
  opts: ReconciliarColetaDfeOptions = {},
): DfeReconciliationReport {
  const nowMs = opts.nowMs ?? Date.now()
  const staleHours =
    opts.staleHours !== undefined && Number.isFinite(opts.staleHours) && opts.staleHours >= 0
      ? opts.staleHours
      : DFE_RECONCILIATION_DEFAULT_STALE_HOURS
  const staleThresholdMs = staleHours * HOUR_MS

  const states = new Map<string, ReconciliationKeyState>()
  const stateFor = (input: {
    companyId: string
    cnpjConsulta: string
    ambiente: string
    service: string
  }): ReconciliationKeyState => {
    const id = keyId(input)
    let state = states.get(id)
    if (!state) {
      state = { ...input, cursor: null, presentNsus: new Set(), quarantineByReasonCode: new Map() }
      states.set(id, state)
    }
    return state
  }

  // Cursores NF-e (service canônico do inbox/sync: 'nfe').
  try {
    for (const row of db.select().from(dfeNsuControl).all()) {
      const state = stateFor({
        companyId: row.companyId,
        cnpjConsulta: normalizeCnpjConsulta(row.cnpj),
        ambiente: row.ambiente,
        service: 'nfe',
      })
      state.cursor = {
        ultNsu: parseNsu(row.ultNsu),
        maxNsu: parseNsu(row.maxNsu),
        lastSyncAt: row.lastSyncAt ?? null,
      }
    }
  } catch {
    // Sem dfe_nsu_control consultável: demais fontes seguem.
  }

  // Cursores CT-e/MDF-e (service próprio por Ambiente Nacional).
  try {
    for (const row of db.select().from(dfeServiceNsuControl).all()) {
      const state = stateFor({
        companyId: row.companyId,
        cnpjConsulta: normalizeCnpjConsulta(row.cnpj),
        ambiente: row.ambiente,
        service: row.service,
      })
      state.cursor = {
        ultNsu: parseNsu(row.ultNsu),
        maxNsu: parseNsu(row.maxNsu),
        lastSyncAt: row.lastSyncAt ?? null,
      }
    }
  } catch {
    // Banco pré-v33 (sem a tabela de serviço): NF-e já coberta acima.
  }

  // Inbox: só o trio conta como persistido ('received' é trânsito de infra,
  // não evidência de coleta concluída — segue nos contadores do worker).
  try {
    const inboxRows = db
      .select({
        companyId: dfeInboxItems.companyId,
        cnpjConsulta: dfeInboxItems.cnpjConsulta,
        service: dfeInboxItems.service,
        ambiente: dfeInboxItems.ambiente,
        nsu: dfeInboxItems.nsu,
      })
      .from(dfeInboxItems)
      .where(inArray(dfeInboxItems.status, [...INBOX_PRESENT_STATUSES]))
      .all()
    for (const row of inboxRows) {
      const state = stateFor({
        companyId: row.companyId,
        cnpjConsulta: normalizeCnpjConsulta(row.cnpjConsulta),
        ambiente: row.ambiente,
        service: row.service,
      })
      const nsu = parseNsu(row.nsu)
      if (nsu > 0) state.presentNsus.add(nsu)
    }
  } catch {
    // Banco pré-v34 (sem inbox durável): só cursores/quarentena falam.
  }

  // Quarentena aberta por reasonCode (resolvidos não contam).
  try {
    const quarantineRows = db
      .select({
        companyId: dfeQuarantine.companyId,
        cnpjConsulta: dfeQuarantine.cnpjConsulta,
        service: dfeQuarantine.service,
        ambiente: dfeQuarantine.ambiente,
        reasonCode: dfeQuarantine.reasonCode,
      })
      .from(dfeQuarantine)
      .where(eq(dfeQuarantine.status, 'open'))
      .all()
    for (const row of quarantineRows) {
      const state = stateFor({
        companyId: row.companyId,
        cnpjConsulta: normalizeCnpjConsulta(row.cnpjConsulta),
        ambiente: row.ambiente,
        service: row.service,
      })
      const reasonCode = row.reasonCode?.trim() ? row.reasonCode.trim() : 'unknown'
      state.quarantineByReasonCode.set(
        reasonCode,
        (state.quarantineByReasonCode.get(reasonCode) ?? 0) + 1,
      )
    }
  } catch {
    // Banco pré-v34 (sem quarentena): inbox/cursores já cobertos.
  }

  const findings: DfeReconciliationFinding[] = []
  const orderedStates = [...states.values()].sort(compareKeys)

  for (const state of orderedStates) {
    const ultNsu = state.cursor?.ultNsu ?? 0
    const maxNsu = state.cursor?.maxNsu ?? 0
    const lastSyncAt = state.cursor?.lastSyncAt ?? null
    const presentSorted = [...state.presentNsus].sort((a, b) => a - b)
    const maiorNsuInbox = presentSorted.length > 0 ? presentSorted[presentSorted.length - 1]! : 0
    const presentInRange = ultNsu > 0 ? presentSorted.filter((nsu) => nsu <= ultNsu) : []
    const { totalLacunas, lacunas } = computeLacunas(presentInRange, ultNsu)
    const pendente = maxNsu > ultNsu ? maxNsu - ultNsu : 0
    const quarentenaAberta = [...state.quarantineByReasonCode.values()].reduce(
      (sum, n) => sum + n,
      0,
    )
    const lastSyncMs = lastSyncAt ? Date.parse(lastSyncAt) : Number.NaN
    const hasLastSync = Number.isFinite(lastSyncMs)
    const idadeSyncDias = hasLastSync ? Math.floor((nowMs - lastSyncMs) / DAY_MS) : null
    const isStale = hasLastSync && nowMs - lastSyncMs > staleThresholdMs

    const buildContagens = (): DfeReconciliationContagens => ({
      ultNsu,
      maxNsu,
      maiorNsuInbox,
      qtdNsusDistintos: state.presentNsus.size,
      totalLacunas,
      lacunas: [...lacunas],
      pendente,
      quarentenaAberta,
      quarentenaPorReasonCode: Object.fromEntries(
        [...state.quarantineByReasonCode.entries()].sort(([a], [b]) => a.localeCompare(b)),
      ),
      lastSyncAt,
      idadeSyncDias,
    })
    const push = (kind: DfeReconciliationKind, detalhe: string): void => {
      findings.push({
        companyId: state.companyId,
        cnpjConsulta: state.cnpjConsulta,
        ambiente: state.ambiente,
        service: state.service,
        kind,
        detalhe,
        contagens: buildContagens(),
      })
    }

    // Lacunas (precedência: lacuna-total supersede lacuna + cursor-ahead).
    if (ultNsu > 0 && state.presentNsus.size === 0) {
      push(
        'lacuna-total',
        `cursor em ${ultNsu} sem nenhum item persistido no inbox (applied/quarantined/duplicate)`,
      )
    } else {
      if (ultNsu > 0 && totalLacunas > 0) {
        push(
          'lacuna',
          `${totalLacunas} NSU(s) ausente(s) entre 1 e ${ultNsu} (maior no inbox: ${maiorNsuInbox})`,
        )
      }
      if (ultNsu > maiorNsuInbox && state.presentNsus.size > 0) {
        push(
          'cursor-ahead',
          `cursor ${ultNsu} à frente do maior NSU persistido ${maiorNsuInbox} (informativo; lacunas até ultNsu já cobrem o intervalo)`,
        )
      }
    }

    if (pendente > 0) {
      push(
        'pendente',
        `cursor ${ultNsu} atrás do maxNSU ${maxNsu} (${pendente} NSU(s) pendente(s) de coleta)`,
      )
    }

    if (isStale) {
      push(
        'stale',
        `última sync há ${idadeSyncDias ?? 0} dia(s) em ${lastSyncAt} (limiar de ${staleHours}h)`,
      )
    }

    if (quarentenaAberta > 0) {
      const codes = [...state.quarantineByReasonCode.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, 3)
        .map(([code, count]) => `${code}: ${count}`)
        .join(', ')
      push('quarantine', `${quarentenaAberta} item(ns) em quarentena aberta (${codes})`)
    }
  }

  return {
    checked: orderedStates.length,
    findings,
    generatedAtISO: new Date(nowMs).toISOString(),
  }
}
