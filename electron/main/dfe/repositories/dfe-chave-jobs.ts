import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeChaveJobs } from '../../db/schema'
import type { DfeChaveJobRow } from '../../db/schema'
import { registrar } from './dfe-fila-tentativas'

/**
 * Fila durável de recuperação de NF-e por chave de acesso.
 *
 * O usuário cola ou importa chaves de períodos passados; cada chave vira uma
 * linha com estado, tentativas e backoff. O orquestrador
 * (`dfe-chave-recovery.ts`) é o único consumidor e grava o resultado aqui —
 * nada vive só em memória, então fechar o app não perde pedido.
 */
export type DfeChaveJobStatus =
  | 'pendente'
  | 'consultando'
  | 'baixado'
  | 'evento'
  | 'aguardando_ciencia'
  | 'sem_acesso'
  | 'nao_distribuivel'
  | 'portal'
  | 'bloqueado'
  | 'nao_encontrado'
  | 'requer_humano'
  | 'erro'
  | 'cancelado'

export const DFE_CHAVE_TERMINAL_STATUSES: readonly DfeChaveJobStatus[] = [
  'baixado',
  'evento',
  'nao_encontrado',
  'cancelado',
]

export interface DfeChaveJob {
  id: string
  companyId: string
  cnpj: string
  chaveAcesso: string
  ambiente: string
  status: DfeChaveJobStatus
  origem: string
  attempts: number
  nextRetryAt: string | null
  lastError: string | null
  cstat: string | null
  documentId: string | null
  createdAt: string
  updatedAt: string
}

