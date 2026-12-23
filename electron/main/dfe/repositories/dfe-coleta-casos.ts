import { and, asc, eq, inArray, lte, notInArray, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeColetaCasos, type DfeColetaCasoRow } from '../../db/schema'
import {
  ESTADOS_TERMINAIS,
  estadoEhTerminal,
  identidadeCaso,
  podeTransitar,
  type CasoEstado,
  type CasoResumo,
  type CasoTipo,
} from '../orquestrador/tipos'

/**
 * Ledger único de agendamento da coleta de saída.
 *
 * O `proximoEm` desta tabela é o ÚNICO relógio da autonomia: as filas
 * existentes deixam de decidir quando algo roda e passam a receber a
 * projeção da decisão do orquestrador. `versao` dá concorrência otimista e
 * `lease_token` é o fencing do lease de certificado.
 */

export interface DfeColetaCaso {
  id: string
  tipo: CasoTipo
  companyId: string
  ambiente: string
  chaveAcesso: string | null
  modelo: string | null
  competencia: string | null
  direcao: string | null
  identidade: string
  estado: CasoEstado
  motivo: string | null
  proximoEm: string
  tentativas: number
  leaseToken: number
  lastEventId: number | null
  versao: number
  criadoEm: string
  atualizadoEm: string
}

function map(row: DfeColetaCasoRow): DfeColetaCaso {
  return {
    id: row.id,
    tipo: row.tipo as CasoTipo,
    companyId: row.companyId,
    ambiente: row.ambiente,
    chaveAcesso: row.chaveAcesso ?? null,
    modelo: row.modelo ?? null,
    competencia: row.competencia ?? null,
    direcao: row.direcao ?? null,
    identidade: row.identidade,
    estado: row.estado as CasoEstado,
    motivo: row.motivo ?? null,
    proximoEm: row.proximoEm,
    tentativas: row.tentativas ?? 0,
    leaseToken: row.leaseToken ?? 0,
    lastEventId: row.lastEventId ?? null,
    versao: row.versao ?? 0,
    criadoEm: row.criadoEm,
    atualizadoEm: row.atualizadoEm,
  }
}

export function resumo(caso: DfeColetaCaso): CasoResumo {
  return {
    id: caso.id,
    tipo: caso.tipo,
    companyId: caso.companyId,
    ambiente: caso.ambiente,
    chaveAcesso: caso.chaveAcesso,
    modelo: caso.modelo,
    competencia: caso.competencia,
    direcao: caso.direcao,
    estado: caso.estado,
    tentativas: caso.tentativas,
    versao: caso.versao,
  }
}

export interface EnsureCasoInput {
  tipo: CasoTipo
  companyId: string
  ambiente?: string
  chaveAcesso?: string | null
  modelo?: string | null
  competencia?: string | null
  direcao?: string | null
  /** Primeiro agendamento; default = agora. */
  proximoEm?: string
  motivo?: string | null
}

/** Garante o caso da identidade. Idempotente sob concorrência (unique + no-op). */
export function ensure(
  db: AppDatabase,
  input: EnsureCasoInput,
  agoraIso: string,
): { created: boolean; caso: DfeColetaCaso } {
  const ambiente = input.ambiente ?? 'producao'
  const identidade = identidadeCaso({ ...input, ambiente })
  const existente = db
    .select()
    .from(dfeColetaCasos)
    .where(eq(dfeColetaCasos.identidade, identidade))
    .get()
  if (existente) return { created: false, caso: map(existente) }
  const id = randomUUID()
  db.insert(dfeColetaCasos)
    .values({
      id,
      tipo: input.tipo,
      companyId: input.companyId,
      ambiente,
      chaveAcesso: input.chaveAcesso ?? null,
      modelo: input.modelo ?? null,
      competencia: input.competencia ?? null,
      direcao: input.direcao ?? null,
      identidade,
      estado: 'novo',
      motivo: input.motivo ?? null,
      proximoEm: input.proximoEm ?? agoraIso,
      criadoEm: agoraIso,
      atualizadoEm: agoraIso,
    })
    .onConflictDoNothing()
    .run()
  const salvo = db
    .select()
    .from(dfeColetaCasos)
    .where(eq(dfeColetaCasos.identidade, identidade))
    .get()
  if (!salvo) throw new Error('caso não persistido')
  return { created: salvo.id === id, caso: map(salvo) }
}

export function getById(db: AppDatabase, id: string): DfeColetaCaso | null {
  const row = db.select().from(dfeColetaCasos).where(eq(dfeColetaCasos.id, id)).get()
  return row ? map(row) : null
}

export function getPorIdentidade(db: AppDatabase, identidade: string): DfeColetaCaso | null {
  const row = db
    .select()
    .from(dfeColetaCasos)
    .where(eq(dfeColetaCasos.identidade, identidade))
    .get()
  return row ? map(row) : null
}

/** Casos devidos, mais antigos primeiro. A prioridade fina é da política. */
export function listarDevidos(db: AppDatabase, agoraIso: string, limite = 50): DfeColetaCaso[] {
  return db
    .select()
    .from(dfeColetaCasos)
    .where(
      and(
        lte(dfeColetaCasos.proximoEm, agoraIso),
        notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]),
      ),
    )
    .orderBy(asc(dfeColetaCasos.proximoEm), asc(dfeColetaCasos.id))
    .limit(Math.max(1, Math.min(limite, 500)))
    .all()
    .map(map)
}

