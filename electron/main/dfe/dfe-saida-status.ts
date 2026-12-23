import { desc, eq, sql } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import {
  clients,
  dfeChaveJobs,
  dfeColetaCasos,
  dfePortalJobs,
  dfeSigaCompetencias,
  dfeSigaRecuperacao,
  settings,
} from '../db/schema'
import {
  dfeOrquestradorControlesSchema,
  type DfeOrquestradorControleEmpresaView,
  type DfeOrquestradorControles,
  type DfeOrquestradorControlesView,
  type DfeOrquestradorModo,
  type DfeOrquestradorModoEmpresaInput,
  type DfeOrquestradorPausa,
  type DfeOrquestradorPausaInput,
  type DfeOrquestradorRetomadaInput,
} from '../../../shared/contracts'
import type { Especialista, EspecialistaId, FatosDoCaso } from './orquestrador/tipos'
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
  /** Modo efetivo da empresa (override e teto do ambiente já aplicados). */
  modo: DfeOrquestradorModo
  /** Pausa global, da empresa ou mandato ilegível: nenhuma lane coleta. */
  pausada: boolean
  /** Por que está bloqueada (null = livre). */
  motivoBloqueio: string | null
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
    /** Empresas com competências abertas bloqueadas pelo mandato. */
    pausadas: number
  }
  chaves: {
    porStatus: Array<{ status: string; total: number }>
    /** Prontos para rodar agora pela MESMA regra do worker (`dueWhere`). */
    devidosAgora: number
    /** Devidos que a lane antiga pode tocar (modo `shadow` e sem pausa). */
    devidosLegado: number
    /** Devidos de empresas em `on`: quem coleta é o orquestrador. */
    devidosOrquestrador: number
    /** Devidos de empresas pausadas/`off`: nenhuma lane coleta. */
    devidosBloqueados: number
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
    /** Modo EFETIVO agora (override por empresa e pausa já aplicados). */
    modo: string
    /** Modo configurado no ambiente (teto do boot). */
    modoAmbiente: string
    pausado: boolean
    pausaGlobal: DfeOrquestradorPausa | null
    /** Empresas com override de modo ou pausa (não a lista inteira). */
    empresas: DfeOrquestradorControleEmpresaView[]
    /** Mandato persistido ilegível: fail-closed, nenhuma empresa coleta. */
    mandatoCorrompido: boolean
    /** Motivo legível quando o mandato está ilegível (null = legível). */
    motivoMandato: string | null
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

export type OrquestradorModo = DfeOrquestradorModo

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
  input: { modoAmbiente: DfeOrquestradorModo; agoraMs?: number },
): DfeSaidaStatus {
  const agoraMs = input.agoraMs ?? Date.now()
  const agoraIso = new Date(agoraMs).toISOString()
  // Fonte ÚNICA do estado efetivo por empresa (pausa + modo), compartilhada
  // pelas lanes e pelo painel: nada aqui reimplementa a regra. O snapshot
  // memoiza por empresa (uma leitura do mandato por empresa, não por linha).
  const mandato = criarMandatoRuntime({ db, modoAmbiente: input.modoAmbiente })
  const estados = new Map<string, DfeEmpresaEstadoEfetivo>()
  const estadoDe = (companyId: string): DfeEmpresaEstadoEfetivo => {
    let estado = estados.get(companyId)
    if (!estado) {
      estado = mandato.estado(companyId)
      estados.set(companyId, estado)
    }
    return estado
  }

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
  const empresasComLinhaAberta = new Set<string>()
  const STATUS_ABERTOS = new Set(['pendente', 'executando', 'parcial', 'erro'])
  let ultimaAtividade: string | null = null
  for (const row of competenciaRows) {
    competencias[row.status] = (competencias[row.status] ?? 0) + 1
    ultimaAtividade = maiorIso(ultimaAtividade, row.updatedAt)
    const estado = estadoDe(row.companyId)
    const atual = porEmpresa.get(row.companyId) ?? {
      companyId: row.companyId,
      nome: row.nome ?? null,
      cnpj: row.cnpj,
      porStatus: {},
      ultimoErro: null,
      proximaEm: null,
      ultimaAtividade: null,
      modo: estado.modo,
      pausada: estado.pausada,
      motivoBloqueio: estado.motivo,
    }
    if (STATUS_ABERTOS.has(row.status)) empresasComLinhaAberta.add(row.companyId)
    atual.porStatus[row.status] = (atual.porStatus[row.status] ?? 0) + 1
    // A primeira linha com erro é a mais recente: as linhas vêm ordenadas.
    if (!atual.ultimoErro && row.lastError) atual.ultimoErro = row.lastError
    if (row.nextRetryAt && row.nextRetryAt > agoraIso) {
      if (!atual.proximaEm || row.nextRetryAt < atual.proximaEm) atual.proximaEm = row.nextRetryAt
    }
    atual.ultimaAtividade = maiorIso(atual.ultimaAtividade, row.updatedAt)
    porEmpresa.set(row.companyId, atual)
  }
  const sigaPausadas = [...empresasComLinhaAberta].filter(
    (companyId) => estadoDe(companyId).pausada,
  ).length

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
  // Devidos por empresa: o painel separa o que a lane antiga pode tocar, o que
  // pertence ao orquestrador (modo `on`) e o que está bloqueado pelo mandato.
  const devidosPorEmpresa = db
    .select({ companyId: dfeChaveJobs.companyId, n: sql<number>`count(*)` })
    .from(dfeChaveJobs)
    .where(dueWhere(agoraIso))
    .groupBy(dfeChaveJobs.companyId)
    .all()
  let devidosAgora = 0
  let devidosLegado = 0
  let devidosOrquestrador = 0
  let devidosBloqueados = 0
  for (const row of devidosPorEmpresa) {
    const n = Number(row.n)
    devidosAgora += n
    const estado = estadoDe(row.companyId)
    if (estado.pausada) devidosBloqueados += n
    else if (estado.modo === 'shadow') devidosLegado += n
    else if (estado.modo === 'on') devidosOrquestrador += n
    else devidosBloqueados += n
  }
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

  // Mandato/kill switch: o painel mostra o modo EFETIVO (override por empresa
  // incluído) e a pausa vigente, nunca só a variável de ambiente do boot.
  const mandatoLido = mandato.ler()
  const controles = mandatoLido.controles
  const viewControles = montarControlesView(db, { modoAmbiente: input.modoAmbiente })
  const empresasControladas = viewControles.empresas.filter(
    (empresa) => empresa.modoConfigurado !== null || empresa.pausa !== null,
  )

  return {
    geradoEm: agoraIso,
    siga: {
      competencias,
      total: competenciaRows.length,
      empresas: [...porEmpresa.values()]
        .sort((a, b) => (b.ultimaAtividade ?? '').localeCompare(a.ultimaAtividade ?? ''))
        .slice(0, 60),
      recuperacao,
      pausadas: sigaPausadas,
    },
    chaves: {
      porStatus: chaveStatus.map((row) => ({ status: row.status, total: Number(row.total) })),
      devidosAgora,
      devidosLegado,
      devidosOrquestrador,
      devidosBloqueados,
      total: chaveTotal,
    },
    svrs: resumoJanela(db, agoraMs),
    orquestrador: {
      modo: mandato.modoDespacho(),
      modoAmbiente: input.modoAmbiente,
      pausado: controles.pausaGlobal !== null || mandatoLido.corrompido,
      pausaGlobal: controles.pausaGlobal,
      empresas: empresasControladas,
      mandatoCorrompido: mandatoLido.corrompido,
      motivoMandato: mandatoLido.motivo,
      casos,
    },
    ultimaAtividade,
  }
}

