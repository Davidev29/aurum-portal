import { and, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeLeases } from '../../db/schema'

/**
 * Lease durável com fencing.
 *
 * A raiz é o CERTIFICADO (um A1 pode servir matriz e filial), não a empresa.
 * Ordem fixa: certificado → partição de sessão → empresa → caso. Todo detentor
 * recebe um token monotônico que valida cada escrita depois; TTL sem fencing
 * permitiria dois donos ao mesmo tempo.
 */

export type DimensaoLease = 'certificado' | 'particao' | 'empresa' | 'caso'

export interface LeaseAdquirido {
  ok: true
  token: number
  expiresEm: string
}

export interface LeaseNegado {
  ok: false
  motivo: 'ocupado'
  dono: string
  expiresEm: string
}

/**
 * Tenta adquirir. Nunca espera: se o detentor atual está vivo, devolve ocupado
 * para o orquestrador reagendar em vez de segurar locks em espera.
 */
export function adquirir(
  db: AppDatabase,
  input: {
    dimensao: DimensaoLease
    chave: string
    dono: string
    agoraIso: string
    ttlMs: number
  },
): LeaseAdquirido | LeaseNegado {
  return db.transaction((tx) => {
    const atual = tx
      .select()
      .from(dfeLeases)
      .where(and(eq(dfeLeases.dimensao, input.dimensao), eq(dfeLeases.chave, input.chave)))
      .get()
    if (atual && atual.expiresEm > input.agoraIso && atual.dono !== input.dono) {
      return {
        ok: false as const,
        motivo: 'ocupado' as const,
        dono: atual.dono,
        expiresEm: atual.expiresEm,
      }
    }
    const token = (atual?.token ?? 0) + 1
    const expiresEm = new Date(Date.parse(input.agoraIso) + input.ttlMs).toISOString()
    tx.insert(dfeLeases)
      .values({
        dimensao: input.dimensao,
        chave: input.chave,
        dono: input.dono,
        token,
        expiresEm,
        heartbeatEm: input.agoraIso,
      })
      .onConflictDoUpdate({
        target: [dfeLeases.dimensao, dfeLeases.chave],
        set: { dono: input.dono, token, expiresEm, heartbeatEm: input.agoraIso },
      })
      .run()
    return { ok: true as const, token, expiresEm }
  })
}

/** Heartbeat: estende o lease só para o dono do token vigente. */
export function renovar(
  db: AppDatabase,
  input: {
    dimensao: DimensaoLease
    chave: string
    dono: string
    token: number
    agoraIso: string
    ttlMs: number
  },
): boolean {
  const expiresEm = new Date(Date.parse(input.agoraIso) + input.ttlMs).toISOString()
  const res = db
    .update(dfeLeases)
    .set({ expiresEm, heartbeatEm: input.agoraIso })
    .where(
      and(
        eq(dfeLeases.dimensao, input.dimensao),
        eq(dfeLeases.chave, input.chave),
        eq(dfeLeases.dono, input.dono),
        eq(dfeLeases.token, input.token),
      ),
    )
    .run()
  return res.changes > 0
}

/** Confirma que o token ainda é dono e não expirou (antes de cada ação externa). */
export function validar(
  db: AppDatabase,
  input: {
    dimensao: DimensaoLease
    chave: string
    dono: string
    token: number
    agoraIso: string
  },
): boolean {
  const row = db
    .select()
    .from(dfeLeases)
    .where(and(eq(dfeLeases.dimensao, input.dimensao), eq(dfeLeases.chave, input.chave)))
    .get()
  return (
    !!row && row.dono === input.dono && row.token === input.token && row.expiresEm > input.agoraIso
  )
}

/** Libera somente o próprio lease (dono + token). */
export function liberar(
  db: AppDatabase,
  input: { dimensao: DimensaoLease; chave: string; dono: string; token: number },
): void {
  db.delete(dfeLeases)
    .where(
      and(
        eq(dfeLeases.dimensao, input.dimensao),
        eq(dfeLeases.chave, input.chave),
        eq(dfeLeases.dono, input.dono),
        eq(dfeLeases.token, input.token),
      ),
    )
    .run()
}

export function estado(
  db: AppDatabase,
  dimensao: DimensaoLease,
  chave: string,
): { dono: string; token: number; expiresEm: string } | null {
  const row = db
    .select()
    .from(dfeLeases)
    .where(and(eq(dfeLeases.dimensao, dimensao), eq(dfeLeases.chave, chave)))
    .get()
  return row ? { dono: row.dono, token: row.token, expiresEm: row.expiresEm } : null
}
