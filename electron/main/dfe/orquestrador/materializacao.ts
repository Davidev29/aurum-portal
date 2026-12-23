import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lte,
  notInArray,
  sql,
  type SQL,
} from 'drizzle-orm'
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
const RECHECK_TERMINAL_MS = 7 * 24 * HORA_MS
const LIMITE_ERRO_CRONICO = 5
const LIMITE_COMPETENCIA_CRONICA = 8
const LIMITE_PADRAO = 500
const LIMITE_MAXIMO = 5000
/**
 * Teto de páginas por fonte e por tick. Cada página cheia cria casos, então o
 * próximo tick não relê as mesmas linhas: não há ciclo de fome. O teto existe
 * só para uma ronda não durar para sempre com um banco patológico.
 */
const MAX_PAGINAS_POR_FONTE = 100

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
  // Se o prazo venceu, estende em silêncio (sem contar como novo estacionamento)
  // para o caso não ficar "devido para sempre".
  if (caso.estado === 'estacionado' && caso.motivo === motivo) {
    if (caso.proximoEm > agoraIso) return false
    aplicarTransicao(db, {
      id: caso.id,
      de: caso.estado,
      para: caso.estado,
      versaoEsperada: caso.versao,
      agoraIso,
      motivo,
      proximoEm: somarMs(agoraIso, recheckMs),
    })
    return false
  }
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
  /** Linhas de status terminal que ainda têm caso ativo devido. */
  chaveJobsTerminais: DfeChaveJobRow[]
  competenciasTerminais: DfeSigaCompetenciaRow[]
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
    chaveJobsTerminais: [],
    competenciasTerminais: [],
  }
  trabalhos.set(companyId, novo)
  return novo
}

/**
 * Pagina uma fonte pelo cursor até esvaziar. O filtro SQL de cada página exclui
 * o que já virou caso, e a materialização grava os casos ao fim da ronda; por
 * isso o keyset é obrigatório: OFFSET releria/perderia linhas quando a projeção
 * muda entre páginas.
 */
function paginar<C, T>(
  buscar: (ultimo: C | null, limitePagina: number) => T[],
  cursorDe: (linha: T) => C,
  limitePagina: number,
): T[] {
  const linhas: T[] = []
  let ultimo: C | null = null
  for (let pagina = 0; pagina < MAX_PAGINAS_POR_FONTE; pagina += 1) {
    const lote = buscar(ultimo, limitePagina)
    if (lote.length === 0) break
    linhas.push(...lote)
    ultimo = cursorDe(lote[lote.length - 1]!)
    if (lote.length < limitePagina) break
  }
  return linhas
}