function map(row: DfeChaveJobRow): DfeChaveJob {
  return {
    id: row.id,
    companyId: row.companyId,
    cnpj: row.cnpj,
    chaveAcesso: row.chaveAcesso,
    ambiente: row.ambiente ?? 'producao',
    status: (row.status as DfeChaveJobStatus) ?? 'pendente',
    origem: row.origem,
    attempts: row.attempts ?? 0,
    nextRetryAt: row.nextRetryAt ?? null,
    lastError: row.lastError ?? null,
    cstat: row.cstat ?? null,
    documentId: row.documentId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Chave de NF-e: exatamente 44 dígitos (a NFS-e tem 50 alfanuméricos e não entra aqui). */
export function normalizeChaveNfe(value: string | null | undefined): string | null {
  const digits = (value ?? '').replace(/\D/g, '')
  return digits.length === 44 ? digits : null
}

/** Extrai competência (AAAA-MM) do AAMM embutido na chave de acesso. */
export function competenciaFromChave(chaveAcesso: string): string | null {
  const digits = (chaveAcesso ?? '').replace(/\D/g, '')
  if (digits.length !== 44) return null
  const aa = Number(digits.slice(2, 4))
  const mm = Number(digits.slice(4, 6))
  if (!Number.isInteger(aa) || !Number.isInteger(mm) || mm < 1 || mm > 12) return null
  // NF-e existe desde 2006: AAMM com AA < 50 é 20xx; 5x+ seria 19xx (legado).
  const ano = aa < 50 ? 2000 + aa : 1900 + aa
  return `${ano}-${String(mm).padStart(2, '0')}`
}

/**
 * Separa chaves válidas das inválidas de um texto colado (linhas, vírgulas,
 * espaços, com ou sem máscara). A ordem é preservada e duplicatas são
 * removidas mantendo a primeira ocorrência.
 */
export function parseChavesNfe(text: string): { validas: string[]; invalidas: string[] } {
  const validas: string[] = []
  const invalidas: string[] = []
  const seen = new Set<string>()
  // Uma chave por linha (aceita máscara: "3526 1112 3456 ...") ou várias na
  // mesma linha separadas por vírgula. Espaços dentro do token são máscara.
  for (const linha of (text ?? '').split(/[\r\n;]+/)) {
    for (const token of linha.split(',')) {
      const raw = token.trim()
      if (!raw) continue
      const chave = normalizeChaveNfe(raw)
      if (!chave) {
        invalidas.push(raw.slice(0, 60))
        continue
      }
      if (seen.has(chave)) continue
      seen.add(chave)
      validas.push(chave)
    }
  }
  return { validas, invalidas }
}

export interface EnqueueChavesInput {
  companyId: string
  cnpj: string
  chaves: string[]
  origem?: string
  /** Ambiente da consulta (producao | homologacao). Default producao. */
  ambiente?: string
  /**
   * Reabre job terminal/em espera longa para nova consulta. Default `false`:
   * reenfileirar a mesma chave (ex.: SIGA a cada ronda) NÃO pode zerar
   * tentativas/backoff de um job que já está esperando a janela da SEFAZ.
   */
  reabrir?: boolean
}

export interface EnqueueChavesResult {
  enfileiradas: number
  reabertas: number
  duplicadas: number
  invalidas: string[]
}

/**
 * Enfileira chaves para uma empresa. Idempotente: chave já ativa (não terminal)
 * é duplicada; chave terminal (erro/nao_encontrado/portal) é reaberta como
 * pendente; chave baixada permanece baixada.
 */
export function enqueue(db: AppDatabase, input: EnqueueChavesInput): EnqueueChavesResult {
  const now = new Date().toISOString()
  const ambiente = input.ambiente ?? 'producao'
  const result: EnqueueChavesResult = {
    enfileiradas: 0,
    reabertas: 0,
    duplicadas: 0,
    invalidas: [],
  }
  for (const raw of input.chaves) {
    const chave = normalizeChaveNfe(raw)
    if (!chave) {
      result.invalidas.push((raw ?? '').slice(0, 60))
      continue
    }
    // Insert-first: o caso comum (chave nova) é uma única escrita atômica.
    const inserido = db
      .insert(dfeChaveJobs)
      .values({
        id: randomUUID(),
        companyId: input.companyId,
        cnpj: input.cnpj,
        chaveAcesso: chave,
        ambiente,
        status: 'pendente',
        origem: input.origem ?? 'manual',
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        cstat: null,
        documentId: null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning()
      .get()
    if (inserido) {
      result.enfileiradas += 1
      registrar(db, {
        fila: 'chave',
        jobId: inserido.id,
        companyId: inserido.companyId,
        chaveAcesso: inserido.chaveAcesso,
        evento: 'enfileirado',
        statusAnterior: null,
        statusNovo: 'pendente',
        tentativa: 0,
        motivo: inserido.origem,
        em: now,
      })
      continue
    }
    const existing = db
      .select()
      .from(dfeChaveJobs)
      .where(
        and(
          eq(dfeChaveJobs.companyId, input.companyId),
          eq(dfeChaveJobs.chaveAcesso, chave),
          eq(dfeChaveJobs.ambiente, ambiente),
        ),
      )
      .get()
    if (!existing) continue
    const current = map(existing)
    // Só reabre estados de espera/erro; ativo ou terminal permanece como está.
    // `requer_humano` (captcha) só volta com reabertura explícita: nunca sozinho.
    const reabrivel = [
      'erro',
      'sem_acesso',
      'nao_distribuivel',
      'aguardando_ciencia',
      'bloqueado',
      'portal',
      'requer_humano',
    ].includes(current.status)
    if (!input.reabrir || !reabrivel) {
      result.duplicadas += 1
      continue
    }
    // Reabertura explícita (ação do usuário): zera o estado de tentativa.
    const statusAnterior = current.status
    db.update(dfeChaveJobs)
      .set({
        status: 'pendente',
        attempts: 0,
        nextRetryAt: null,
        lastError: null,
        cstat: null,
        documentId: null,
        updatedAt: now,
      })
      .where(eq(dfeChaveJobs.id, current.id))
      .run()
    registrar(db, {
      fila: 'chave',
      jobId: current.id,
      companyId: current.companyId,
      chaveAcesso: current.chaveAcesso,
      evento: 'reaberto',
      statusAnterior,
      statusNovo: 'pendente',
      tentativa: 0,
      motivo: 'reabertura explícita',
      em: now,
    })
    result.reabertas += 1
  }
  return result
}

export function get(db: AppDatabase, id: string): DfeChaveJob | null {
  const row = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  return row ? map(row) : null
}

/**
 * Job de uma chave específica. O orquestrador endereça o caso por identidade
 * (empresa + chave); a fila é transporte da tentativa, não o agendador.
 */
export function getByCompanyChave(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
  ambiente = 'producao',
): DfeChaveJob | null {
  const row = db
    .select()
    .from(dfeChaveJobs)
    .where(
      and(
        eq(dfeChaveJobs.companyId, companyId),
        eq(dfeChaveJobs.chaveAcesso, chaveAcesso),
        eq(dfeChaveJobs.ambiente, ambiente),
      ),
    )
    .get()
  return row ? map(row) : null
}

export interface ListChavesFilter {
  companyId?: string | null
  status?: DfeChaveJobStatus | 'all'
  limit?: number
}

export function list(db: AppDatabase, filter: ListChavesFilter = {}): DfeChaveJob[] {
  const scope = filter.companyId && filter.companyId !== 'all' ? filter.companyId : null
  const where = [
    ...(scope ? [eq(dfeChaveJobs.companyId, scope)] : []),
    ...(filter.status && filter.status !== 'all' ? [eq(dfeChaveJobs.status, filter.status)] : []),
  ]
  const query = db
    .select()
    .from(dfeChaveJobs)
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(asc(dfeChaveJobs.status), asc(dfeChaveJobs.createdAt))
  const rows = filter.limit ? query.limit(filter.limit).all() : query.all()
  return rows.map(map)
}

export interface DfeChaveJobCounts {
  total: number
  pendentes: number
  processando: number
  baixados: number
  portal: number
  naoEncontrados: number
  requerHumanos: number
  erros: number
  cancelados: number
}

export function counts(db: AppDatabase, companyId?: string | null): DfeChaveJobCounts {
  const scope = companyId && companyId !== 'all' ? companyId : null
  const rows = (
    scope
      ? db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.companyId, scope))
      : db.select().from(dfeChaveJobs)
  ).all()
  const out: DfeChaveJobCounts = {
    total: rows.length,
    pendentes: 0,
    processando: 0,
    baixados: 0,
    portal: 0,
    naoEncontrados: 0,
    requerHumanos: 0,
    erros: 0,
    cancelados: 0,
  }
  for (const row of rows) {
    const status = row.status as DfeChaveJobStatus
    if (status === 'pendente') out.pendentes++
    else if (status === 'consultando') out.processando++
    else if (status === 'baixado') out.baixados++
    else if (status === 'portal') out.portal++
    else if (status === 'nao_encontrado') out.naoEncontrados++
    else if (status === 'requer_humano') out.requerHumanos++
    else if (status === 'erro') out.erros++
    else if (status === 'cancelado') out.cancelados++
  }
  return out
}

/**
 * Predicado dos jobs prontos para rodar: pendentes ou erros com retry vencido.
 * `maxAttempts` impede que um erro TERMINAL (nextRetryAt nulo) volte para a fila
 * a cada execução para sempre. Exportado para que o progresso da UI conte
 * exatamente a mesma fila que o worker vai drenar (nunca uma cópia da regra).
 */
export function dueWhere(nowIso: string, maxAttempts = 5) {
  return or(
    eq(dfeChaveJobs.status, 'pendente'),
    and(
      eq(dfeChaveJobs.status, 'erro'),
      lt(dfeChaveJobs.attempts, maxAttempts),
      or(isNull(dfeChaveJobs.nextRetryAt), lte(dfeChaveJobs.nextRetryAt, nowIso)),
    ),
    // Estados de espera longa (resumo aguardando manifestação, sem acesso
    // 641, modelo não distribuível): tentam de novo com backoff, com teto
    // maior, mas nunca viram loop infinito.
    and(
      inArray(dfeChaveJobs.status, ['aguardando_ciencia', 'sem_acesso', 'nao_distribuivel']),
      lt(dfeChaveJobs.attempts, maxAttempts * 6),
      or(isNull(dfeChaveJobs.nextRetryAt), lte(dfeChaveJobs.nextRetryAt, nowIso)),
    ),
    // `requer_humano` (captcha do SVRS) nunca é devido: só a retomada
    // explícita (`retry`/`enqueue` com `reabrir`) devolve o job à fila.
    // `bloqueado` (SVRS) só reentra quando o bloqueio real (nextRetryAt)
    // vencer: um job antigo não monopoliza a fila.
    and(
      eq(dfeChaveJobs.status, 'bloqueado'),
      lt(dfeChaveJobs.attempts, maxAttempts * 6),
      lte(dfeChaveJobs.nextRetryAt, nowIso),
    ),
  )
}

export function listDue(
  db: AppDatabase,
  nowIso: string,
  limit: number,
  maxAttempts = 5,
): DfeChaveJob[] {
  return db
    .select()
    .from(dfeChaveJobs)
    .where(dueWhere(nowIso, maxAttempts))
    .orderBy(asc(dfeChaveJobs.createdAt))
    .limit(limit)
    .all()
    .map(map)
}

/**
 * Reivindica UM job de forma atômica (CAS por status): dois consumidores
 * concorrentes nunca processam a mesma chave. Devolve false se outro venceu.
 */
export function claim(db: AppDatabase, id: string, nowIso = new Date().toISOString()): boolean {
  const antes = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!antes) return false
  const result = db
    .update(dfeChaveJobs)
    .set({ status: 'consultando', updatedAt: nowIso })
    .where(
      and(
        eq(dfeChaveJobs.id, id),
        inArray(dfeChaveJobs.status, [
          'pendente',
          'erro',
          'aguardando_ciencia',
          'sem_acesso',
          'nao_distribuivel',
          'bloqueado',
        ]),
      ),
    )
    .run()
  const tomou = Number(result.changes ?? 0) > 0
  if (tomou) {
    registrar(db, {
      fila: 'chave',
      jobId: id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      evento: 'reivindicado',
      statusAnterior: antes.status,
      statusNovo: 'consultando',
      tentativa: antes.attempts,
      em: nowIso,
    })
  }
  return tomou
}

/**
 * Devolve à fila jobs presos em "consultando" por uma queda do app. Conta a
 * tentativa: sem isso, uma consulta que derruba o app em loop nunca chega ao
 * limite terminal.
 */
export function resetStaleConsultando(db: AppDatabase, olderThanIso: string): number {
  const stale = db
    .select()
    .from(dfeChaveJobs)
    .where(and(eq(dfeChaveJobs.status, 'consultando'), lte(dfeChaveJobs.updatedAt, olderThanIso)))
    .all()
  const now = new Date().toISOString()
  let recuperados = 0
  for (const row of stale) {
    const attempts = (row.attempts ?? 0) + 1
    // Crash-loop: depois do teto vira DLQ explícita (erro sem retry) em vez de
    // voltar a `pendente` para sempre.
    const terminal = attempts >= 5
    const result = db
      .update(dfeChaveJobs)
      .set({
        status: terminal ? 'erro' : 'pendente',
        attempts,
        nextRetryAt: terminal ? null : row.nextRetryAt,
        lastError: terminal
          ? 'Interrompido repetidamente durante a consulta (recuperado 5x).'
          : row.lastError,
        updatedAt: now,
      })
      // CAS: outro reaper pode ter recuperado a mesma linha entre o select e aqui.
      .where(and(eq(dfeChaveJobs.id, row.id), eq(dfeChaveJobs.status, 'consultando')))
      .run()
    if (Number(result.changes ?? 0) === 0) continue
    recuperados += 1
    registrar(db, {
      fila: 'chave',
      jobId: row.id,
      companyId: row.companyId,
      chaveAcesso: row.chaveAcesso,
      evento: terminal ? 'estacionado' : 'recuperado',
      statusAnterior: 'consultando',
      statusNovo: terminal ? 'erro' : 'pendente',
      tentativa: attempts,
      motivo: terminal
        ? 'Interrompido repetidamente durante a consulta (recuperado 5x).'
        : 'consulta presa por queda do app',
      em: now,
    })
  }
  return recuperados
}

export type DfeChaveJobPatch = Partial<
  Pick<
    DfeChaveJob,
    'status' | 'attempts' | 'nextRetryAt' | 'lastError' | 'cstat' | 'documentId' | 'cnpj'
  >
>

export function patch(db: AppDatabase, id: string, input: DfeChaveJobPatch): DfeChaveJob | null {
  const antes = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!antes) return null
  const agora = new Date().toISOString()
  db.update(dfeChaveJobs)
    .set({ ...input, updatedAt: agora })
    .where(eq(dfeChaveJobs.id, id))
    .run()
  const row = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!row) return null
  if (input.status !== undefined && input.status !== antes.status) {
    registrar(db, {
      fila: 'chave',
      jobId: id,
      companyId: antes.companyId,
      chaveAcesso: antes.chaveAcesso,
      // Captcha estaciona com dono (humano retoma); o resto é transição comum.
      evento: input.status === 'requer_humano' ? 'estacionado' : 'liberado',
      statusAnterior: antes.status,
      statusNovo: input.status,
      tentativa: input.attempts ?? antes.attempts,
      motivo: input.lastError ?? null,
      em: agora,
    })
  }
  return map(row)
}

