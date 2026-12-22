import { and, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { getClient } from '../../db/repositories/clients'
import { dfeChaveJobs, dfeDocuments, dfeSigaCompetencias, dfeStatusChecks } from '../../db/schema'
import { escolherCertificadoSiga, resolveDfeAnchorCnpj } from '../dfe-transport'
import type { DfeErrorClasse } from '../dfe-error-classification'
import * as casoRepo from '../repositories/dfe-coleta-casos'
import * as censoRepo from '../repositories/dfe-erro-censo'
import * as eventoRepo from '../repositories/dfe-coleta-eventos'
import * as orcamentoRepo from '../repositories/dfe-orcamentos'
import * as leaseRepo from '../repositories/dfe-leases'
import { registrarDesconhecido } from './censo-erros'
import { registrarEvento } from './evidencia'
import { garantirReservas, reservarReservas, devolverReservas } from './governador-orcamento'
import { materializarCasos } from './materializacao'
import { escolherDespacho, reservasDoAgente } from './politica'
import {
  caminhoMaisCurto,
  MAX_DELEGACOES,
  estadoEhTerminal,
  type CasoEstado,
  type Desfecho,
  type Especialista,
  type EspecialistaId,
  type FatosDoCaso,
  type ReservaOrcamento,
} from './tipos'

/**
 * Despachante do orquestrador: o único lugar que decide, reserva e invoca.
 *
 * - materialização total antes de escolher (nenhuma linha de fila invisível);
 * - política pura decide; este módulo só executa a decisão;
 * - lease por certificado → partição → empresa → caso, sempre try-lock;
 * - prazo da ação menor que o TTL do lease: não há renovação dentro da ação;
 * - todo desfecho é persistido na trilha encadeada, inclusive falha.
 */

export interface DespachanteDeps {
  db: AppDatabase
  especialistas: (id: EspecialistaId) => Especialista | null
  agora: () => Date
  /** IP público atual (cota SVRS); ausente = conservador. */
  ipPortal?: () => string | null
  audit?: (
    tipo: string,
    entidade: string,
    id: string | null,
    meta?: Record<string, unknown>,
  ) => void
  broadcast?: (canal: string, payload?: unknown) => void
  maxCasosPorTick?: number
  leaseTtlMs?: number
  /** Prazo de uma ativação; deve ser menor que o TTL do lease. */
  prazoAcaoMs?: number
  dono?: string
  /**
   * `shadow` (default do app) só materializa e corrige projeção, sem ação
   * externa; `on` despacha de verdade. Espelha o padrão de flags do projeto.
   */
  modo?: 'shadow' | 'on'
}

export interface TickResumo {
  ranAt: string
  materializados: number
  casos: number
  despachados: number
  resolvidos: number
  estacionados: number
  aguardando: number
  falhas: number
  delegacoes: number
  censo: number
  erros: string[]
}

const MIN = 60_000
const HORA = 60 * MIN
const DIA = 24 * HORA

/** Dimensões de CONCORRÊNCIA: o crédito volta ao fim da ativação. */
const DIMENSOES_CONCORRENCIA = new Set(['empresa', 'certificado', 'siga'])

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function backoffFalha(tentativas: number): number {
  const tabela = [15 * MIN, HORA, 6 * HORA, 24 * HORA]
  return tabela[Math.min(Math.max(tentativas - 1, 0), tabela.length - 1)]!
}

export async function executarTick(deps: DespachanteDeps): Promise<TickResumo> {
  const agora = deps.agora()
  const agoraIso = agora.toISOString()
  const resumo: TickResumo = {
    ranAt: agoraIso,
    materializados: 0,
    casos: 0,
    despachados: 0,
    resolvidos: 0,
    estacionados: 0,
    aguardando: 0,
    falhas: 0,
    delegacoes: 0,
    censo: 0,
    erros: [],
  }
  try {
    const mat = materializarCasos(deps.db, agoraIso)
    resumo.materializados = mat.casosCriados + mat.reaperEstacionados + mat.reaperConciliados
  } catch (err) {
    resumo.erros.push(
      `materializacao:${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
    )
  }
  // Modo sombra: observa e materializa sem nenhuma ação externa.
  if (deps.modo === 'shadow') return resumo
  let devidos: casoRepo.DfeColetaCaso[]
  try {
    devidos = casoRepo.listarDevidos(deps.db, agoraIso, deps.maxCasosPorTick ?? 25)
  } catch (err) {
    resumo.erros.push(`lista:${err instanceof Error ? err.message : String(err)}`.slice(0, 200))
    return resumo
  }
  for (const caso of devidos) {
    resumo.casos += 1
    try {
      const desfecho = await processarCaso(deps, caso, agoraIso)
      if (desfecho === 'despachado') resumo.despachados += 1
      else if (desfecho === 'resolvido') resumo.resolvidos += 1
      else if (desfecho === 'estacionado') resumo.estacionados += 1
      else if (desfecho === 'aguardando') resumo.aguardando += 1
      else if (desfecho === 'falha') resumo.falhas += 1
      else if (desfecho === 'delegado') resumo.delegacoes += 1
    } catch (err) {
      resumo.erros.push(
        `caso:${caso.id}:${err instanceof Error ? err.message : String(err)}`.slice(0, 200),
      )
    }
  }
  return resumo
}

type ResultadoCaso =
  'despachado' | 'resolvido' | 'estacionado' | 'aguardando' | 'falha' | 'delegado' | 'sem-acao'

async function processarCaso(
  deps: DespachanteDeps,
  casoInicial: casoRepo.DfeColetaCaso,
  agoraIso: string,
): Promise<ResultadoCaso> {
  let caso = casoInicial
  if (estadoEhTerminal(caso.estado)) return 'sem-acao'
  const fatos = carregarFatos(deps, caso, agoraIso)
  const despacho = escolherDespacho(fatos)

  if (despacho.tipo === 'resolver') {
    const ok = transitarAte(deps, caso, 'resolvido', agoraIso, {
      motivo: despacho.motivo,
      agente: 'reconciliador',
    })
    return ok ? 'resolvido' : 'sem-acao'
  }
  if (despacho.tipo === 'aguardar') {
    const alvo: CasoEstado =
      caso.estado === 'novo' || caso.estado === 'em_coleta' ? 'aguardando_janela' : caso.estado
    const ok = transitarAte(deps, caso, alvo, agoraIso, {
      motivo: despacho.motivo,
      proximoEm: despacho.proximoEm,
      agente: 'reconciliador',
    })
    return ok ? 'aguardando' : 'sem-acao'
  }
  if (despacho.tipo === 'estacionar') {
    const ok = transitarAte(deps, caso, 'estacionado', agoraIso, {
      motivo: despacho.motivo,
      proximoEm: despacho.recheckEm,
      agente: 'reconciliador',
    })
    return ok ? 'estacionado' : 'sem-acao'
  }

  // Execução: reserva leases e orçamento antes de acordar o especialista.
  const leases = adquirirLeases(deps, caso, agoraIso)
  if (!leases.ok) {
    casoRepo.aplicarTransicao(deps.db, {
      id: caso.id,
      de: caso.estado,
      para: caso.estado,
      versaoEsperada: caso.versao,
      agoraIso,
      motivo: 'lease-ocupado',
      proximoEm: leases.retryAt,
    })
    registrarEvento(deps.db, {
      casoId: caso.id,
      eventoChave: `${caso.id}:${caso.versao}:lease`,
      agente: 'governador-orcamento',
      agenteVersao: '1',
      acao: 'adquirir-lease',
      desfecho: 'aguardar',
      detalhe: { motivo: leases.motivo, retryAt: leases.retryAt },
      ocorridoEm: agoraIso,
    })
    return 'aguardando'
  }

  // Reservas da ativação: as de taxa (SEFAZ/SVRS) são consumidas; as de
  // concorrência (empresa/certificado/sessão) voltam no finally.
  let reservasDaAtivacao: ReservaOrcamento[] = []
  try {
    const reservas =
      despacho.reservas.length > 0 ? despacho.reservas : reservasDoAgente(despacho.agente, fatos)
    reservasDaAtivacao = reservas
    garantirReservas(deps.db, reservas, agoraIso)
    const reservado = reservarReservas(deps.db, reservas, agoraIso)
    if (!reservado.ok) {
      casoRepo.aplicarTransicao(deps.db, {
        id: caso.id,
        de: caso.estado,
        para: caso.estado,
        versaoEsperada: caso.versao,
        agoraIso,
        motivo: `orcamento:${reservado.motivo}`,
        proximoEm: reservado.retryAt,
      })
      registrarEvento(deps.db, {
        casoId: caso.id,
        eventoChave: `${caso.id}:${caso.versao}:orcamento`,
        agente: 'governador-orcamento',
        agenteVersao: '1',
        acao: 'reservar',
        desfecho: 'aguardar',
        detalhe: { motivo: reservado.motivo, retryAt: reservado.retryAt },
        ocorridoEm: agoraIso,
      })
      return 'aguardando'
    }

    let agente = despacho.agente
    let delegacoes = 0
    for (;;) {
      const especialista = deps.especialistas(agente)
      if (!especialista) {
        aplicarDesfecho(
          deps,
          caso,
          {
            tipo: 'estacionar',
            motivo: `especialista-ausente:${agente}`,
            recheckEm: iso(deps.agora().getTime() + DIA),
          },
          agoraIso,
        )
        return 'estacionado'
      }
      const claim = casoRepo.claim(deps.db, caso.id, caso.versao, agoraIso)
      if (!claim) return 'sem-acao'
      caso = { ...caso, versao: caso.versao + 1, leaseToken: claim.token }
      const desfecho = await invocar(especialista, fatos, {
        agora: deps.agora(),
        prazoMs: deps.prazoAcaoMs ?? 5 * MIN,
        sinalAborto: AbortSignal.timeout(deps.prazoAcaoMs ?? 5 * MIN),
        lease: {
          token: leases.certificadoToken,
          certificadoId: fatos.certificadoId ?? `empresa:${caso.companyId}`,
          dono: deps.dono ?? 'orquestrador',
        },
      })
      persistirDesfecho(deps, caso, agente, desfecho, agoraIso)
      if (desfecho.tipo === 'delegar') {
        delegacoes += 1
        if (delegacoes > MAX_DELEGACOES) {
          aplicarDesfecho(
            deps,
            caso,
            {
              tipo: 'estacionar',
              motivo: 'delegacao-sem-fim',
              recheckEm: iso(deps.agora().getTime() + HORA),
            },
            agoraIso,
          )
          return 'estacionado'
        }
        agente = desfecho.para
        continue
      }
      aplicarDesfecho(deps, caso, desfecho, agoraIso)
      if (desfecho.tipo === 'resolvido') return 'resolvido'
      if (desfecho.tipo === 'estacionar') return 'estacionado'
      if (desfecho.tipo === 'falha') return 'falha'
      if (desfecho.tipo === 'aguardar') return 'aguardando'
      return 'despachado'
    }
  } finally {
    const concorrencia = reservasDaAtivacao.filter((r) => DIMENSOES_CONCORRENCIA.has(r.dimensao))
    if (concorrencia.length > 0) {
      try {
        devolverReservas(deps.db, concorrencia, agoraIso)
      } catch {
        /* devolução não pode mascarar o desfecho */
      }
    }
    liberarLeases(deps, leases)
  }
}

async function invocar(
  especialista: Especialista,
  fatos: FatosDoCaso,
  contexto: Parameters<Especialista['agir']>[1],
): Promise<Desfecho> {
  try {
    return await especialista.agir(fatos, contexto)
  } catch (err) {
    return {
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: err instanceof Error ? err.message : String(err),
    }
  }
}

function persistirDesfecho(
  deps: DespachanteDeps,
  caso: casoRepo.DfeColetaCaso,
  agente: EspecialistaId,
  desfecho: Desfecho,
  agoraIso: string,
): void {
  const detalhe: Record<string, unknown> =
    desfecho.tipo === 'falha'
      ? { erro: desfecho.erro, classe: desfecho.classe }
      : desfecho.tipo === 'estacionar'
        ? { motivo: desfecho.motivo, recheckEm: desfecho.recheckEm }
        : desfecho.tipo === 'aguardar'
          ? { motivo: desfecho.motivo, proximoEm: desfecho.proximoEm }
          : desfecho.tipo === 'delegar'
            ? { para: desfecho.para, motivo: desfecho.motivo }
            : desfecho.motivo
              ? { motivo: desfecho.motivo }
              : {}
  try {
    registrarEvento(deps.db, {
      casoId: caso.id,
      eventoChave: `${caso.id}:${caso.versao}:${agente}:${desfecho.tipo}`,
      agente,
      agenteVersao: deps.especialistas(agente)?.versao ?? '1',
      acao: 'agir',
      desfecho: desfecho.tipo,
      classeErro: desfecho.tipo === 'falha' ? desfecho.classe : null,
      detalhe,
      chaveAcesso: caso.chaveAcesso,
      ocorridoEm: agoraIso,
    })
  } catch {
    /* evento duplicado de retomada não pode derrubar o despacho */
  }
  deps.audit?.('dfe.orquestrador.desfecho', 'dfe_coleta_casos', caso.id, {
    agente,
    desfecho: desfecho.tipo,
  })
}

function aplicarDesfecho(
  deps: DespachanteDeps,
  caso: casoRepo.DfeColetaCaso,
  desfecho: Desfecho,
  agoraIso: string,
): void {
  const agoraMs = Date.parse(agoraIso)
  switch (desfecho.tipo) {
    case 'resolvido':
      transitarAte(deps, caso, 'resolvido', agoraIso, {
        motivo: desfecho.motivo ?? 'resolvido',
        agente: 'verificador',
        evidencia: desfecho.evidencia,
      })
      return
    case 'progresso': {
      const alvo: CasoEstado =
        caso.estado === 'em_coleta'
          ? 'em_coleta'
          : caminhoMaisCurto(caso.estado, 'em_coleta')
            ? 'em_coleta'
            : caso.estado
      transitarAte(deps, caso, alvo, agoraIso, {
        motivo: desfecho.motivo ?? 'progresso',
        proximoEm: desfecho.proximoEm,
        agente: 'reconciliador',
      })
      return
    }
    case 'aguardar': {
      const alvo: CasoEstado =
        caso.estado === 'aguardando_janela' || caso.estado === 'estacionado'
          ? caso.estado
          : caminhoMaisCurto(caso.estado, 'aguardando_janela')
            ? 'aguardando_janela'
            : caso.estado
      transitarAte(deps, caso, alvo, agoraIso, {
        motivo: desfecho.motivo,
        proximoEm: desfecho.proximoEm,
        agente: 'reconciliador',
      })
      return
    }
    case 'estacionar':
      transitarAte(
        deps,
        caso,
        caminhoMaisCurto(caso.estado, 'estacionado') ? 'estacionado' : caso.estado,
        agoraIso,
        {
          motivo: desfecho.motivo,
          proximoEm: desfecho.recheckEm,
          agente: 'reconciliador',
        },
      )
      return
    case 'falha': {
      const tentativas = caso.tentativas + 1
      const classe = desfecho.classe
      let alvo: CasoEstado = 'estacionado'
      let proximoEm = iso(agoraMs + backoffFalha(tentativas))
      if (classe === 'CAPTCHA') proximoEm = iso(agoraMs + DIA)
      else if (classe === 'SESSAO') proximoEm = iso(agoraMs + 10 * MIN)
      else if (classe === 'CERTIFICADO') proximoEm = iso(agoraMs + 6 * HORA)
      else if (classe === 'THROTTLE') {
        alvo = 'aguardando_janela'
        proximoEm = iso(agoraMs + HORA)
      } else if (classe === 'PERMANENTE') proximoEm = iso(agoraMs + 7 * DIA)
      if (classe === 'DESCONHECIDO') {
        try {
          registrarDesconhecido(deps.db, {
            lane: caso.tipo,
            corpo: desfecho.erro,
            classe,
            agoraIso,
          })
        } catch {
          /* o censo não pode derrubar o despacho; falha fica na trilha */
        }
      }
      transitarAte(deps, caso, alvo, agoraIso, {
        motivo: `falha:${classe}`,
        proximoEm,
        agente: 'reconciliador',
        tentativas,
      })
      return
    }
    case 'delegar':
      return
  }
}

function transitarAte(
  deps: DespachanteDeps,
  casoInicial: casoRepo.DfeColetaCaso,
  alvo: CasoEstado,
  agoraIso: string,
  opcoes: {
    motivo: string
    proximoEm?: string
    agente: string
    tentativas?: number
    evidencia?: string
  },
): boolean {
  const caminho = caminhoMaisCurto(casoInicial.estado, alvo)
  if (!caminho) return false
  // Mesmo estado: a transição ainda é aplicada para gravar proximoEm/motivo
  // (progresso em `em_coleta` precisa reagendar, senão vira busy loop).
  if (caminho.length === 1) {
    return casoRepo.aplicarTransicao(deps.db, {
      id: casoInicial.id,
      de: casoInicial.estado,
      para: casoInicial.estado,
      versaoEsperada: casoInicial.versao,
      agoraIso,
      motivo: opcoes.motivo,
      proximoEm: opcoes.proximoEm ?? agoraIso,
      tentativas: opcoes.tentativas,
    })
  }
  let caso = casoInicial
  for (let i = 1; i < caminho.length; i++) {
    const para = caminho[i]!
    const ultimo = i === caminho.length - 1
    const ok = casoRepo.aplicarTransicao(deps.db, {
      id: caso.id,
      de: caso.estado,
      para,
      versaoEsperada: caso.versao,
      agoraIso,
      motivo: opcoes.motivo,
      proximoEm: ultimo ? (opcoes.proximoEm ?? agoraIso) : agoraIso,
      tentativas: ultimo ? opcoes.tentativas : undefined,
    })
    if (!ok) return false
    caso = {
      ...caso,
      estado: para,
      versao: caso.versao + 1,
      motivo: opcoes.motivo,
      proximoEm: ultimo ? (opcoes.proximoEm ?? agoraIso) : agoraIso,
      tentativas: ultimo ? (opcoes.tentativas ?? caso.tentativas) : caso.tentativas,
    }
  }
  if (opcoes.evidencia) {
    try {
      registrarEvento(deps.db, {
        casoId: caso.id,
        eventoChave: `${caso.id}:${caso.versao}:evidencia:${opcoes.evidencia}`,
        agente: opcoes.agente,
        agenteVersao: '1',
        acao: 'evidencia',
        desfecho: 'resolvido',
        detalhe: { evidencia: opcoes.evidencia, caminho },
        chaveAcesso: caso.chaveAcesso,
        ocorridoEm: agoraIso,
      })
    } catch {
      /* evidência já registrada */
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Fatos do caso
// ---------------------------------------------------------------------------

function carregarFatos(
  deps: DespachanteDeps,
  caso: casoRepo.DfeColetaCaso,
  agoraIso: string,
): FatosDoCaso {
  const db = deps.db
  const cliente = getClient(db, caso.companyId)
  const documento = caso.chaveAcesso
    ? (db
        .select({ status: dfeDocuments.status, xmlPath: dfeDocuments.xmlPath })
        .from(dfeDocuments)
        .where(
          and(
            eq(dfeDocuments.companyId, caso.companyId),
            eq(dfeDocuments.chaveAcesso, caso.chaveAcesso),
          ),
        )
        .get() ?? null)
    : null
  const filaChave = caso.chaveAcesso
    ? (db
        .select({
          status: dfeChaveJobs.status,
          attempts: dfeChaveJobs.attempts,
          nextRetryAt: dfeChaveJobs.nextRetryAt,
        })
        .from(dfeChaveJobs)
        .where(
          and(
            eq(dfeChaveJobs.companyId, caso.companyId),
            eq(dfeChaveJobs.chaveAcesso, caso.chaveAcesso),
          ),
        )
        .get() ?? null)
    : null
  const competencia =
    caso.modelo && caso.competencia && caso.direcao
      ? (db
          .select({
            status: dfeSigaCompetencias.status,
            attempts: dfeSigaCompetencias.attempts,
            nextRetryAt: dfeSigaCompetencias.nextRetryAt,
          })
          .from(dfeSigaCompetencias)
          .where(
            and(
              eq(dfeSigaCompetencias.companyId, caso.companyId),
              eq(dfeSigaCompetencias.modelo, caso.modelo),
              eq(dfeSigaCompetencias.competencia, caso.competencia),
              eq(dfeSigaCompetencias.tipoOperacao, caso.direcao),
            ),
          )
          .get() ?? null)
      : null
  const statusCheck = caso.chaveAcesso
    ? (db
        .select({
          situacao: dfeStatusChecks.situacao,
          proximaConsultaAt: dfeStatusChecks.proximaConsultaAt,
        })
        .from(dfeStatusChecks)
        .where(
          and(
            eq(dfeStatusChecks.companyId, caso.companyId),
            eq(dfeStatusChecks.chaveAcesso, caso.chaveAcesso),
          ),
        )
        .get() ?? null)
    : null
  const cnpjConsulta =
    cliente != null ? resolveDfeAnchorCnpj(db, caso.companyId, cliente.document) : null
  // Sessão e rota no MESMO CNPJ: certificado de outro estabelecimento nunca
  // autentica a coleta desta empresa.
  const certificadoId = escolherCertificadoSiga(db, caso.companyId, cnpjConsulta)?.id ?? null
  const cnpjChave = caso.chaveAcesso ? caso.chaveAcesso.slice(6, 20) : null
  const cnpjEfetivo = cnpjConsulta ?? cnpjChave
  const svrs = orcamentoRepo.estado(db, 'svrs', deps.ipPortal?.() ?? 'ip-desconhecido')
  const sefaz = cnpjEfetivo ? orcamentoRepo.estado(db, 'sefaz', cnpjEfetivo) : null
  const bloqueios = [svrs?.bloqueadoAte, sefaz?.bloqueadoAte].filter(
    (v): v is string => !!v && v > agoraIso,
  )
  const cotas = [svrs, sefaz]
    .filter((v): v is orcamentoRepo.OrcamentoEstado => v != null)
    .map((v) => Math.max(0, v.limite - v.contagem))
  const ultimoEvento = eventoRepo.ultimoDoCaso(db, caso.id)
  const classeErro = (ultimoEvento?.classeErro ?? null) as DfeErrorClasse | null
  const ultimaFalha: FatosDoCaso['ultimaFalha'] = classeErro
    ? { classe: classeErro, motivo: filaChave?.status ?? competencia?.status ?? 'falha anterior' }
    : null
  return {
    caso: casoRepo.resumo(caso),
    agoraMs: Date.parse(agoraIso),
    documento,
    filaChave,
    competencia,
    statusCheck,
    ultimaFalha,
    janela: {
      bloqueadoAte: bloqueios.sort().at(-1) ?? null,
      cotaRestante: cotas.length > 0 ? Math.min(...cotas) : null,
    },
    leaseLivre: certificadoId
      ? (leaseRepo.estado(db, 'certificado', certificadoId)?.expiresEm ?? '') <= agoraIso
      : true,
    censoAberto: censoRepo.contarAbertos(db),
    cnpjConsulta: cnpjEfetivo,
    ipPortal: deps.ipPortal?.() ?? null,
    certificadoId,
  }
}

// ---------------------------------------------------------------------------
// Leases
// ---------------------------------------------------------------------------

interface LeasesAdquiridos {
  ok: true
  certificadoToken: number
  chaves: Array<{ dimensao: leaseRepo.DimensaoLease; chave: string; token: number }>
}

interface LeasesNegados {
  ok: false
  motivo: string
  retryAt: string
}

function adquirirLeases(
  deps: DespachanteDeps,
  caso: casoRepo.DfeColetaCaso,
  agoraIso: string,
): LeasesAdquiridos | LeasesNegados {
  const dono = deps.dono ?? 'orquestrador'
  const ttl = deps.leaseTtlMs ?? 10 * MIN
  const cliente = getClient(deps.db, caso.companyId)
  const cnpjAlvo = cliente ? resolveDfeAnchorCnpj(deps.db, caso.companyId, cliente.document) : null
  const certificadoId =
    escolherCertificadoSiga(deps.db, caso.companyId, cnpjAlvo)?.id ?? `empresa:${caso.companyId}`
  const pedidos: Array<{ dimensao: leaseRepo.DimensaoLease; chave: string }> = [
    { dimensao: 'certificado', chave: certificadoId },
    { dimensao: 'particao', chave: `client:${caso.companyId}:cert:${certificadoId}` },
    { dimensao: 'empresa', chave: caso.companyId },
    { dimensao: 'caso', chave: caso.id },
  ]
  const chaves: LeasesAdquiridos['chaves'] = []
  for (const pedido of pedidos) {
    const res = leaseRepo.adquirir(deps.db, { ...pedido, dono, agoraIso, ttlMs: ttl })
    if (!res.ok) {
      for (const chave of chaves) leaseRepo.liberar(deps.db, { ...chave, dono })
      return { ok: false, motivo: `${pedido.dimensao}-ocupado`, retryAt: res.expiresEm }
    }
    chaves.push({ ...pedido, token: res.token })
  }
  return { ok: true, certificadoToken: chaves[0]!.token, chaves }
}

function liberarLeases(deps: DespachanteDeps, leases: LeasesAdquiridos | LeasesNegados): void {
  if (!leases.ok) return
  const dono = deps.dono ?? 'orquestrador'
  for (const chave of leases.chaves) leaseRepo.liberar(deps.db, { ...chave, dono })
}
