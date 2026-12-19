import { and, asc, eq, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import {
  dfeChaveJobs,
  dfeDocuments,
  dfePortalJobs,
  dfeSigaCompetencias,
  dfeStatusChecks,
  type DfeChaveJobRow,
  type DfeDocumentRow,
  type DfePortalJobRow,
  type DfeSigaCompetenciaRow,
  type DfeStatusCheckRow,
} from '../../db/schema'
import {
  aplicarTransicao,
  ensure,
  getPorIdentidade,
  type DfeColetaCaso,
} from '../repositories/dfe-coleta-casos'
import { append } from '../repositories/dfe-coleta-eventos'
import { getByChaveRaw } from '../repositories/dfe-documents'
import { caminhoDeTransicoes } from './politica'
import { estadoEhTerminal, identidadeCaso, type CasoEstado } from './tipos'

/**
 * Materialização total e reaper do ledger da coleta de saída.
 *
 * Cada linha não-terminal das filas existentes vira (ou reencontra) um caso
 * ativo, e toda linha parada após o teto ganha motivo nomeado e recheck em vez
 * de sumir. É idempotente por construção: rodar duas vezes não cria caso nem
 * evento duplicado e nunca reabre caso terminal (I13). Nenhuma linha é
 * apagada: o reaper só projeta estado no ledger.
 */

const HORA_MS = 60 * 60_000
const RECHECK_FILA_ERRO_MS = 24 * HORA_MS
const RECHECK_COMPETENCIA_MS = 6 * HORA_MS
const RECHECK_PORTAL_MS = 48 * HORA_MS
const LIMITE_ERRO_CRONICO = 5
const LIMITE_COMPETENCIA_CRONICA = 8
const LIMITE_PADRAO = 500
const LIMITE_MAXIMO = 5000

/** Status terminais das filas: não geram caso nem entram no reaper. */
const COMPETENCIA_TERMINAIS = ['concluido', 'sem-dados', 'cancelado'] as const
const CHAVE_TERMINAIS = ['baixado', 'evento', 'nao_encontrado', 'cancelado'] as const
const PORTAL_ESTACIONAVEIS = ['captcha', 'erro'] as const

export interface MaterializacaoResumo {
  casosCriados: number
  reaperEstacionados: number
  reaperConciliados: number
}

function resumoVazio(): MaterializacaoResumo {
  return { casosCriados: 0, reaperEstacionados: 0, reaperConciliados: 0 }
}

function somarMs(agoraIso: string, deltaMs: number): string {
  return new Date(Date.parse(agoraIso) + deltaMs).toISOString()
}

/** O evento já existe para (caso, evento_chave): repetir não é erro. */
function ehConflitoDeEvento(erro: unknown): boolean {
  if (!(erro instanceof Error)) return false
  const codigo = 'code' in erro && typeof erro.code === 'string' ? erro.code : null
  return codigo === 'SQLITE_CONSTRAINT_UNIQUE' || erro.message.includes('UNIQUE constraint failed')
}

interface MarcadorReaper {
  fonte: string
  status: string
  tentativas: number
}

function registrarEvento(
  db: AppDatabase,
  caso: DfeColetaCaso,
  eventoChave: string,
  desfecho: 'estacionado' | 'resolvido' | 'progresso',
  motivo: string,
  marcador: MarcadorReaper,
  agoraIso: string,
): number | null {
  try {
    return append(db, {
      casoId: caso.id,
      eventoChave,
      agente: 'materializador',
      agenteVersao: '1',
      acao: 'reaper',
      desfecho,
      detalhe: {
        fonte: marcador.fonte,
        motivo,
        status: marcador.status,
        tentativas: marcador.tentativas,
      },
      chaveAcesso: caso.chaveAcesso,
      ocorridoEm: agoraIso,
    }).seq
  } catch (erro) {
    if (ehConflitoDeEvento(erro)) return null
    throw erro
  }
}

/**
 * Aplica um caminho de transições já validado pela máquina. Interrompe no
 * primeiro conflito de versão e devolve `false` sem gravar estado impossível.
 */
export function aplicarCaminho(
  db: AppDatabase,
  caso: Pick<DfeColetaCaso, 'id' | 'estado' | 'versao'>,
  caminho: readonly CasoEstado[],
  agoraIso: string,
  motivo: string,
  lastEventId: number | null,
  proximoEm?: string,
): boolean {
  if (caminho.length === 0) return false
  let estado = caso.estado
  let versao = caso.versao
  for (const [indice, passo] of caminho.entries()) {
    const ok = aplicarTransicao(db, {
      id: caso.id,
      de: estado,
      para: passo,
      versaoEsperada: versao,
      agoraIso,
      motivo,
      proximoEm: indice === caminho.length - 1 ? proximoEm : undefined,
      lastEventId: indice === caminho.length - 1 ? lastEventId : null,
    })
    if (!ok) return false
    estado = passo
    versao += 1
  }
  return true
}

function estacionarCaso(
  db: AppDatabase,
  caso: DfeColetaCaso,
  motivo: string,
  recheckMs: number,
  eventoChave: string,
  marcador: MarcadorReaper,
  agoraIso: string,
): boolean {
  if (estadoEhTerminal(caso.estado)) return false
  // Já estacionado pelo mesmo motivo: repetir só duplicaria evento e versão.
  if (caso.estado === 'estacionado' && caso.motivo === motivo) return false
  const seq = registrarEvento(db, caso, eventoChave, 'estacionado', motivo, marcador, agoraIso)
  return aplicarTransicao(db, {
    id: caso.id,
    de: caso.estado,
    para: 'estacionado',
    versaoEsperada: caso.versao,
    agoraIso,
    motivo,
    proximoEm: somarMs(agoraIso, recheckMs),
    lastEventId: seq,
  })
}

/**
 * Repara a projeção de um documento já COMPLETO: leva o caso até `conciliado`
 * e agenda o verificador (que recomputa o hash do disco antes de fechar).
 */
function conciliarCaso(
  db: AppDatabase,
  caso: DfeColetaCaso,
  eventoChave: string,
  marcador: MarcadorReaper,
  agoraIso: string,
): boolean {
  if (estadoEhTerminal(caso.estado)) return false
  const caminho = caminhoDeTransicoes(caso.estado, 'conciliado')
  if (!caminho || caminho.length === 0) return false
  const seq = registrarEvento(
    db,
    caso,
    eventoChave,
    'progresso',
    'documento-completo-conciliar',
    marcador,
    agoraIso,
  )
  return aplicarCaminho(db, caso, caminho, agoraIso, 'reaper:documento-completo', seq, agoraIso)
}

interface TrabalhoEmpresa {
  companyId: string
  competencias: DfeSigaCompetenciaRow[]
  chaveJobs: DfeChaveJobRow[]
  documentos: DfeDocumentRow[]
  statusChecks: DfeStatusCheckRow[]
  portalJobs: DfePortalJobRow[]
}

function trabalhoDe(trabalhos: Map<string, TrabalhoEmpresa>, companyId: string): TrabalhoEmpresa {
  const atual = trabalhos.get(companyId)
  if (atual) return atual
  const novo: TrabalhoEmpresa = {
    companyId,
    competencias: [],
    chaveJobs: [],
    documentos: [],
    statusChecks: [],
    portalJobs: [],
  }
  trabalhos.set(companyId, novo)
  return novo
}

function casoDaChave(
  db: AppDatabase,
  companyId: string,
  ambiente: string,
  chaveAcesso: string,
): DfeColetaCaso | null {
  return getPorIdentidade(db, identidadeCaso({ tipo: 'chave', companyId, ambiente, chaveAcesso }))
}

function casoDaCompetencia(db: AppDatabase, linha: DfeSigaCompetenciaRow): DfeColetaCaso | null {
  return getPorIdentidade(
    db,
    identidadeCaso({
      tipo: 'competencia',
      companyId: linha.companyId,
      ambiente: 'producao',
      modelo: linha.modelo,
      competencia: linha.competencia,
      direcao: linha.tipoOperacao,
    }),
  )
}

/**
 * Projeta as fontes e roda o reaper de uma empresa. Chamada dentro de uma
 * transação por empresa; os contadores voltam para o resumo global.
 */
function processarEmpresa(
  db: AppDatabase,
  trabalho: TrabalhoEmpresa,
  agoraIso: string,
): MaterializacaoResumo {
  const resumo = resumoVazio()

  // --- Projeção: toda linha não-terminal tem caso ativo ---------------------
  for (const linha of trabalho.competencias) {
    const { created } = ensure(
      db,
      {
        tipo: 'competencia',
        companyId: linha.companyId,
        modelo: linha.modelo,
        competencia: linha.competencia,
        direcao: linha.tipoOperacao,
        proximoEm: linha.nextRetryAt ?? agoraIso,
      },
      agoraIso,
    )
    if (created) resumo.casosCriados += 1
  }

  for (const linha of trabalho.chaveJobs) {
    const { created } = ensure(
      db,
      {
        tipo: 'chave',
        companyId: linha.companyId,
        chaveAcesso: linha.chaveAcesso,
        proximoEm: linha.nextRetryAt ?? agoraIso,
      },
      agoraIso,
    )
    if (created) resumo.casosCriados += 1
  }

  for (const linha of trabalho.documentos) {
    const { created } = ensure(
      db,
      { tipo: 'chave', companyId: linha.companyId, chaveAcesso: linha.chaveAcesso },
      agoraIso,
    )
    if (created) resumo.casosCriados += 1
  }

  for (const linha of trabalho.statusChecks) {
    const { created } = ensure(
      db,
      {
        tipo: 'chave',
        companyId: linha.companyId,
        ambiente: linha.ambiente,
        chaveAcesso: linha.chaveAcesso,
        proximoEm: linha.proximaConsultaAt ?? agoraIso,
      },
      agoraIso,
    )
    if (created) resumo.casosCriados += 1
  }

  // --- Reaper: nada fica parado sem motivo e sem prazo ----------------------
  for (const linha of trabalho.chaveJobs) {
    if (linha.status !== 'erro') continue
    // Só é terminal quando o retry sumiu ou o teto de tentativas estourou.
    if (linha.nextRetryAt !== null && linha.attempts < LIMITE_ERRO_CRONICO) continue
    const caso = casoDaChave(db, linha.companyId, 'producao', linha.chaveAcesso)
    if (!caso) continue
    const marcador: MarcadorReaper = {
      fonte: 'dfe_chave_jobs',
      status: linha.status,
      tentativas: linha.attempts,
    }
    const documento = getByChaveRaw(db, linha.companyId, linha.chaveAcesso)
    if (documento && documento.status.trim().toUpperCase() === 'COMPLETO') {
      if (conciliarCaso(db, caso, `reaper:chave:${linha.id}:conciliar`, marcador, agoraIso)) {
        resumo.reaperConciliados += 1
      }
    } else if (
      estacionarCaso(
        db,
        caso,
        'fila-terminal:erro',
        RECHECK_FILA_ERRO_MS,
        `reaper:chave:${linha.id}:estacionado`,
        marcador,
        agoraIso,
      )
    ) {
      resumo.reaperEstacionados += 1
    }
  }

  for (const linha of trabalho.competencias) {
    if (linha.status !== 'erro' || linha.attempts < LIMITE_COMPETENCIA_CRONICA) continue
    const caso = casoDaCompetencia(db, linha)
    if (!caso) continue
    if (
      estacionarCaso(
        db,
        caso,
        'competencia-erro-cronico',
        RECHECK_COMPETENCIA_MS,
        `reaper:competencia:${linha.id}:estacionado`,
        { fonte: 'dfe_siga_competencias', status: linha.status, tentativas: linha.attempts },
        agoraIso,
      )
    ) {
      resumo.reaperEstacionados += 1
    }
  }

  for (const linha of trabalho.portalJobs) {
    // Fila legada do portal: captcha/erro sem retry nunca mais andaria sozinha.
    if (linha.nextRetryAt !== null) continue
    const { caso, created } = ensure(
      db,
      {
        tipo: 'chave',
        companyId: linha.companyId,
        chaveAcesso: linha.chaveAcesso,
        proximoEm: agoraIso,
      },
      agoraIso,
    )
    if (created) resumo.casosCriados += 1
    if (
      estacionarCaso(
        db,
        caso,
        'portal-legado',
        RECHECK_PORTAL_MS,
        `reaper:portal:${linha.id}:estacionado`,
        { fonte: 'dfe_portal_jobs', status: linha.status, tentativas: linha.attempts },
        agoraIso,
      )
    ) {
      resumo.reaperEstacionados += 1
    }
  }

  return resumo
}

/**
 * Materializa os casos das filas/documentos/status e roda o reaper.
 *
 * `companyIds` restringe a materialização a empresas específicas; `limite`
 * limita cada consulta de fonte. A escrita é transacional por empresa.
 */
export function materializarCasos(
  db: AppDatabase,
  agoraIso: string,
  opcoes: { companyIds?: string[]; limite?: number } = {},
): MaterializacaoResumo {
  const resumo = resumoVazio()
  const empresas = opcoes.companyIds
  if (empresas && empresas.length === 0) return resumo
  const limite = Math.min(Math.max(opcoes.limite ?? LIMITE_PADRAO, 1), LIMITE_MAXIMO)

  const trabalhos = new Map<string, TrabalhoEmpresa>()

  const competencias = db
    .select()
    .from(dfeSigaCompetencias)
    .where(
      and(
        notInArray(dfeSigaCompetencias.status, [...COMPETENCIA_TERMINAIS]),
        sql`(
          NOT EXISTS (
            SELECT 1 FROM dfe_coleta_casos c
            WHERE c.identidade = 'competencia:' || ${dfeSigaCompetencias.companyId} || ':producao:' || ${dfeSigaCompetencias.modelo} || ':' || ${dfeSigaCompetencias.competencia} || ':' || ${dfeSigaCompetencias.tipoOperacao}
          )
          OR (
            ${dfeSigaCompetencias.status} = 'erro'
            AND ${dfeSigaCompetencias.attempts} >= ${LIMITE_COMPETENCIA_CRONICA}
            AND NOT EXISTS (
              SELECT 1 FROM dfe_coleta_casos c
              WHERE c.identidade = 'competencia:' || ${dfeSigaCompetencias.companyId} || ':producao:' || ${dfeSigaCompetencias.modelo} || ':' || ${dfeSigaCompetencias.competencia} || ':' || ${dfeSigaCompetencias.tipoOperacao}
                AND c.estado IN ('estacionado', 'resolvido', 'fundido', 'cancelado')
            )
          )
        )`,
        ...(empresas ? [inArray(dfeSigaCompetencias.companyId, empresas)] : []),
      ),
    )
    .orderBy(asc(dfeSigaCompetencias.id))
    .limit(limite)
    .all()
  for (const linha of competencias) {
    trabalhoDe(trabalhos, linha.companyId).competencias.push(linha)
  }

  const chaveJobs = db
    .select()
    .from(dfeChaveJobs)
    .where(
      and(
        notInArray(dfeChaveJobs.status, [...CHAVE_TERMINAIS]),
        sql`(
          NOT EXISTS (
            SELECT 1 FROM dfe_coleta_casos c
            WHERE c.identidade = 'chave:' || ${dfeChaveJobs.companyId} || ':producao:' || ${dfeChaveJobs.chaveAcesso}
          )
          OR (
            ${dfeChaveJobs.status} = 'erro'
            AND (${dfeChaveJobs.nextRetryAt} IS NULL OR ${dfeChaveJobs.attempts} >= ${LIMITE_ERRO_CRONICO})
            AND NOT EXISTS (
              SELECT 1 FROM dfe_coleta_casos c
              WHERE c.identidade = 'chave:' || ${dfeChaveJobs.companyId} || ':producao:' || ${dfeChaveJobs.chaveAcesso}
                AND c.estado IN ('estacionado', 'resolvido', 'fundido', 'cancelado')
            )
          )
        )`,
        ...(empresas ? [inArray(dfeChaveJobs.companyId, empresas)] : []),
      ),
    )
    .orderBy(asc(dfeChaveJobs.id))
    .limit(limite)
    .all()
  for (const linha of chaveJobs) {
    trabalhoDe(trabalhos, linha.companyId).chaveJobs.push(linha)
  }

  const documentos = db
    .select()
    .from(dfeDocuments)
    .where(
      and(
        eq(dfeDocuments.status, 'COLETANDO'),
        sql`NOT EXISTS (
          SELECT 1 FROM dfe_coleta_casos c
          WHERE c.identidade = 'chave:' || ${dfeDocuments.companyId} || ':producao:' || ${dfeDocuments.chaveAcesso}
        )`,
        ...(empresas ? [inArray(dfeDocuments.companyId, empresas)] : []),
      ),
    )
    .orderBy(asc(dfeDocuments.id))
    .limit(limite)
    .all()
  for (const linha of documentos) {
    trabalhoDe(trabalhos, linha.companyId).documentos.push(linha)
  }

  const statusChecks = db
    .select()
    .from(dfeStatusChecks)
    .where(
      and(
        lte(dfeStatusChecks.proximaConsultaAt, agoraIso),
        notInArray(dfeStatusChecks.situacao, ['cancelada', 'denegada']),
        sql`NOT EXISTS (
          SELECT 1 FROM dfe_coleta_casos c
          WHERE c.identidade = 'chave:' || ${dfeStatusChecks.companyId} || ':' || ${dfeStatusChecks.ambiente} || ':' || ${dfeStatusChecks.chaveAcesso}
        )`,
        ...(empresas ? [inArray(dfeStatusChecks.companyId, empresas)] : []),
      ),
    )
    .orderBy(asc(dfeStatusChecks.companyId), asc(dfeStatusChecks.chaveAcesso))
    .limit(limite)
    .all()
  for (const linha of statusChecks) {
    trabalhoDe(trabalhos, linha.companyId).statusChecks.push(linha)
  }

  const portalJobs = db
    .select()
    .from(dfePortalJobs)
    .where(
      and(
        inArray(dfePortalJobs.status, [...PORTAL_ESTACIONAVEIS]),
        isNull(dfePortalJobs.nextRetryAt),
        sql`NOT EXISTS (
          SELECT 1 FROM dfe_coleta_casos c
          WHERE c.identidade = 'chave:' || ${dfePortalJobs.companyId} || ':producao:' || ${dfePortalJobs.chaveAcesso}
            AND c.estado IN ('estacionado', 'resolvido', 'fundido', 'cancelado')
        )`,
        ...(empresas ? [inArray(dfePortalJobs.companyId, empresas)] : []),
      ),
    )
    .orderBy(asc(dfePortalJobs.id))
    .limit(limite)
    .all()
  for (const linha of portalJobs) {
    trabalhoDe(trabalhos, linha.companyId).portalJobs.push(linha)
  }

  const ordenados = [...trabalhos.values()].sort((a, b) => a.companyId.localeCompare(b.companyId))
  for (const trabalho of ordenados) {
    // Transação por empresa: uma falha não deixa meia projeção de outra.
    const parcial = db.transaction(() => processarEmpresa(db, trabalho, agoraIso))
    resumo.casosCriados += parcial.casosCriados
    resumo.reaperEstacionados += parcial.reaperEstacionados
    resumo.reaperConciliados += parcial.reaperConciliados
  }

  return resumo
}