/**
 * Grava o resultado de uma consulta longa sem sobrescrever um cancelamento
 * feito pelo usuário enquanto o job estava em andamento.
 */
export function patchUnlessCancelled(
  db: AppDatabase,
  id: string,
  input: DfeChaveJobPatch,
): DfeChaveJob | null {
  const row = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!row) return null
  if (row.status === 'cancelado') return map(row)
  return patch(db, id, input)
}

/**
 * Corrige histórico: jobs marcados `sem_acesso`/`nao_distribuivel` por bloqueio
 * de IP do SVRS são transitórios, não falta de acesso. Voltam como
 * `bloqueado` (com a janela) ou `pendente` quando o bloqueio expirou.
 * Idempotente: depois de reclassificados não casam mais com o filtro.
 */
export function reabrirBloqueiosSvrs(
  db: AppDatabase,
  agoraIso: string,
  bloqueadoAte: string | null,
): number {
  const result = db
    .update(dfeChaveJobs)
    .set({
      status: bloqueadoAte ? 'bloqueado' : 'pendente',
      nextRetryAt: bloqueadoAte,
      updatedAt: agoraIso,
    })
    .where(
      and(
        inArray(dfeChaveJobs.status, ['sem_acesso', 'nao_distribuivel']),
        or(
          sql`${dfeChaveJobs.lastError} LIKE '%IP não autorizado%'`,
          sql`${dfeChaveJobs.lastError} LIKE '%múltiplas consultas%'`,
          sql`${dfeChaveJobs.lastError} LIKE '%bloqueado por excesso%'`,
        ),
      ),
    )
    .run()
  return Number(result.changes ?? 0)
}

