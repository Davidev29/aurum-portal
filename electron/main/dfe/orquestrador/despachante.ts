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
  estadoRegride,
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
 * - `podeAgir` do especialista é honrado antes de qualquer invocação;
 * - lease por certificado → partição → empresa → caso, sempre try-lock, com
 *   validação de fencing antes de cada chamada e heartbeat durante a ação;
 * - perda de lease aborta a ação pelo AbortSignal; nenhuma escrita acontece
 *   depois de perder o fencing;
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
  /** Intervalo do heartbeat do lease; default = TTL/3 (sempre menor que o TTL). */
  heartbeatMs?: number
  dono?: string
  /**
   * `shadow` (default do app) só materializa e corrige projeção, sem ação
   * externa; `on` despacha de verdade. Espelha o padrão de flags do projeto.
   */
  modo?: 'shadow' | 'on'
  /** Sinal externo de parada (worker) propagado à ação em voo. */
  sinalAborto?: AbortSignal
  /**
   * Reconciliação de boot idempotente. O worker chama uma vez por início;
   * aqui só existe o contrato para injeção (o wiring é do worker).
   */
  reconciliarBoot?: (
    db: AppDatabase,
    agoraIso: string,
  ) => {
    casosAnalisados?: number
    divergencias: number
    corrigidas: number
    estacionadas: number
  }
  /** Erros que não podem ser engolidos (entram em `TickResumo.erros`). */
  onErro?: (mensagem: string) => void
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
const RECHECK_PODE_AGIR_MS = 15 * MIN
const RECHECK_LEASE_PERDIDO_MS = 10 * MIN
const RECHECK_SEM_EVIDENCIA_MS = HORA

/** Dimensões de CONCORRÊNCIA: o crédito volta ao fim da ativação. */
const DIMENSOES_CONCORRENCIA = new Set(['empresa', 'certificado', 'siga'])

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

function mensagemErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro)
}

function backoffFalha(tentativas: number): number {
  const tabela = [15 * MIN, HORA, 6 * HORA, 24 * HORA]
  return tabela[Math.min(Math.max(tentativas - 1, 0), tabela.length - 1)]!
}