// ---------------------------------------------------------------------------
// Mandato e kill switch do orquestrador em runtime
//
// O modo do ambiente (AURUMBIT_ORQUESTRADOR) é o teto do BOOT. Em runtime, o
// operador pode pausar tudo, pausar UMA empresa ou fixar o modo de uma empresa
// para o piloto. O estado vive em `settings` (chave própria, JSON validado) e
// toda escrita é auditada com ator, motivo e instante. O worker lê o estado a
// cada tick: a pausa vale no tick seguinte, sem consumir tentativa.
// ---------------------------------------------------------------------------

export const CONTROLES_ORQUESTRADOR_SETTINGS_KEY = 'dfe.orquestrador.controles'

/** Recheck aplicado a uma empresa bloqueada pelo mandato: 15 min. */
export const RECHECK_MANDATO_MS = 15 * 60_000
/** Recheck do despachante a um caso sem mandato (podeAgir=false). */
const RECHECK_SEM_MANDATO_MS = RECHECK_MANDATO_MS

export function controlesOrquestradorPadrao(): DfeOrquestradorControles {
  return { versao: 1, pausaGlobal: null, empresas: {}, atualizadoEm: null }
}

/**
 * Mandato lido do banco.
 *
 * `corrompido` é FAIL-CLOSED: a linha existe mas não valida (JSON inválido,
 * versão desconhecida, campo extra). Nesse estado NENHUMA empresa coleta até
 * uma escrita auditada regravar o valor; o motivo aparece no painel. Linha
 * ausente é "nunca configurado" (sem pausa), não corrupção.
 */
