import { asc, desc, eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeColetaEventos, type DfeColetaEventoRow } from '../../db/schema'

/**
 * Trilha de evidência append-only e encadeada por hash.
 *
 * Cada linha inclui o hash da anterior; o hash é o SHA-256 do JSON canônico do
 * evento (chaves ordenadas) incluindo `hash_prev`. Editar, reordenar ou remover
 * linhas no meio quebra a cadeia; remover a última é detectado pela âncora
 * diária externa. Triggers de banco recusam UPDATE/DELETE.
 */

export const HASH_GENESIS = 'GENESIS'

export interface AppendEventoInput {
  casoId: string
  eventoChave: string
  agente: string
  agenteVersao: string
  acao: string
  desfecho: string
  classeErro?: string | null
  detalhe?: Record<string, unknown> | null
  hashDocumento?: string | null
  chaveAcesso?: string | null
  protocolo?: string | null
  correlationId?: string | null
  sessionId?: string | null
  ntpOffsetMs?: number | null
  ocorridoEm: string
}

export interface EventoPersistido {
  seq: number
  hash: string
}

/** JSON canônico: chaves ordenadas em todos os níveis. */
export function jsonCanonico(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => jsonCanonico(v)).join(',')}]`
  const obj = value as Record<string, unknown>
  const chaves = Object.keys(obj).sort()
  return `{${chaves.map((k) => `${JSON.stringify(k)}:${jsonCanonico(obj[k])}`).join(',')}}`
}

export function hashEvento(evento: Record<string, unknown>, hashPrev: string): string {
  return createHash('sha256')
    .update(jsonCanonico({ ...evento, hash_prev: hashPrev }))
    .digest('hex')
}

/**
 * Anexa um evento de forma atômica: lê o topo da cadeia, calcula o hash e
 * insere. better-sqlite3 serializa a transação no processo.
 */
export function append(db: AppDatabase, input: AppendEventoInput): EventoPersistido {
  return db.transaction((tx) => {
    const ultimo = tx
      .select({ hash: dfeColetaEventos.hash })
      .from(dfeColetaEventos)
      .orderBy(desc(dfeColetaEventos.seq))
      .limit(1)
      .get()
    const hashPrev = ultimo?.hash ?? HASH_GENESIS
    const conteudo = {
      caso_id: input.casoId,
      evento_chave: input.eventoChave,
      agente: input.agente,
      agente_versao: input.agenteVersao,
      acao: input.acao,
      desfecho: input.desfecho,
      classe_erro: input.classeErro ?? null,
      detalhe: input.detalhe ?? null,
      hash_documento: input.hashDocumento ?? null,
      chave_acesso: input.chaveAcesso ?? null,
      protocolo: input.protocolo ?? null,
      correlation_id: input.correlationId ?? null,
      session_id: input.sessionId ?? null,
      ntp_offset_ms: input.ntpOffsetMs ?? null,
      ocorrido_em: input.ocorridoEm,
    }
    const hash = hashEvento(conteudo, hashPrev)
    const res = tx
      .insert(dfeColetaEventos)
      .values({
        casoId: input.casoId,
        eventoChave: input.eventoChave,
        agente: input.agente,
        agenteVersao: input.agenteVersao,
        acao: input.acao,
        desfecho: input.desfecho,
        classeErro: input.classeErro ?? null,
        detalhe: input.detalhe ? jsonCanonico(input.detalhe) : null,
        hashDocumento: input.hashDocumento ?? null,
        chaveAcesso: input.chaveAcesso ?? null,
        protocolo: input.protocolo ?? null,
        correlationId: input.correlationId ?? null,
        sessionId: input.sessionId ?? null,
        ntpOffsetMs: input.ntpOffsetMs ?? null,
        ocorridoEm: input.ocorridoEm,
        hashPrev,
        hash,
      })
      .run()
    return { seq: Number(res.lastInsertRowid), hash }
  })
}

export function listarPorCaso(db: AppDatabase, casoId: string, limite = 200): DfeColetaEventoRow[] {
  return db
    .select()
    .from(dfeColetaEventos)
    .where(eq(dfeColetaEventos.casoId, casoId))
    .orderBy(desc(dfeColetaEventos.seq))
    .limit(Math.max(1, Math.min(limite, 1000)))
    .all()
}

export function ultimoDoCaso(db: AppDatabase, casoId: string): DfeColetaEventoRow | null {
  return (
    db
      .select()
      .from(dfeColetaEventos)
      .where(eq(dfeColetaEventos.casoId, casoId))
      .orderBy(desc(dfeColetaEventos.seq))
      .limit(1)
      .get() ?? null
  )
}

export interface VerificacaoCadeia {
  ok: boolean
  verificados: number
  quebradoEm: number | null
  motivo: string | null
}

/**
 * Recomputa a cadeia inteira do banco. Qualquer linha alterada, reordenada ou
 * removida no meio é apontada pelo seq onde a divergência aparece. A remoção
 * da última linha exige a âncora externa (ver `ancorarTopo`).
 */
export function verificarCadeia(db: AppDatabase): VerificacaoCadeia {
  const linhas = db.select().from(dfeColetaEventos).orderBy(asc(dfeColetaEventos.seq)).all()
  let hashPrev = HASH_GENESIS
  let verificados = 0
  for (const linha of linhas) {
    if (linha.hashPrev !== hashPrev) {
      return {
        ok: false,
        verificados,
        quebradoEm: linha.seq,
        motivo: 'hash_prev não corresponde à linha anterior',
      }
    }
    const conteudo = {
      caso_id: linha.casoId,
      evento_chave: linha.eventoChave,
      agente: linha.agente,
      agente_versao: linha.agenteVersao,
      acao: linha.acao,
      desfecho: linha.desfecho,
      classe_erro: linha.classeErro,
      detalhe: linha.detalhe ? JSON.parse(linha.detalhe) : null,
      hash_documento: linha.hashDocumento,
      chave_acesso: linha.chaveAcesso,
      protocolo: linha.protocolo,
      correlation_id: linha.correlationId,
      session_id: linha.sessionId,
      ntp_offset_ms: linha.ntpOffsetMs,
      ocorrido_em: linha.ocorridoEm,
    }
    const esperado = hashEvento(conteudo, hashPrev)
    if (esperado !== linha.hash) {
      return { ok: false, verificados, quebradoEm: linha.seq, motivo: 'hash da linha divergente' }
    }
    hashPrev = linha.hash
    verificados += 1
  }
  return { ok: true, verificados, quebradoEm: null, motivo: null }
}

/** Topo atual da cadeia para ancoragem externa diária. */
export function topo(db: AppDatabase): { seq: number; hash: string } | null {
  const row = db
    .select({ seq: dfeColetaEventos.seq, hash: dfeColetaEventos.hash })
    .from(dfeColetaEventos)
    .orderBy(desc(dfeColetaEventos.seq))
    .limit(1)
    .get()
  return row ? { seq: row.seq, hash: row.hash } : null
}