/** UNIQUE (caso_id, evento_chave): a evidência repetida não é erro novo. */
function ehConflitoDeEvento(erro: unknown): boolean {
  if (!(erro instanceof Error)) return false
  const codigo = 'code' in erro && typeof erro.code === 'string' ? erro.code : null
  return codigo === 'SQLITE_CONSTRAINT_UNIQUE' || erro.message.includes('UNIQUE constraint failed')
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
  const registrarErro = (origem: string, erro: unknown): void => {
    resumo.erros.push(`${origem}:${mensagemErro(erro)}`.slice(0, 200))
  }
  // Todo erro que o despachante não pode engolir volta ao resumo (e ao dono).
  const depsComErro: DespachanteDeps = {
    ...deps,
    onErro: (mensagem) => {
      deps.onErro?.(mensagem)
      resumo.erros.push(mensagem.slice(0, 200))
    },
  }
  try {
    const mat = materializarCasos(deps.db, agoraIso)
    resumo.materializados = mat.casosCriados + mat.reaperEstacionados + mat.reaperConciliados
  } catch (err) {
    registrarErro('materializacao', err)
  }
  // Modo sombra: observa e materializa sem nenhuma ação externa.
  if ((deps.modo ?? 'shadow') !== 'on') return resumo
  let devidos: casoRepo.DfeColetaCaso[]
  try {
    devidos = casoRepo.listarDevidos(deps.db, agoraIso, deps.maxCasosPorTick ?? 25)
  } catch (err) {
    registrarErro('lista', err)
    return resumo
  }
  for (const caso of devidos) {
    resumo.casos += 1
    try {
      const desfecho = await processarCaso(depsComErro, caso, agoraIso)
      if (desfecho === 'despachado') resumo.despachados += 1
      else if (desfecho === 'resolvido') resumo.resolvidos += 1
      else if (desfecho === 'estacionado') resumo.estacionados += 1
      else if (desfecho === 'aguardando') resumo.aguardando += 1
      else if (desfecho === 'falha') resumo.falhas += 1
      else if (desfecho === 'delegado') resumo.delegacoes += 1
    } catch (err) {
      registrarErro(`caso:${caso.id}`, err)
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
  let fatos = carregarFatos(deps, caso, agoraIso)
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

  // Execução: podeAgir é honrado ANTES de lease, orçamento e invocação.
  const inicial = deps.especialistas(despacho.agente)
  if (!inicial) {
    aplicarDesfecho(
      deps,
      caso,
      {
        tipo: 'estacionar',
        motivo: `especialista-ausente:${despacho.agente}`,
        recheckEm: iso(deps.agora().getTime() + DIA),
      },
      agoraIso,
    )
    return 'estacionado'
  }
  if (!inicial.podeAgir(fatos)) {
    registrarPodeAgirNegado(deps, caso, despacho.agente, agoraIso)
    aplicarDesfecho(
      deps,
      caso,
      {
        tipo: 'estacionar',
        motivo: `pode-agir-negado:${despacho.agente}`,
        recheckEm: iso(deps.agora().getTime() + RECHECK_PODE_AGIR_MS),
      },
      agoraIso,
    )
    return 'estacionado'
  }

  // Reentrada automática no recheck: um caso estacionado que voltou a ser
  // despachável retorna a `em_coleta` antes da ação (doc §4.5).
  if (caso.estado === 'estacionado') {
    if (casoRepo.reabrir(deps.db, caso, agoraIso, 'reentrada-por-despacho')) {
      caso = casoRepo.getById(deps.db, caso.id) ?? caso
      fatos = carregarFatos(deps, caso, agoraIso)
    }
  }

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

  const dono = deps.dono ?? 'orquestrador'
  const ttlMs = deps.leaseTtlMs ?? 10 * MIN
  const prazoMs = deps.prazoAcaoMs ?? 5 * MIN
  const guarda = abrirGuardaDeLease({
    leases: leases.chaves,
    dono,
    ttlMs,
    prazoMs,
    heartbeatMs: deps.heartbeatMs,
    sinalExterno: deps.sinalAborto,
    agoraIso: () => deps.agora().toISOString(),
    validar: (input) => leaseRepo.validar(deps.db, input),
    renovar: (input) => leaseRepo.renovar(deps.db, input),
  })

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
      // Delegação também passa por podeAgir: nenhum especialista é acordado
      // fora do próprio contrato.
      if (!especialista.podeAgir(fatos)) {
        registrarPodeAgirNegado(deps, caso, agente, agoraIso)
        aplicarDesfecho(
          deps,
          caso,
          {
            tipo: 'estacionar',
            motivo: `pode-agir-negado:${agente}`,
            recheckEm: iso(deps.agora().getTime() + RECHECK_PODE_AGIR_MS),
          },
          agoraIso,
        )
        return 'estacionado'
      }
      // Fencing antes de toda chamada externa/escrita.
      if (!guarda.validarAgora()) {
        aplicarDesfecho(
          deps,
          caso,
          {
            tipo: 'estacionar',
            motivo: 'lease-perdido',
            recheckEm: iso(deps.agora().getTime() + RECHECK_LEASE_PERDIDO_MS),
          },
          agoraIso,
          { leaseTokenEsperado: caso.leaseToken },
        )
        return 'estacionado'
      }
      // Sinal já abortado (lease perdido, prazo ou parada externa): não invoca.
      if (guarda.sinal.aborted) {
        aplicarDesfecho(
          deps,
          caso,
          {
            tipo: 'estacionar',
            motivo: guarda.abortadoPorLease() ? 'lease-perdido' : 'acao-abortada',
            recheckEm: iso(deps.agora().getTime() + RECHECK_LEASE_PERDIDO_MS),
          },
          agoraIso,
          { leaseTokenEsperado: caso.leaseToken },
        )
        return 'estacionado'
      }
      const claim = casoRepo.claim(deps.db, caso.id, caso.versao, agoraIso)
      if (!claim) return 'sem-acao'
      caso = { ...caso, versao: caso.versao + 1, leaseToken: claim.token }
      const desfecho = await invocar(especialista, fatos, {
        agora: deps.agora(),
        prazoMs,
        sinalAborto: guarda.sinal,
        lease: {
          token: leases.certificadoToken,
          certificadoId: fatos.certificadoId ?? `empresa:${caso.companyId}`,
          dono,
        },
      })
      persistirDesfecho(deps, caso, agente, desfecho, agoraIso)
      // Lease perdido no meio da ação: o resultado não é aplicado como
      // progresso; a guarda de fencing já abortou a próxima chamada.
      if (guarda.abortadoPorLease()) {
        aplicarDesfecho(
          deps,
          caso,
          {
            tipo: 'estacionar',
            motivo: 'lease-perdido',
            recheckEm: iso(deps.agora().getTime() + RECHECK_LEASE_PERDIDO_MS),
          },
          agoraIso,
          { leaseTokenEsperado: caso.leaseToken },
        )
        return 'estacionado'
      }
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
            { leaseTokenEsperado: caso.leaseToken },
          )
          return 'estacionado'
        }
        agente = desfecho.para
        continue
      }
      aplicarDesfecho(deps, caso, desfecho, agoraIso, {
        leaseTokenEsperado: caso.leaseToken,
      })
      if (desfecho.tipo === 'resolvido') return 'resolvido'
      if (desfecho.tipo === 'estacionar') return 'estacionado'
      if (desfecho.tipo === 'falha') return 'falha'
      if (desfecho.tipo === 'aguardar') return 'aguardando'
      return 'despachado'
    }
  } finally {
    guarda.parar()
    const concorrencia = reservasDaAtivacao.filter((r) => DIMENSOES_CONCORRENCIA.has(r.dimensao))
    if (concorrencia.length > 0) {
      try {
        devolverReservas(deps.db, concorrencia, agoraIso)
      } catch (erro) {
        // A devolução não mascara o desfecho, mas também não some.
        deps.onErro?.(`devolucao:${mensagemErro(erro)}`)
      }
    }
    liberarLeases(deps, leases)
  }
}

