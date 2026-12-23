import { and, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeChaveJobs, dfeSigaCompetencias, dfeStatusChecks } from '../../db/schema'
import {
  aplicarTransicao,
  listarAtivos,
  listarLimbo,
  type DfeColetaCaso,
} from '../repositories/dfe-coleta-casos'
import { append } from '../repositories/dfe-coleta-eventos'
import { getByChaveRaw } from '../repositories/dfe-documents'
import { aplicarCaminho } from './materializacao'
import { caminhoDeTransicoes } from './politica'
import type { CasoEstado } from './tipos'

/**
 * Reconciliação de boot: confronta a projeção do ledger com as filas e os
 * documentos. Toda divergência é persistida em `dfe_coleta_eventos` e, quando
 * a máquina de estados permite, corrigida no ledger. Divergência nunca é só
 * logada: ou vira correção, ou vira caso estacionado com motivo e prazo.
 */

const HORA_MS = 60 * 60_000
const RECHECK_FILA_SUMIU_MS = 24 * HORA_MS
const RECHECK_PROJECAO_MS = 1 * HORA_MS

/** Estados que afirmam um documento já visto; sem documento são impossíveis. */
const ESTADOS_AVANCADOS: readonly CasoEstado[] = [
  'xml_recebido',
  'ingerido',
  'conciliado',
  'divergente',
]

const STATUS_DOCUMENTO_TERMINAIS = new Set(['COMPLETO', 'CANCELADO', 'DENEGADO'])

export interface ReconciliacaoResumo {
  casosAnalisados: number
  divergencias: number
  corrigidas: number
  estacionadas: number
}

type Alvo = { tipo: 'estacionar'; motivo: string; prazoMs: number } | { tipo: 'conciliar' } | null

function somarMs(agoraIso: string, deltaMs: number): string {
  return new Date(Date.parse(agoraIso) + deltaMs).toISOString()
}

/** O evento já existe para (caso, evento_chave): repetir não é erro. */
function ehConflitoDeEvento(erro: unknown): boolean {
  if (!(erro instanceof Error)) return false
  const codigo = 'code' in erro && typeof erro.code === 'string' ? erro.code : null
  return codigo === 'SQLITE_CONSTRAINT_UNIQUE' || erro.message.includes('UNIQUE constraint failed')
}

function documentoTerminal(status: string): boolean {
  return STATUS_DOCUMENTO_TERMINAIS.has(status.trim().toUpperCase())
}

function temFilaDaChave(db: AppDatabase, caso: DfeColetaCaso): boolean {
  if (!caso.chaveAcesso) return false
  const job = db
    .select({ id: dfeChaveJobs.id })
    .from(dfeChaveJobs)
    .where(
      and(
        eq(dfeChaveJobs.companyId, caso.companyId),
        eq(dfeChaveJobs.chaveAcesso, caso.chaveAcesso),
      ),
    )
    .get()
  if (job) return true
  const check = db
    .select({ chave: dfeStatusChecks.chaveAcesso })
    .from(dfeStatusChecks)
    .where(
      and(
        eq(dfeStatusChecks.companyId, caso.companyId),
        eq(dfeStatusChecks.chaveAcesso, caso.chaveAcesso),
        eq(dfeStatusChecks.ambiente, caso.ambiente),
      ),
    )
    .get()
  return Boolean(check)
}

function temFilaDaCompetencia(db: AppDatabase, caso: DfeColetaCaso): boolean {
  if (!caso.modelo || !caso.competencia) return false
  const linha = db
    .select({ id: dfeSigaCompetencias.id })
    .from(dfeSigaCompetencias)
    .where(
      and(
        eq(dfeSigaCompetencias.companyId, caso.companyId),
        eq(dfeSigaCompetencias.modelo, caso.modelo),
        eq(dfeSigaCompetencias.competencia, caso.competencia),
        eq(dfeSigaCompetencias.tipoOperacao, caso.direcao ?? 'SAIDA'),
      ),
    )
    .get()
  return Boolean(linha)
}

function analisarCaso(db: AppDatabase, caso: DfeColetaCaso): Alvo {
  if (caso.tipo === 'competencia') {
    if (!temFilaDaCompetencia(db, caso)) {
      return { tipo: 'estacionar', motivo: 'fila-sumiu', prazoMs: RECHECK_FILA_SUMIU_MS }
    }
    return null
  }

  const documento = caso.chaveAcesso ? getByChaveRaw(db, caso.companyId, caso.chaveAcesso) : null
  const temFila = temFilaDaChave(db, caso)

  // Aponta para uma fila que sumiu e não há documento: nada a projetar.
  if (!documento && !temFila) {
    return { tipo: 'estacionar', motivo: 'fila-sumiu', prazoMs: RECHECK_FILA_SUMIU_MS }
  }

  // Documento terminal é verdade fiscal: a projeção mínima é conciliado.
  if (documento && documentoTerminal(documento.status)) {
    return { tipo: 'conciliar' }
  }

  // Estado avançado sem documento é projeção impossível: estaciona e recheca.
  if (!documento && ESTADOS_AVANCADOS.includes(caso.estado)) {
    return { tipo: 'estacionar', motivo: 'projecao-divergente', prazoMs: RECHECK_PROJECAO_MS }
  }

  return null
}