function paginarPorId<T extends { id: string }>(
  buscar: (ultimoId: string | null, limitePagina: number) => T[],
  limitePagina: number,
): T[] {
  return paginar(buscar, (linha) => linha.id, limitePagina)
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

  // --- Reaper de recurso terminal: o caso não pode ficar devido para sempre ---
  // Fila terminal não volta à materialização normal; sem este laço o caso
  // re-despacharia a cada recheck curto, reservando orçamento sem chamada.
  for (const linha of trabalho.chaveJobsTerminais) {
    const caso = casoDaChave(db, linha.companyId, 'producao', linha.chaveAcesso)
    if (!caso || estadoEhTerminal(caso.estado)) continue
    const marcador: MarcadorReaper = {
      fonte: 'dfe_chave_jobs',
      status: linha.status,
      tentativas: linha.attempts,
    }
    const documento = getByChaveRaw(db, linha.companyId, linha.chaveAcesso)
    if (documento) {
      // Documento existente é do despachante (verificador decide terminal):
      // o reaper só concilia o que já está COMPLETO e não atropela o fluxo.
      if (documento.status.trim().toUpperCase() === 'COMPLETO') {
        if (
          conciliarCaso(db, caso, `reaper:chave-terminal:${linha.id}:conciliar`, marcador, agoraIso)
        ) {
          resumo.reaperConciliados += 1
        }
      }
      continue
    }
    if (
      estacionarCaso(
        db,
        caso,
        `fila-terminal:${linha.status}`,
        RECHECK_TERMINAL_MS,
        `reaper:chave-terminal:${linha.id}:estacionado`,
        marcador,
        agoraIso,
      )
    ) {
      resumo.reaperEstacionados += 1
    }
  }

  for (const linha of trabalho.competenciasTerminais) {
    const caso = casoDaCompetencia(db, linha)
    if (!caso || estadoEhTerminal(caso.estado)) continue
    if (
      estacionarCaso(
        db,
        caso,
        `competencia-terminal:${linha.status}`,
        RECHECK_TERMINAL_MS,
        `reaper:competencia-terminal:${linha.id}:estacionado`,
        { fonte: 'dfe_siga_competencias', status: linha.status, tentativas: linha.attempts },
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

  // --- Fontes não-terminais: paginadas até esvaziar (sem teto fixo de 500) ---
  const competencias = paginarPorId(
    (ultimoId, limitePagina) =>
      db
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
            ...(ultimoId ? [gt(dfeSigaCompetencias.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfeSigaCompetencias.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of competencias) {
    trabalhoDe(trabalhos, linha.companyId).competencias.push(linha)
  }

  const chaveJobs = paginarPorId(
    (ultimoId, limitePagina) =>
      db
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
            ...(ultimoId ? [gt(dfeChaveJobs.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfeChaveJobs.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of chaveJobs) {
    trabalhoDe(trabalhos, linha.companyId).chaveJobs.push(linha)
  }

  const documentos = paginarPorId(
    (ultimoId, limitePagina) =>
      db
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
            ...(ultimoId ? [gt(dfeDocuments.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfeDocuments.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of documentos) {
    trabalhoDe(trabalhos, linha.companyId).documentos.push(linha)
  }

  // A agenda de status não tem `id`: o cursor é o rowid (ordem estável).
  const statusChecks = paginar<number, DfeStatusCheckRow & { rowid: number }>(
    (ultimoRowid, limitePagina) =>
      db
        .select({ rowid: sql<number>`rowid`, ...getTableColumns(dfeStatusChecks) })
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
            ...(ultimoRowid !== null ? [sql`rowid > ${ultimoRowid}`] : []),
          ),
        )
        .orderBy(sql`rowid`)
        .limit(limitePagina)
        .all(),
    (linha) => linha.rowid,
    limite,
  )
  for (const linha of statusChecks) {
    trabalhoDe(trabalhos, linha.companyId).statusChecks.push(linha)
  }

  const portalJobs = paginarPorId(
    (ultimoId, limitePagina) =>
      db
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
            ...(ultimoId ? [gt(dfePortalJobs.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfePortalJobs.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of portalJobs) {
    trabalhoDe(trabalhos, linha.companyId).portalJobs.push(linha)
  }

  // --- Reaper de recurso terminal: caso ativo devido para fila que já acabou ---
  // Sem isto, uma linha terminal (sem-dados/nao_encontrado/cancelado) nunca mais
  // aparece na materialização e o caso re-despacha para sempre.
  const casosAtivosDevidos = (identidade: SQL<unknown>) => sql`EXISTS (
    SELECT 1 FROM dfe_coleta_casos c
    WHERE c.identidade = ${identidade}
      AND c.estado NOT IN ('conciliado', 'resolvido', 'fundido', 'cancelado')
      AND c.proximo_em <= ${agoraIso}
  )`

  const chaveJobsTerminais = paginarPorId(
    (ultimoId, limitePagina) =>
      db
        .select()
        .from(dfeChaveJobs)
        .where(
          and(
            inArray(dfeChaveJobs.status, [...CHAVE_TERMINAIS]),
            casosAtivosDevidos(
              sql`'chave:' || ${dfeChaveJobs.companyId} || ':producao:' || ${dfeChaveJobs.chaveAcesso}`,
            ),
            ...(empresas ? [inArray(dfeChaveJobs.companyId, empresas)] : []),
            ...(ultimoId ? [gt(dfeChaveJobs.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfeChaveJobs.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of chaveJobsTerminais) {
    trabalhoDe(trabalhos, linha.companyId).chaveJobsTerminais.push(linha)
  }

  const competenciasTerminais = paginarPorId(
    (ultimoId, limitePagina) =>
      db
        .select()
        .from(dfeSigaCompetencias)
        .where(
          and(
            inArray(dfeSigaCompetencias.status, [...COMPETENCIA_TERMINAIS]),
            casosAtivosDevidos(
              sql`'competencia:' || ${dfeSigaCompetencias.companyId} || ':producao:' || ${dfeSigaCompetencias.modelo} || ':' || ${dfeSigaCompetencias.competencia} || ':' || ${dfeSigaCompetencias.tipoOperacao}`,
            ),
            ...(empresas ? [inArray(dfeSigaCompetencias.companyId, empresas)] : []),
            ...(ultimoId ? [gt(dfeSigaCompetencias.id, ultimoId)] : []),
          ),
        )
        .orderBy(asc(dfeSigaCompetencias.id))
        .limit(limitePagina)
        .all(),
    limite,
  )
  for (const linha of competenciasTerminais) {
    trabalhoDe(trabalhos, linha.companyId).competenciasTerminais.push(linha)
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