export interface MandatoOrquestrador {
  controles: DfeOrquestradorControles
  corrompido: boolean
  motivo: string | null
}

export function lerMandatoOrquestrador(db: AppDatabase): MandatoOrquestrador {
  const row = db
    .select()
    .from(settings)
    .where(eq(settings.key, CONTROLES_ORQUESTRADOR_SETTINGS_KEY))
    .get()
  if (!row) {
    return { controles: controlesOrquestradorPadrao(), corrompido: false, motivo: null }
  }
  const parsed = dfeOrquestradorControlesSchema.safeParse(row.value)
  if (parsed.success) return { controles: parsed.data, corrompido: false, motivo: null }
  return {
    controles: controlesOrquestradorPadrao(),
    corrompido: true,
    motivo:
      'Mandato do orquestrador ilegível (settings dfe.orquestrador.controles): nenhuma empresa coleta até ser regravado.',
  }
}

/**
 * Controles para os caminhos de ESCRITA (pausar/retomar/fixar modo). Um valor
 * corrompido é tratado como padrão para que a próxima escrita auditada o
 * substitua; leitores de execução usam `lerMandatoOrquestrador` (fail-closed).
 */
export function lerControlesOrquestrador(db: AppDatabase): DfeOrquestradorControles {
  return lerMandatoOrquestrador(db).controles
}

export function salvarControlesOrquestrador(
  db: AppDatabase,
  controles: DfeOrquestradorControles,
): DfeOrquestradorControles {
  const validado = dfeOrquestradorControlesSchema.parse(controles)
  const updatedAt = new Date().toISOString()
  db.insert(settings)
    .values({ key: CONTROLES_ORQUESTRADOR_SETTINGS_KEY, value: validado, updatedAt })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: validado, updatedAt },
    })
    .run()
  return validado
}

export function pausarOrquestrador(
  db: AppDatabase,
  input: DfeOrquestradorPausaInput & { agoraIso?: string },
): { antes: DfeOrquestradorControles; depois: DfeOrquestradorControles; mudou: boolean } {
  const antes = lerControlesOrquestrador(db)
  const em = input.agoraIso ?? new Date().toISOString()
  const pausa: DfeOrquestradorPausa = { motivo: input.motivo, ator: input.ator, em }
  let depois: DfeOrquestradorControles
  let mudou: boolean
  if (input.escopo === 'global') {
    mudou = antes.pausaGlobal === null
    depois = { ...antes, pausaGlobal: pausa, atualizadoEm: em }
  } else {
    if (!input.companyId) throw new Error('pausa por empresa exige companyId')
    const companyId = input.companyId
    const atual = antes.empresas[companyId] ?? { pausa: null, modo: null }
    mudou = atual.pausa === null
    depois = {
      ...antes,
      empresas: { ...antes.empresas, [companyId]: { ...atual, pausa } },
      atualizadoEm: em,
    }
  }
  return { antes, depois: salvarControlesOrquestrador(db, depois), mudou }
}

export function retomarOrquestrador(
  db: AppDatabase,
  input: DfeOrquestradorRetomadaInput & { agoraIso?: string },
): { antes: DfeOrquestradorControles; depois: DfeOrquestradorControles; mudou: boolean } {
  const antes = lerControlesOrquestrador(db)
  const em = input.agoraIso ?? new Date().toISOString()
  let depois: DfeOrquestradorControles
  let mudou: boolean
  if (input.escopo === 'global') {
    mudou = antes.pausaGlobal !== null
    depois = { ...antes, pausaGlobal: null, atualizadoEm: em }
  } else {
    if (!input.companyId) throw new Error('retomada por empresa exige companyId')
    const companyId = input.companyId
    const atual = antes.empresas[companyId] ?? { pausa: null, modo: null }
    mudou = atual.pausa !== null
    const empresas = { ...antes.empresas }
    if (atual.modo === null) delete empresas[companyId]
    else empresas[companyId] = { ...atual, pausa: null }
    depois = { ...antes, empresas, atualizadoEm: em }
  }
  return { antes, depois: salvarControlesOrquestrador(db, depois), mudou }
}