/**
 * Retomada EXPLÍCITA de um job `requer_humano` da fila de chaves (decisão
 * humana, espelho de `dfe-portal-jobs.retomarRequerHumano`): volta a
 * `pendente` preservando tentativas e o último erro como histórico. O
 * próximo tick tenta de novo; se o SVRS pedir captcha outra vez, o job
 * estaciona de novo — nunca gira em retry automático.
 */
export function retomarRequerHumano(db: AppDatabase, id: string, nowIso: string): boolean {
  const antes = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!antes || antes.status !== 'requer_humano') return false
  const result = db
    .update(dfeChaveJobs)
    .set({ status: 'pendente', nextRetryAt: null, updatedAt: nowIso })
    .where(and(eq(dfeChaveJobs.id, id), eq(dfeChaveJobs.status, 'requer_humano')))
    .run()
  if (Number(result.changes ?? 0) === 0) return false
  registrar(db, {
    fila: 'chave',
    jobId: id,
    companyId: antes.companyId,
    chaveAcesso: antes.chaveAcesso,
    evento: 'reaberto',
    statusAnterior: 'requer_humano',
    statusNovo: 'pendente',
    tentativa: antes.attempts ?? 0,
    motivo: 'retomada manual (requer-humano)',
    em: nowIso,
  })
  return true
}