/**
 * Reconcilia todos os casos ativos no boot/resume.
 *
 * Idempotente: repetir com o mesmo `agoraIso` não duplica evento (chave única
 * por caso) nem transição (o caso já está no alvo).
 */
export function reconciliarNoBoot(db: AppDatabase, agoraIso: string): ReconciliacaoResumo {
  const resumo: ReconciliacaoResumo = {
    casosAnalisados: 0,
    divergencias: 0,
    corrigidas: 0,
    estacionadas: 0,
  }

  // Limbo: caso ativo vencido há mais de 24 h sem ativação. Ele volta a ser
  // devido AGORA em vez de dormir para sempre (KPI de autonomia). Isso vale
  // mesmo quando o alvo seria o mesmo estacionamento: o prazo é estendido.
  const limbo = listarLimbo(db, agoraIso)
  const limboIds = new Set(limbo.map((caso) => caso.id))
  for (const caso of limbo) {
    resumo.casosAnalisados += 1
    resumo.divergencias += 1
    let seq: number | null = null
    try {
      seq = append(db, {
        casoId: caso.id,
        eventoChave: `boot:${agoraIso}`,
        agente: 'reconciliador',
        agenteVersao: '1',
        acao: 'boot',
        desfecho: 'progresso',
        detalhe: { motivo: 'limbo', estado: caso.estado, tipo: caso.tipo },
        chaveAcesso: caso.chaveAcesso,
        ocorridoEm: agoraIso,
      }).seq
    } catch (erro) {
      // UNIQUE (caso_id, evento_chave): a evidência deste boot já existe.
      if (!ehConflitoDeEvento(erro)) throw erro
    }
    const ok = aplicarTransicao(db, {
      id: caso.id,
      de: caso.estado,
      para: caso.estado,
      versaoEsperada: caso.versao,
      agoraIso,
      // Preserva o motivo do estacionamento: limbo é prazo vencido, não motivo novo.
      motivo: caso.motivo ?? 'limbo',
      proximoEm: agoraIso,
      lastEventId: seq,
    })
    if (ok) resumo.corrigidas += 1
  }

  for (const caso of listarAtivos(db)) {
    if (limboIds.has(caso.id)) continue
    resumo.casosAnalisados += 1
    const alvo = analisarCaso(db, caso)
    if (!alvo) continue

    // Já no alvo: o boot roda a cada resume e não pode repetir evidência.
    if (alvo.tipo === 'conciliar' && caso.estado === 'conciliado') continue
    if (
      alvo.tipo === 'estacionar' &&
      caso.estado === 'estacionado' &&
      caso.motivo === alvo.motivo
    ) {
      continue
    }

    resumo.divergencias += 1
    let seq: number | null = null
    const motivo = alvo.tipo === 'estacionar' ? alvo.motivo : 'documento-terminal'
    const desfecho = alvo.tipo === 'estacionar' ? 'estacionado' : 'conciliado'
    try {
      seq = append(db, {
        casoId: caso.id,
        eventoChave: `boot:${agoraIso}`,
        agente: 'reconciliador',
        agenteVersao: '1',
        acao: 'boot',
        desfecho,
        detalhe: {
          motivo,
          estado: caso.estado,
          tipo: caso.tipo,
        },
        chaveAcesso: caso.chaveAcesso,
        ocorridoEm: agoraIso,
      }).seq
    } catch (erro) {
      // UNIQUE (caso_id, evento_chave): a evidência deste boot já existe.
      if (!ehConflitoDeEvento(erro)) throw erro
    }

    if (alvo.tipo === 'estacionar') {
      const ok = aplicarTransicao(db, {
        id: caso.id,
        de: caso.estado,
        para: 'estacionado',
        versaoEsperada: caso.versao,
        agoraIso,
        motivo: alvo.motivo,
        proximoEm: somarMs(agoraIso, alvo.prazoMs),
        lastEventId: seq,
      })
      if (ok) resumo.estacionadas += 1
    } else {
      const caminho = caminhoDeTransicoes(caso.estado, 'conciliado')
      if (caminho && aplicarCaminho(db, caso, caminho, agoraIso, 'boot:documento-terminal', seq)) {
        resumo.corrigidas += 1
      }
    }
  }

  return resumo
}