// ---------------------------------------------------------------------------
// Guarda de lease: fencing + heartbeat + prazo/aborto
// ---------------------------------------------------------------------------

export interface LeaseAtivo {
  dimensao: leaseRepo.DimensaoLease
  chave: string
  token: number
}

export interface GuardaDeLeaseDeps {
  leases: readonly LeaseAtivo[]
  dono: string
  ttlMs: number
  prazoMs: number
  heartbeatMs?: number
  sinalExterno?: AbortSignal
  agoraIso: () => string
  validar: (input: {
    dimensao: leaseRepo.DimensaoLease
    chave: string
    dono: string
    token: number
    agoraIso: string
  }) => boolean
  renovar: (input: {
    dimensao: leaseRepo.DimensaoLease
    chave: string
    dono: string
    token: number
    agoraIso: string
    ttlMs: number
  }) => boolean
}

export interface GuardaDeLease {
  /** Sinal entregue ao especialista: aborta em prazo, parada externa ou lease perdido. */
  sinal: AbortSignal
  /** Valida agora (antes de cada chamada externa/escrita). */
  validarAgora: () => boolean
  /** O aborto veio de perda de fencing? */
  abortadoPorLease: () => boolean
  parar: () => void
}

/**
 * Abre a guarda de uma ativação.
 *
 * O heartbeat renova TODOS os leases com o próprio token; a primeira renovação
 * que falhar aborta o sinal. O prazo também aborta, mas só a perda de lease
 * invalida o resultado (o prazo é um teto de tempo, não uma prova de perda).
 */
