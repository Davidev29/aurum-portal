import { and, asc, eq, inArray, lte, or, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeStatusChecks } from '../../db/schema'
import type { DfeStatusCheckRow } from '../../db/schema'

/**
 * Agenda durável da verificação de status (consSitNFe) por empresa × chave ×
 * ambiente (v53).
 *
 * - `ensureFromDocuments` projeta todo documento NF-e/NFC-e já arquivado para
 *   uma linha de agenda (idempotente por PK composta).
 * - `claim` é CAS por situação + lease: duas lanes nunca consultam a mesma
 *   chave ao mesmo tempo e um crash libera pelo vencimento do lease.
 * - `situacao` é o veredito da última consulta; `proxima_consulta_at` nula =
 *   terminal (cancelada/denegada/inexistente), sem reconsulta em vão.
 */
export type DfeStatusCheckSituacao =
  | 'pendente'
  | 'consultando'
  | 'autorizada'
  | 'cancelada'
  | 'denegada'
  | 'inexistente'
  | 'bloqueada'
  | 'erro'

export interface DfeStatusCheck {
  companyId: string
  chaveAcesso: string
  ambiente: string
  modelo: string | null
  cnpjConsulta: string | null
  situacao: DfeStatusCheckSituacao
  cstat: string | null
  xmotivo: string | null
  nprot: string | null
  dhRecbto: string | null
  ultimaConsultaAt: string | null
  proximaConsultaAt: string | null
  attempts: number
  lastError: string | null
  lockedAt: string | null
  lockedUntil: string | null
  createdAt: string
  updatedAt: string
}

