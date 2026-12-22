import { desc, eq, sql } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import {
  clients,
  dfeChaveJobs,
  dfeColetaCasos,
  dfePortalJobs,
  dfeSigaCompetencias,
  dfeSigaRecuperacao,
} from '../db/schema'
import { dueWhere } from './repositories/dfe-chave-jobs'
import { resumoJanela } from './repositories/dfe-portal-consumo'

/**
 * Fotografia legível da coleta de SAÍDA (SIGA → fila por chave → SVRS).
 *
 * Existe porque o operador não tinha como provar que a fila andava: o status
 * vivia espalhado em tabelas internas (competências, jobs, janela do portal,
 * ledger do orquestrador) e os eventos `dfe:progress` não tinham consumidor.
 * Somente leitura: nada aqui dispara coleta, muda status ou grava.
 */

export interface DfeSaidaStatusEmpresa {
  companyId: string
  nome: string | null
  cnpj: string
  /** Linhas por status (pendente, erro, sem-dados, ...). */
  porStatus: Record<string, number>
  /** Último erro conhecido (da linha mais recente que tem um). */
  ultimoErro: string | null
  /** Menor prazo futuro entre as linhas abertas. */
  proximaEm: string | null
  /** updated_at mais recente das competências da empresa. */
  ultimaAtividade: string | null
}

export interface DfeSaidaStatus {
  geradoEm: string
  siga: {
    competencias: Record<string, number>
    total: number
    empresas: DfeSaidaStatusEmpresa[]
    recuperacao: Array<{
      companyId: string
      fase: string
      classe: string | null
      ciclos: number
      proximaEm: string
      motivo: string | null
    }>
  }
  chaves: {
    porStatus: Array<{ status: string; total: number }>
    /** Prontos para rodar agora pela MESMA regra do worker (`dueWhere`). */
    devidosAgora: number
    total: number
  }
  svrs: {
    janelaInicio: string
    usadas: number
    limite: number
    restantes: number
    bloqueadoAte: string | null
    ultimoErro: string | null
  }
  orquestrador: {
    modo: string
    casos: Array<{ estado: string; total: number }>
  }
  /** Item mais recente tocado em qualquer fila da saída. */
  ultimaAtividade: string | null
}

function maiorIso(atual: string | null, candidato: string | null | undefined): string | null {
  if (!candidato) return atual
  if (!atual) return candidato
  return candidato > atual ? candidato : atual
}

export type OrquestradorModo = 'off' | 'shadow' | 'on'

/**
 * Modo efetivo do orquestrador autônomo: `on`/`off` explícitos ou `shadow`
 * (padrão) quando a variável não existe. Fonte única entre o wiring do app, o
 * despachante e o painel de status.
 */
export function modoOrquestradorDoAmbiente(
  env: Record<string, string | undefined> = process.env,
): OrquestradorModo {
  if (env.AURUMBIT_ORQUESTRADOR === 'on') return 'on'
  if (env.AURUMBIT_ORQUESTRADOR === 'off') return 'off'
  return 'shadow'
}