/** Jobs estacionados aguardando humano, mais antigos primeiro. */
export function listarRequerHumano(
  db: AppDatabase,
  filtro: { companyId?: string | null; limite?: number } = {},
): DfeChaveJob[] {
  const where = [
    eq(dfeChaveJobs.status, 'requer_humano'),
    ...(filtro.companyId ? [eq(dfeChaveJobs.companyId, filtro.companyId)] : []),
  ]
  return db
    .select()
    .from(dfeChaveJobs)
    .where(and(...where))
    .orderBy(asc(dfeChaveJobs.updatedAt))
    .limit(Math.max(1, Math.min(filtro.limite ?? 500, 5000)))
    .all()
    .map(map)
}

export interface GrupoRequerHumanoChave {
  companyId: string
  motivos: string[]
  total: number
  /** Fila de chaves não agenda rechecagem automática: sempre null. */
  proximaVerificacao: string | null
}

/**
 * Agrupamento pronto para a Central (uma linha por empresa): soma dos grupos
 * é o total de `requer_humano` da fila — nenhum job é escondido. Espelho de
 * `agruparRequerHumano` do portal.
 */
export function agruparRequerHumano(db: AppDatabase): GrupoRequerHumanoChave[] {
  const rows = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.status, 'requer_humano')).all()
  const grupos = new Map<string, GrupoRequerHumanoChave>()
  for (const row of rows) {
    const motivo = row.lastError ?? 'sem motivo registrado'
    const atual = grupos.get(row.companyId)
    if (!atual) {
      grupos.set(row.companyId, {
        companyId: row.companyId,
        motivos: [motivo],
        total: 1,
        proximaVerificacao: null,
      })
      continue
    }
    atual.total += 1
    if (!atual.motivos.includes(motivo) && atual.motivos.length < 20) atual.motivos.push(motivo)
  }
  return [...grupos.values()].sort(
    (a, b) => b.total - a.total || a.companyId.localeCompare(b.companyId),
  )
}

/** Empresas com ao menos um job de chave em `requer_humano`. */
export function empresasComRequerHumano(db: AppDatabase): string[] {
  return db
    .selectDistinct({ companyId: dfeChaveJobs.companyId })
    .from(dfeChaveJobs)
    .where(eq(dfeChaveJobs.status, 'requer_humano'))
    .all()
    .map((row) => row.companyId)
}

/** Reabre um job terminal para nova consulta manual. */
export function retry(db: AppDatabase, id: string): DfeChaveJob | null {
  return patch(db, id, {
    status: 'pendente',
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    cstat: null,
    documentId: null,
  })
}

/** Cancela um job ainda não terminal (baixado nunca é cancelado). */
export function cancel(db: AppDatabase, id: string): DfeChaveJob | null {
  const row = db.select().from(dfeChaveJobs).where(eq(dfeChaveJobs.id, id)).get()
  if (!row) return null
  if (map(row).status === 'baixado') return map(row)
  return patch(db, id, { status: 'cancelado', nextRetryAt: null })
}

/** Contagem total (para a barra de progresso do diálogo). */
export function total(db: AppDatabase): number {
  return Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeChaveJobs)
      .get()?.n ?? 0,
  )
}