export function definirModoOrquestradorEmpresa(
  db: AppDatabase,
  input: DfeOrquestradorModoEmpresaInput & { agoraIso?: string },
): {
  antes: DfeOrquestradorControles
  depois: DfeOrquestradorControles
  modoAnterior: DfeOrquestradorModo | null
} {
  const antes = lerControlesOrquestrador(db)
  const em = input.agoraIso ?? new Date().toISOString()
  const atual = antes.empresas[input.companyId] ?? { pausa: null, modo: null }
  const empresas = { ...antes.empresas }
  if (input.modo === null && atual.pausa === null) delete empresas[input.companyId]
  else empresas[input.companyId] = { ...atual, modo: input.modo }
  const depois = salvarControlesOrquestrador(db, {
    ...antes,
    empresas,
    atualizadoEm: em,
  })
  return { antes, depois, modoAnterior: atual.modo }
}

/** Modo resolvido da empresa: override auditado, senão o modo do ambiente. */
export function modoEfetivoEmpresa(
  controles: DfeOrquestradorControles,
  modoAmbiente: DfeOrquestradorModo,
  companyId: string,
): DfeOrquestradorModo {
  // `off` do ambiente é o teto do boot: nenhum override o fura.
  if (modoAmbiente === 'off') return 'off'
  return controles.empresas[companyId]?.modo ?? modoAmbiente
}

/**
 * Modo de despacho do tick: `on` quando o ambiente já é `on` ou quando alguma
 * empresa não pausada foi fixada em `on` (piloto). Pausa global força `off`.
 */
export function modoDespachoEfetivo(
  controles: DfeOrquestradorControles,
  modoAmbiente: DfeOrquestradorModo,
): DfeOrquestradorModo {
  if (controles.pausaGlobal !== null) return 'off'
  if (modoAmbiente === 'off') return 'off'
  if (modoAmbiente === 'on') return 'on'
  const algumaEmpresaOn = Object.values(controles.empresas).some(
    (controle) => controle.modo === 'on' && controle.pausa === null,
  )
  return algumaEmpresaOn ? 'on' : 'shadow'
}

/** Modo de despacho agora, lendo o estado persistido (fail-closed se ilegível). */
export function modoOrquestradorEfetivo(
  db: AppDatabase,
  env: Record<string, string | undefined> = process.env,
): DfeOrquestradorModo {
  const mandato = lerMandatoOrquestrador(db)
  if (mandato.corrompido) return 'off'
  return modoDespachoEfetivo(mandato.controles, modoOrquestradorDoAmbiente(env))
}

// ---------------------------------------------------------------------------
// Estado efetivo por empresa: FONTE ÚNICA reutilizada por todas as lanes.
//
// Regras (nunca reimplementadas fora daqui):
// - pausa (global, da empresa ou mandato ilegível) vence tudo: nenhuma lane
//   coleta, reserva orçamento, abre sessão ou consome tentativa;
// - `on`     = o orquestrador é dono da empresa; a lane antiga pula;
// - `shadow` = a lane antiga opera; o orquestrador só materializa;
// - `off`    = nenhuma lane coleta;
// - o modo do ambiente é TETO: `AURUMBIT_ORQUESTRADOR=off` nunca é furado por
//   override de empresa.
// ---------------------------------------------------------------------------

/** De onde vem o bloqueio vigente da empresa. */
export type DfeMandatoPausaOrigem = 'global' | 'empresa' | 'mandato-corrompido'

export interface DfeEmpresaEstadoEfetivo {
  companyId: string
  /** Modo efetivo com override da empresa e teto do ambiente aplicados. */
  modo: DfeOrquestradorModo
  pausada: boolean
  pausaOrigem: DfeMandatoPausaOrigem | null
  /** Motivo legível do bloqueio (null = empresa livre). */
  motivo: string | null
}