export function montarStatusSaida(
  db: AppDatabase,
  input: { orquestradorModo: string; agoraMs?: number },
): DfeSaidaStatus {
  const agoraMs = input.agoraMs ?? Date.now()
  const agoraIso = new Date(agoraMs).toISOString()

  // ---------------------------------------------------------------------
  // SIGA: competências + recuperação de sessão
  // ---------------------------------------------------------------------
  const competenciaRows = db
    .select({
      companyId: dfeSigaCompetencias.companyId,
      cnpj: dfeSigaCompetencias.cnpj,
      nome: clients.name,
      status: dfeSigaCompetencias.status,
      nextRetryAt: dfeSigaCompetencias.nextRetryAt,
      lastError: dfeSigaCompetencias.lastError,
      updatedAt: dfeSigaCompetencias.updatedAt,
    })
    .from(dfeSigaCompetencias)
    .leftJoin(clients, eq(clients.id, dfeSigaCompetencias.companyId))
    .orderBy(desc(dfeSigaCompetencias.updatedAt))
    .all()

  const competencias: Record<string, number> = {}
  const porEmpresa = new Map<string, DfeSaidaStatusEmpresa>()
  let ultimaAtividade: string | null = null
  for (const row of competenciaRows) {
    competencias[row.status] = (competencias[row.status] ?? 0) + 1
    ultimaAtividade = maiorIso(ultimaAtividade, row.updatedAt)
    const atual = porEmpresa.get(row.companyId) ?? {
      companyId: row.companyId,
      nome: row.nome ?? null,
      cnpj: row.cnpj,
      porStatus: {},
      ultimoErro: null,
      proximaEm: null,
      ultimaAtividade: null,
    }
    atual.porStatus[row.status] = (atual.porStatus[row.status] ?? 0) + 1
    // A primeira linha com erro é a mais recente: as linhas vêm ordenadas.
    if (!atual.ultimoErro && row.lastError) atual.ultimoErro = row.lastError
    if (row.nextRetryAt && row.nextRetryAt > agoraIso) {
      if (!atual.proximaEm || row.nextRetryAt < atual.proximaEm) atual.proximaEm = row.nextRetryAt
    }
    atual.ultimaAtividade = maiorIso(atual.ultimaAtividade, row.updatedAt)
    porEmpresa.set(row.companyId, atual)
  }

  const recuperacao = db
    .select()
    .from(dfeSigaRecuperacao)
    .orderBy(desc(dfeSigaRecuperacao.proximaEm))
    .limit(50)
    .all()
    .map((row) => ({
      companyId: row.companyId,
      fase: row.fase ?? 'sadio',
      classe: row.classe ?? null,
      ciclos: row.ciclos ?? 0,
      proximaEm: row.proximaEm,
      motivo: row.motivo ?? null,
    }))

  // ---------------------------------------------------------------------
  // Fila por chave (DF-e → SVRS)
  // ---------------------------------------------------------------------
  const chaveStatus = db
    .select({ status: dfeChaveJobs.status, total: sql<number>`count(*)` })
    .from(dfeChaveJobs)
    .groupBy(dfeChaveJobs.status)
    .all()
  const devidosAgora =
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeChaveJobs)
      .where(dueWhere(agoraIso))
      .get()?.n ?? 0
  const chaveTotal = chaveStatus.reduce((acc, row) => acc + Number(row.total), 0)
  const ultimaChave =
    db
      .select({ updatedAt: dfeChaveJobs.updatedAt })
      .from(dfeChaveJobs)
      .orderBy(desc(dfeChaveJobs.updatedAt))
      .limit(1)
      .get()?.updatedAt ?? null
  ultimaAtividade = maiorIso(ultimaAtividade, ultimaChave)

  // Jobs antigos do portal (captcha) ainda migrando para a fila por chave.
  const ultimoPortal =
    db
      .select({ updatedAt: dfePortalJobs.updatedAt })
      .from(dfePortalJobs)
      .orderBy(desc(dfePortalJobs.updatedAt))
      .limit(1)
      .get()?.updatedAt ?? null
  ultimaAtividade = maiorIso(ultimaAtividade, ultimoPortal)

  // ---------------------------------------------------------------------
  // Orquestrador (ledger paralelo): modo efetivo e casos por estado
  // ---------------------------------------------------------------------
  const casos = db
    .select({ estado: dfeColetaCasos.estado, total: sql<number>`count(*)` })
    .from(dfeColetaCasos)
    .groupBy(dfeColetaCasos.estado)
    .all()
    .map((row) => ({ estado: row.estado, total: Number(row.total) }))

  return {
    geradoEm: agoraIso,
    siga: {
      competencias,
      total: competenciaRows.length,
      empresas: [...porEmpresa.values()]
        .sort((a, b) => (b.ultimaAtividade ?? '').localeCompare(a.ultimaAtividade ?? ''))
        .slice(0, 60),
      recuperacao,
    },
    chaves: {
      porStatus: chaveStatus.map((row) => ({ status: row.status, total: Number(row.total) })),
      devidosAgora: Number(devidosAgora),
      total: chaveTotal,
    },
    svrs: resumoJanela(db, agoraMs),
    orquestrador: { modo: input.orquestradorModo, casos },
    ultimaAtividade,
  }
}