export function abrirGuardaDeLease(deps: GuardaDeLeaseDeps): GuardaDeLease {
  const controlador = new AbortController()
  let perdeuLease = false
  const abortarPorLease = (): void => {
    if (perdeuLease) return
    perdeuLease = true
    controlador.abort(new Error('lease-perdido'))
  }
  const validarAgora = (): boolean => {
    const agoraIso = deps.agoraIso()
    return deps.leases.every((lease) => deps.validar({ ...lease, dono: deps.dono, agoraIso }))
  }

  const timerPrazo = setTimeout(
    () => {
      controlador.abort(new Error('prazo-expirado'))
    },
    Math.max(1, deps.prazoMs),
  )
  timerPrazo.unref?.()

  const aoAbortarExterno = (): void => {
    controlador.abort(deps.sinalExterno?.reason ?? new Error('aborto-externo'))
  }
  if (deps.sinalExterno) {
    if (deps.sinalExterno.aborted) aoAbortarExterno()
    else deps.sinalExterno.addEventListener('abort', aoAbortarExterno, { once: true })
  }

  const heartbeatMs = Math.max(1, deps.heartbeatMs ?? Math.floor(deps.ttlMs / 3))
  const timerHeartbeat = setInterval(() => {
    const agoraIso = deps.agoraIso()
    const renovou = deps.leases.every((lease) =>
      deps.renovar({ ...lease, dono: deps.dono, agoraIso, ttlMs: deps.ttlMs }),
    )
    if (!renovou) abortarPorLease()
  }, heartbeatMs)
  timerHeartbeat.unref?.()

  // Antes da primeira chamada, o fencing já vale.
  if (!validarAgora()) abortarPorLease()

  return {
    sinal: controlador.signal,
    validarAgora,
    abortadoPorLease: () => perdeuLease,
    parar: () => {
      clearTimeout(timerPrazo)
      clearInterval(timerHeartbeat)
      deps.sinalExterno?.removeEventListener('abort', aoAbortarExterno)
    },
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
      erro: mensagemErro(err),
    }
  }
}

function registrarPodeAgirNegado(
  deps: DespachanteDeps,
  caso: casoRepo.DfeColetaCaso,
  agente: EspecialistaId,
  agoraIso: string,
): void {
  try {
    registrarEvento(deps.db, {
      casoId: caso.id,
      eventoChave: `${caso.id}:${caso.versao}:${agente}:pode-agir-negado`,
      agente,
      agenteVersao: deps.especialistas(agente)?.versao ?? '1',
      acao: 'pode-agir',
      desfecho: 'aguardar',
      detalhe: { motivo: 'podeAgir=false' },
      ocorridoEm: agoraIso,
    })
  } catch (erro) {
    if (!ehConflitoDeEvento(erro)) deps.onErro?.(`pode-agir:${mensagemErro(erro)}`)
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
  } catch (erro) {
    // Retomada idempotente: o mesmo evento já existe. Outra falha não some.
    if (!ehConflitoDeEvento(erro)) deps.onErro?.(`evento:${mensagemErro(erro)}`)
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
  opcoes: { leaseTokenEsperado?: number } = {},
): void {
  const agoraMs = Date.parse(agoraIso)
  switch (desfecho.tipo) {
    case 'resolvido': {
      // "Resolvido" só com prova: sem evidência o caso estaciona nomeado.
      const evidencia = desfecho.evidencia?.trim()
      if (!evidencia) {
        transitarAte(deps, caso, 'estacionado', agoraIso, {
          motivo: 'resolvido-sem-evidencia',
          proximoEm: iso(agoraMs + RECHECK_SEM_EVIDENCIA_MS),
          agente: 'verificador',
          leaseTokenEsperado: opcoes.leaseTokenEsperado,
        })
        return
      }
      transitarAte(deps, caso, 'resolvido', agoraIso, {
        motivo: desfecho.motivo ?? 'resolvido',
        agente: 'verificador',
        evidencia,
        leaseTokenEsperado: opcoes.leaseTokenEsperado,
      })
      // Caminho recusado (concorrência ou monotonicidade): nunca deixa o caso
      // devido no passado; estaciona com motivo até o próximo recheck.
      if (casoRepo.getById(deps.db, caso.id)?.estado === caso.estado) {
        transitarAte(deps, caso, 'estacionado', agoraIso, {
          motivo: 'resolvido-bloqueado',
          proximoEm: iso(agoraMs + RECHECK_SEM_EVIDENCIA_MS),
          agente: 'verificador',
          leaseTokenEsperado: opcoes.leaseTokenEsperado,
        })
      }
      return
    }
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
        leaseTokenEsperado: opcoes.leaseTokenEsperado,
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
        leaseTokenEsperado: opcoes.leaseTokenEsperado,
      })
      return
    }
    case 'estacionar': {
      const motivo = desfecho.motivo?.trim() || 'estacionado-sem-motivo'
      transitarAte(
        deps,
        caso,
        caminhoMaisCurto(caso.estado, 'estacionado') ? 'estacionado' : caso.estado,
        agoraIso,
        {
          motivo,
          proximoEm: desfecho.recheckEm,
          agente: 'reconciliador',
          leaseTokenEsperado: opcoes.leaseTokenEsperado,
        },
      )
      return
    }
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

      const aplicarFalha = (): boolean =>
        transitarAte(deps, caso, alvo, agoraIso, {
          motivo: `falha:${classe}`,
          proximoEm,
          agente: 'reconciliador',
          tentativas,
          leaseTokenEsperado: opcoes.leaseTokenEsperado,
        })
      if (classe !== 'DESCONHECIDO') {
        if (!aplicarFalha()) deps.onErro?.('transicao:falha-nao-aplicada')
        return
      }

      // Censo e transição na MESMA transação: ou o erro fica registrado e o
      // caso avança, ou nada é gravado pela metade.
      const registrarCenso = (): void => {
        registrarDesconhecido(deps.db, {
          lane: caso.tipo,
          corpo: desfecho.erro,
          classe,
          agoraIso,
        })
      }
      let transicionou = false
      try {
        deps.db.transaction(() => {
          registrarCenso()
          transicionou = aplicarFalha()
        })
        if (!transicionou) deps.onErro?.('transicao:falha-nao-aplicada')
      } catch (erro) {
        // A transação desfez o censo junto: registra o erro e tenta o censo
        // de novo fora dela, depois a transição. Nada é engolido.
        deps.onErro?.(`censo:${mensagemErro(erro)}`)
        try {
          registrarCenso()
        } catch (erroCenso) {
          deps.onErro?.(`censo:${mensagemErro(erroCenso)}`)
        }
        try {
          if (!aplicarFalha()) deps.onErro?.('transicao:falha-nao-aplicada')
        } catch (erroTransicao) {
          deps.onErro?.(`transicao:${mensagemErro(erroTransicao)}`)
        }
      }
      return
    }
    case 'delegar':
      return
  }
}