/** Resolve o estado efetivo de UMA empresa. Regra única das lanes e do painel. */
export function resolverEstadoEmpresa(input: {
  mandato: MandatoOrquestrador
  modoAmbiente: DfeOrquestradorModo
  companyId: string
}): DfeEmpresaEstadoEfetivo {
  const { mandato, modoAmbiente, companyId } = input
  const modo = modoEfetivoEmpresa(mandato.controles, modoAmbiente, companyId)
  if (mandato.corrompido) {
    return {
      companyId,
      modo,
      pausada: true,
      pausaOrigem: 'mandato-corrompido',
      motivo: mandato.motivo ?? 'Mandato do orquestrador ilegível.',
    }
  }
  const global = mandato.controles.pausaGlobal
  if (global) {
    return {
      companyId,
      modo,
      pausada: true,
      pausaOrigem: 'global',
      motivo: `Pausa global por ${global.ator}: ${global.motivo}`,
    }
  }
  const pausa = mandato.controles.empresas[companyId]?.pausa ?? null
  if (pausa) {
    return {
      companyId,
      modo,
      pausada: true,
      pausaOrigem: 'empresa',
      motivo: `Empresa pausada por ${pausa.ator}: ${pausa.motivo}`,
    }
  }
  return { companyId, modo, pausada: false, pausaOrigem: null, motivo: null }
}

/**
 * Runtime do mandato: um objeto por processo, injetado em todas as lanes.
 * Cada chamada relê o estado persistido, então pausa/retomada valem no próximo
 * tick ou na próxima tarefa do lote (a ação em voo nunca é abortada).
 */
export interface MandatoRuntime {
  modoAmbiente: DfeOrquestradorModo
  ler: () => MandatoOrquestrador
  estado: (companyId: string) => DfeEmpresaEstadoEfetivo
  /** Lane antiga (portal, chave, SIGA, status): só em `shadow` e sem pausa. */
  podeLaneLegada: (companyId: string) => boolean
  /** Orquestrador: só em `on` e sem pausa. */
  podeOrquestrador: (companyId: string) => boolean
  /** Modo efetivo do despacho (off com pausa global ou mandato ilegível). */
  modoDespacho: () => DfeOrquestradorModo
  /** Instante ISO do recheck (15 min) de uma empresa bloqueada. */
  recheckEm: (agoraMs?: number) => string
}

export function criarMandatoRuntime(input: {
  db: AppDatabase
  modoAmbiente: DfeOrquestradorModo
}): MandatoRuntime {
  const ler = (): MandatoOrquestrador => lerMandatoOrquestrador(input.db)
  const estado = (companyId: string): DfeEmpresaEstadoEfetivo =>
    resolverEstadoEmpresa({ mandato: ler(), modoAmbiente: input.modoAmbiente, companyId })
  return {
    modoAmbiente: input.modoAmbiente,
    ler,
    estado,
    podeLaneLegada: (companyId) => {
      const efetivo = estado(companyId)
      return !efetivo.pausada && efetivo.modo === 'shadow'
    },
    podeOrquestrador: (companyId) => {
      const efetivo = estado(companyId)
      return !efetivo.pausada && efetivo.modo === 'on'
    },
    modoDespacho: () => {
      const mandato = ler()
      if (mandato.corrompido) return 'off'
      return modoDespachoEfetivo(mandato.controles, input.modoAmbiente)
    },
    recheckEm: (agoraMs) => new Date((agoraMs ?? Date.now()) + RECHECK_MANDATO_MS).toISOString(),
  }
}

function montarEmpresaView(
  controle: { pausa: DfeOrquestradorPausa | null; modo: DfeOrquestradorModo | null },
  empresa: { companyId: string; nome: string | null },
  mandato: MandatoOrquestrador,
  modoAmbiente: DfeOrquestradorModo,
): DfeOrquestradorControleEmpresaView {
  const efetivo = resolverEstadoEmpresa({
    mandato,
    modoAmbiente,
    companyId: empresa.companyId,
  })
  return {
    companyId: empresa.companyId,
    nome: empresa.nome,
    modoConfigurado: controle.modo,
    modoEfetivo: efetivo.modo,
    pausa: controle.pausa,
    pausada: efetivo.pausada,
  }
}