/** Todos os casos não-terminais (para materialização e reconciliação). */
export function listarAtivos(db: AppDatabase): DfeColetaCaso[] {
  return db
    .select()
    .from(dfeColetaCasos)
    .where(notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]))
    .all()
    .map(map)
}

/**
 * Claim otimista: incrementa `lease_token` e `versao`. Devolve o token novo ou
 * null quando outro dono venceu a corrida.
 */
export function claim(
  db: AppDatabase,
  id: string,
  versaoEsperada: number,
  agoraIso: string,
): { token: number } | null {
  const atual = getById(db, id)
  if (!atual || atual.versao !== versaoEsperada || estadoEhTerminal(atual.estado)) return null
  const token = atual.leaseToken + 1
  const res = db
    .update(dfeColetaCasos)
    .set({
      leaseToken: token,
      versao: versaoEsperada + 1,
      atualizadoEm: agoraIso,
    })
    .where(and(eq(dfeColetaCasos.id, id), eq(dfeColetaCasos.versao, versaoEsperada)))
    .run()
  return res.changes > 0 ? { token } : null
}

export interface AplicarTransicaoInput {
  id: string
  de: CasoEstado
  para: CasoEstado
  versaoEsperada: number
  agoraIso: string
  motivo?: string | null
  proximoEm?: string
  tentativas?: number
  lastEventId?: number | null
  /**
   * Fencing do lease: quando informado, a transição só acontece se o token
   * vigente do caso for este. Um dono que perdeu o lease não escreve.
   */
  leaseTokenEsperado?: number
}

/**
 * Transição com concorrência otimista e máquina de estados como guarda.
 * Recusa transição inválida em vez de gravar estado impossível.
 *
 * Terminal é write-once na aplicação (o trigger de banco é migração à parte):
 * nenhuma escrita parte de um estado terminal. `estacionado` exige motivo
 * nomeado — estacionar sem motivo é o limbo que o contrato proíbe.
 */
export function aplicarTransicao(db: AppDatabase, input: AplicarTransicaoInput): boolean {
  if (input.de !== input.para && !podeTransitar(input.de, input.para)) return false
  if (estadoEhTerminal(input.de)) return false
  if (input.para === 'estacionado' && !input.motivo?.trim()) return false
  const res = db
    .update(dfeColetaCasos)
    .set({
      estado: input.para,
      motivo: input.motivo ?? null,
      proximoEm: input.proximoEm ?? undefined,
      tentativas: input.tentativas ?? undefined,
      lastEventId: input.lastEventId ?? undefined,
      versao: input.versaoEsperada + 1,
      atualizadoEm: input.agoraIso,
    })
    .where(
      and(
        eq(dfeColetaCasos.id, input.id),
        eq(dfeColetaCasos.versao, input.versaoEsperada),
        eq(dfeColetaCasos.estado, input.de),
        input.leaseTokenEsperado === undefined
          ? undefined
          : eq(dfeColetaCasos.leaseToken, input.leaseTokenEsperado),
      ),
    )
    .run()
  return res.changes > 0
}

/** Reabre um caso estacionado (ou quarentena) para a coleta. */
export function reabrir(
  db: AppDatabase,
  caso: DfeColetaCaso,
  agoraIso: string,
  motivo = 'reentrada-automatica',
): boolean {
  if (estadoEhTerminal(caso.estado)) return false
  if (!podeTransitar(caso.estado, 'em_coleta')) return false
  return aplicarTransicao(db, {
    id: caso.id,
    de: caso.estado,
    para: 'em_coleta',
    versaoEsperada: caso.versao,
    agoraIso,
    motivo,
    proximoEm: agoraIso,
  })
}

export interface ContagemPorEstado {
  estado: CasoEstado
  total: number
}

export function contarPorEstado(db: AppDatabase): ContagemPorEstado[] {
  const rows = db
    .select({ estado: dfeColetaCasos.estado, total: sql<number>`count(*)` })
    .from(dfeColetaCasos)
    .groupBy(dfeColetaCasos.estado)
    .all()
  return rows.map((r) => ({ estado: r.estado as CasoEstado, total: Number(r.total) }))
}

/**
 * KPI de limbo: caso ativo cujo próximo passo venceu há mais de `horas` sem
 * nova ativação. Deve ser sempre zero no soak.
 */
export function listarLimbo(db: AppDatabase, agoraIso: string, horas = 24): DfeColetaCaso[] {
  const limite = new Date(Date.parse(agoraIso) - horas * 60 * 60_000).toISOString()
  return db
    .select()
    .from(dfeColetaCasos)
    .where(
      and(
        lte(dfeColetaCasos.proximoEm, limite),
        notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]),
      ),
    )
    .all()
    .map(map)
}

/** Casos de uma empresa (painel e testes). */
export function listarPorEmpresa(db: AppDatabase, companyId: string): DfeColetaCaso[] {
  return db
    .select()
    .from(dfeColetaCasos)
    .where(eq(dfeColetaCasos.companyId, companyId))
    .all()
    .map(map)
}

/** Casos ativos de um conjunto de empresas (materialização por empresa). */
export function listarAtivosPorEmpresas(
  db: AppDatabase,
  companyIds: readonly string[],
): DfeColetaCaso[] {
  if (companyIds.length === 0) return []
  return db
    .select()
    .from(dfeColetaCasos)
    .where(
      and(
        inArray(dfeColetaCasos.companyId, [...companyIds]),
        notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]),
      ),
    )
    .all()
    .map(map)
}