function map(row: DfeStatusCheckRow): DfeStatusCheck {
  return {
    companyId: row.companyId,
    chaveAcesso: row.chaveAcesso,
    ambiente: row.ambiente,
    modelo: row.modelo ?? null,
    cnpjConsulta: row.cnpjConsulta ?? null,
    situacao: (row.situacao as DfeStatusCheckSituacao) ?? 'pendente',
    cstat: row.cstat ?? null,
    xmotivo: row.xmotivo ?? null,
    nprot: row.nprot ?? null,
    dhRecbto: row.dhRecbto ?? null,
    ultimaConsultaAt: row.ultimaConsultaAt ?? null,
    proximaConsultaAt: row.proximaConsultaAt ?? null,
    attempts: row.attempts ?? 0,
    lastError: row.lastError ?? null,
    lockedAt: row.lockedAt ?? null,
    lockedUntil: row.lockedUntil ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Projeta os documentos já arquivados (NF-e/NFC-e) na agenda. Idempotente:
 * `ON CONFLICT DO NOTHING` nunca rebaixa uma linha existente.
 */
export function ensureFromDocuments(db: AppDatabase, nowIso: string): void {
  db.run(sql`
    INSERT INTO dfe_status_checks (
      company_id, chave_acesso, ambiente, modelo, situacao,
      proxima_consulta_at, created_at, updated_at
    )
    SELECT company_id, chave_acesso, 'producao', modelo, 'pendente',
           ${nowIso}, ${nowIso}, ${nowIso}
      FROM dfe_documents
     WHERE length(chave_acesso) = 44
       AND substr(chave_acesso, 21, 2) IN ('55', '65')
    ON CONFLICT DO NOTHING
  `)
}

export function listDue(db: AppDatabase, nowIso: string, limit: number): DfeStatusCheck[] {
  return db
    .select()
    .from(dfeStatusChecks)
    .where(
      or(
        and(
          inArray(dfeStatusChecks.situacao, ['pendente', 'erro', 'bloqueada']),
          or(
            lte(dfeStatusChecks.proximaConsultaAt, nowIso),
            sql`${dfeStatusChecks.proximaConsultaAt} IS NULL`,
          ),
        ),
        and(eq(dfeStatusChecks.situacao, 'consultando'), lte(dfeStatusChecks.lockedUntil, nowIso)),
      ),
    )
    .orderBy(asc(dfeStatusChecks.proximaConsultaAt))
    .limit(limit)
    .all()
    .map(map)
}

/** Linha da agenda de uma chave específica (endereçada pelo orquestrador). */
export function getPorChave(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
  ambiente = 'producao',
): DfeStatusCheck | null {
  const row = db
    .select()
    .from(dfeStatusChecks)
    .where(
      and(
        eq(dfeStatusChecks.companyId, companyId),
        eq(dfeStatusChecks.chaveAcesso, chaveAcesso),
        eq(dfeStatusChecks.ambiente, ambiente),
      ),
    )
    .get()
  return row ? map(row) : null
}

/** Assume a linha com CAS + lease. Devolve false quando outra lane venceu. */ export function claim(
  db: AppDatabase,
  check: Pick<DfeStatusCheck, 'companyId' | 'chaveAcesso' | 'ambiente'>,
  nowIso: string,
  leaseMs: number,
): boolean {
  const until = new Date(Date.parse(nowIso) + leaseMs).toISOString()
  const result = db
    .update(dfeStatusChecks)
    .set({ situacao: 'consultando', lockedAt: nowIso, lockedUntil: until, updatedAt: nowIso })
    .where(
      and(
        eq(dfeStatusChecks.companyId, check.companyId),
        eq(dfeStatusChecks.chaveAcesso, check.chaveAcesso),
        eq(dfeStatusChecks.ambiente, check.ambiente),
        or(
          inArray(dfeStatusChecks.situacao, ['pendente', 'erro', 'bloqueada']),
          and(
            eq(dfeStatusChecks.situacao, 'consultando'),
            lte(dfeStatusChecks.lockedUntil, nowIso),
          ),
        ),
      ),
    )
    .run()
  return Number(result.changes ?? 0) > 0
}

export interface ReleaseStatusCheckPatch {
  situacao: DfeStatusCheckSituacao
  cnpjConsulta?: string | null
  cstat?: string | null
  xmotivo?: string | null
  nprot?: string | null
  dhRecbto?: string | null
  proximaConsultaAt?: string | null
  attempts?: number
  lastError?: string | null
}

/** Grava o veredito e libera o lease (sempre limpa o lock). */
export function release(
  db: AppDatabase,
  check: Pick<DfeStatusCheck, 'companyId' | 'chaveAcesso' | 'ambiente'>,
  patch: ReleaseStatusCheckPatch,
  nowIso = new Date().toISOString(),
): void {
  db.update(dfeStatusChecks)
    .set({
      situacao: patch.situacao,
      cnpjConsulta: patch.cnpjConsulta ?? undefined,
      cstat: patch.cstat ?? undefined,
      xmotivo: patch.xmotivo ?? undefined,
      nprot: patch.nprot ?? undefined,
      dhRecbto: patch.dhRecbto ?? undefined,
      proximaConsultaAt: patch.proximaConsultaAt ?? null,
      attempts: patch.attempts ?? undefined,
      lastError: patch.lastError ?? null,
      ultimaConsultaAt: nowIso,
      lockedAt: null,
      lockedUntil: null,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(dfeStatusChecks.companyId, check.companyId),
        eq(dfeStatusChecks.chaveAcesso, check.chaveAcesso),
        eq(dfeStatusChecks.ambiente, check.ambiente),
      ),
    )
    .run()
}

/** Devolve à fila linhas presas em `consultando` por crash. */
export function recoverStale(db: AppDatabase, nowIso: string): number {
  const result = db
    .update(dfeStatusChecks)
    .set({
      situacao: 'pendente',
      lockedAt: null,
      lockedUntil: null,
      attempts: sql`${dfeStatusChecks.attempts} + 1`,
      updatedAt: nowIso,
    })
    .where(
      and(eq(dfeStatusChecks.situacao, 'consultando'), lte(dfeStatusChecks.lockedUntil, nowIso)),
    )
    .run()
  return Number(result.changes ?? 0)
}

export function counts(db: AppDatabase): Record<string, number> {
  const out: Record<string, number> = {}
  for (const row of db.select({ situacao: dfeStatusChecks.situacao }).from(dfeStatusChecks).all()) {
    out[row.situacao] = (out[row.situacao] ?? 0) + 1
  }
  return out
}