/** Visão para o painel: todas as empresas cadastradas com o modo efetivo. */
export function montarControlesView(
  db: AppDatabase,
  input: { modoAmbiente: DfeOrquestradorModo },
): DfeOrquestradorControlesView {
  const mandato = lerMandatoOrquestrador(db)
  const controles = mandato.controles
  const cadastradas = db.select({ id: clients.id, name: clients.name }).from(clients).all()
  const idsCadastrados = new Set(cadastradas.map((row) => row.id))
  const empresas: DfeOrquestradorControleEmpresaView[] = cadastradas
    .slice(0, 5000)
    .map((row) =>
      montarEmpresaView(
        controles.empresas[row.id] ?? { pausa: null, modo: null },
        { companyId: row.id, nome: row.name ?? null },
        mandato,
        input.modoAmbiente,
      ),
    )
  // Controle órfão (empresa removida/arquivada fora da lista) nunca some do
  // painel: um kill switch invisível é pior do que um nome ausente.
  for (const companyId of Object.keys(controles.empresas)) {
    if (idsCadastrados.has(companyId)) continue
    empresas.push(
      montarEmpresaView(
        controles.empresas[companyId]!,
        { companyId, nome: null },
        mandato,
        input.modoAmbiente,
      ),
    )
  }
  empresas.sort(
    (a, b) => (a.nome ?? '').localeCompare(b.nome ?? '') || a.companyId.localeCompare(b.companyId),
  )
  return {
    modoAmbiente: input.modoAmbiente,
    modoEfetivo: mandato.corrompido ? 'off' : modoDespachoEfetivo(controles, input.modoAmbiente),
    pausaGlobal: controles.pausaGlobal,
    empresas,
    atualizadoEm: controles.atualizadoEm,
    mandatoCorrompido: mandato.corrompido,
    motivoMandato: mandato.motivo,
  }
}

/**
 * Envolve `getSettings` dos workers com a pausa global e o mandato ilegível:
 * o tick lê a cada volta e para antes de materializar, reservar ou consumir
 * tentativa. Uma ação já em voo não é abortada: ela termina e o próximo tick
 * (ou a próxima tarefa do lote) já vê o bloqueio.
 */
export function envolverSettingsComPausaGlobal<T extends { dfeModuleEnabled?: boolean }>(
  db: AppDatabase,
  getSettings: () => T,
): () => T {
  return () => {
    const base = getSettings()
    const mandato = lerMandatoOrquestrador(db)
    if (!mandato.corrompido && mandato.controles.pausaGlobal === null) return base
    return { ...base, dfeModuleEnabled: false }
  }
}

export interface OrquestradorRuntime {
  /** Settings do tick: pausa global desliga o tick inteiro. */
  getSettings: () => { dfeModuleEnabled?: boolean }
  /** Especialistas com o mandato da empresa checado antes de qualquer ação. */
  especialistas: (id: EspecialistaId) => Especialista | null
  /** Modo de despacho agora (o worker consulta a cada tick). */
  modoAtual: () => DfeOrquestradorModo
}

/**
 * Runtime do orquestrador para o wiring do app. Existe para que o worker leia
 * o mandato A CADA TICK sem alterar o despachante (a frente do orquestrador é
 * dona daquele diretório): `getSettings` é chamada no início do tick,
 * `especialistas` a cada caso e `modoAtual` no spread do tick pelo worker.
 *
 * Sem mandato o especialista responde `podeAgir=false`: o despachante apenas
 * reagenda o caso (recheck de 15 min), sem reservar orçamento, sem lease e sem
 * incrementar tentativas.
 */
export function criarRuntimeOrquestrador(input: {
  db: AppDatabase
  modoAmbiente: DfeOrquestradorModo
  getSettings: () => { dfeModuleEnabled?: boolean }
  especialistas: (id: EspecialistaId) => Especialista | null
  agoraMs?: () => number
  /** Runtime compartilhado com as demais lanes (default: cria um próprio). */
  mandato?: MandatoRuntime
}): OrquestradorRuntime {
  const mandato =
    input.mandato ?? criarMandatoRuntime({ db: input.db, modoAmbiente: input.modoAmbiente })
  const semMandato = (fatos: FatosDoCaso): boolean =>
    !mandato.podeOrquestrador(fatos.caso.companyId)

  return {
    getSettings: envolverSettingsComPausaGlobal(input.db, input.getSettings),
    especialistas: (id) => {
      const base = input.especialistas(id)
      if (!base) return null
      return {
        ...base,
        podeAgir: (fatos) => {
          if (semMandato(fatos)) return false
          return base.podeAgir(fatos)
        },
        agir: async (fatos, contexto) => {
          if (semMandato(fatos)) {
            const agora = input.agoraMs?.() ?? Date.now()
            return {
              tipo: 'aguardar',
              motivo: 'runtime:empresa-pausada-ou-sem-mandato',
              proximoEm: new Date(agora + RECHECK_SEM_MANDATO_MS).toISOString(),
            }
          }
          return base.agir(fatos, contexto)
        },
      }
    },
    modoAtual: () => mandato.modoDespacho(),
  }
}