function transitarAte(
  deps: DespachanteDeps,
  casoInicial: casoRepo.DfeColetaCaso,
  alvoPedido: CasoEstado,
  agoraIso: string,
  opcoes: {
    motivo: string
    proximoEm?: string
    agente: string
    tentativas?: number
    evidencia?: string
    leaseTokenEsperado?: number
  },
): boolean {
  // Terminal nunca é ponto de partida: write-once.
  if (estadoEhTerminal(casoInicial.estado)) return false
  // Monotonicidade: fora de um fechamento terminal, um estado com documento
  // nunca regride para coleta. O caso fica no estado atual, só reagendado.
  const alvo = estadoRegride(casoInicial.estado, alvoPedido) ? casoInicial.estado : alvoPedido
  const caminho = caminhoMaisCurto(casoInicial.estado, alvo)
  if (!caminho) return false
  const permitirRegressao = estadoEhTerminal(alvo)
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
      leaseTokenEsperado: opcoes.leaseTokenEsperado,
    })
  }
  let caso = casoInicial
  for (let i = 1; i < caminho.length; i++) {
    const para = caminho[i]!
    if (!permitirRegressao && estadoRegride(caso.estado, para)) return false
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
      leaseTokenEsperado: opcoes.leaseTokenEsperado,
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
    } catch (erro) {
      // Evidência repetida é idempotente; qualquer outra falha é reportada.
      if (!ehConflitoDeEvento(erro)) deps.onErro?.(`evidencia:${mensagemErro(erro)}`)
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
        .select({
          status: dfeDocuments.status,
          xmlPath: dfeDocuments.xmlPath,
          xmlHash: dfeDocuments.xmlHash,
          emitenteCnpj: dfeDocuments.emitenteCnpj,
        })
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
    ultimaAcao: ultimoEvento
      ? {
          agente: ultimoEvento.agente,
          acao: ultimoEvento.acao,
          desfecho: ultimoEvento.desfecho,
        }
      : null,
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
