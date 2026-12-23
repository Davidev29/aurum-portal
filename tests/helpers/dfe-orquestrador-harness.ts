import { createDatabase, type AppDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs, dfeColetaCasos, dfeErroCenso } from '../../electron/main/db/schema'
import { executarTick, type TickResumo } from '../../electron/main/dfe/orquestrador/despachante'
import { bloquear } from '../../electron/main/dfe/orquestrador/governador-orcamento'
import { criarRegistro } from '../../electron/main/dfe/orquestrador/registro-especialistas'
import type {
  ContextoAcao,
  Desfecho,
  DimensaoOrcamento,
  Especialista,
  EspecialistaId,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'
import {
  runOrquestradorTick,
  type OrquestradorTickResultado,
} from '../../electron/main/dfe/orquestrador/worker'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import * as censoRepo from '../../electron/main/dfe/repositories/dfe-erro-censo'
import * as leaseRepo from '../../electron/main/dfe/repositories/dfe-leases'
import * as orcamentoRepo from '../../electron/main/dfe/repositories/dfe-orcamentos'

/**
 * Harness determinístico do soak do orquestrador da coleta de saída.
 *
 * Junta as peças que os testes de despacho montam à mão (banco em memória já
 * migrado, relógio falso, especialistas fake) e acrescenta o que só um soak
 * multi-tick precisa: RNG semeado, roteiro programável por caso, checkpoints
 * para injeção de crash, falhas de banco (SQLITE_BUSY) e as métricas de
 * liveness (limbo, duplicidade de identidade, fingerprints do censo).
 *
 * O harness NUNCA importa a política para decidir nada: ele executa o
 * despachante como a produção executa e devolve o ledger bruto para o teste
 * afirmar o efeito externo (estado, motivo, terminal, limbo).
 */

const MINUTO = 60_000
const HORA = 60 * MINUTO

/**
 * Estados terminais segundo o contrato de domínio, deliberadamente DUPLICADOS
 * aqui em vez de importados da implementação: um teste que pergunta à própria
 * máquina de estados quais são os terminais não prova nada.
 */
export const ESTADOS_TERMINAIS_DO_LEDGER = ['resolvido', 'fundido', 'cancelado'] as const

const TERMINAIS = new Set<string>(ESTADOS_TERMINAIS_DO_LEDGER)

/** Todos os ids que o registro fechado conhece; o fake existe para todos. */
const ESPECIALISTAS: EspecialistaId[] = [
  'sessao-siga',
  'coleta-competencias',
  'oraculo-conciliacao',
  'aquisicao-xml',
  'reparador-sessao',
  'reparador-contrato',
  'censo-erros',
  'guardiao-integridade',
  'reconciliador',
  'verificacao-status',
  'verificador',
]

// ---------------------------------------------------------------------------
// Relógio falso e RNG semeado
// ---------------------------------------------------------------------------

export interface RelogioFalso {
  agora(): Date
  agoraIso(): string
  avancar(ms: number): void
  definir(iso: string): void
}

export function criarRelogioFalso(inicioIso: string): RelogioFalso {
  let ms = Date.parse(inicioIso)
  if (!Number.isFinite(ms)) throw new Error(`relógio falso: data inválida ${inicioIso}`)
  return {
    agora: () => new Date(ms),
    agoraIso: () => new Date(ms).toISOString(),
    avancar: (delta) => {
      ms += delta
    },
    definir: (iso) => {
      ms = Date.parse(iso)
    },
  }
}

export interface RngSemeado {
  proximo(): number
  inteiro(maxExclusivo: number): number
  escolher<T>(itens: readonly T[]): T
}

/**
 * mulberry32: PRNG pequeno e reproduzível. Mesma semente ⇒ mesma sequência,
 * condição para o soak ser determinístico e o replay ser prova.
 */
export function criarRng(semente: number): RngSemeado {
  let estado = semente >>> 0
  const proximo = (): number => {
    estado = (estado + 0x6d2b79f5) >>> 0
    let t = estado
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
  return {
    proximo,
    inteiro: (maxExclusivo) => Math.floor(proximo() * Math.max(1, maxExclusivo)),
    escolher: <T>(itens: readonly T[]): T => {
      if (itens.length === 0) throw new Error('escolher: lista vazia')
      return itens[Math.floor(proximo() * itens.length)]!
    },
  }
}

// ---------------------------------------------------------------------------
// Especialistas fake programáveis
// ---------------------------------------------------------------------------

export type Comportamento =
  | Desfecho
  | { tipo: 'lancar'; erro: string | Error }
  | ((fatos: FatosDoCaso, contexto: ContextoAcao) => Desfecho | Promise<Desfecho>)

export interface Checkpoint {
  fatos: FatosDoCaso
  contexto: ContextoAcao
  chamada: number
  db: AppDatabase
  relogio: RelogioFalso
}

export type GanchoCheckpoint = (ponto: Checkpoint) => void | Promise<void>

export interface ChamadaRegistrada {
  fatos: FatosDoCaso
  contexto: ContextoAcao
}

interface FakeEstado {
  id: EspecialistaId
  versao: string
  filas: Map<string, Comportamento[]>
  padrao: Comportamento | null
  chamadas: ChamadaRegistrada[]
  contagemPorChave: Map<string, number>
  ganchos: Array<{ chave: string | null; chamada: number; fn: GanchoCheckpoint }>
}

function chaveDoCaso(fatos: FatosDoCaso): string {
  const caso = fatos.caso
  return (
    caso.chaveAcesso ??
    `competencia:${caso.modelo ?? ''}:${caso.competencia ?? ''}:${caso.direcao ?? ''}`
  )
}

function proximoComportamento(
  estado: FakeEstado,
  chave: string,
  contexto: ContextoAcao,
): Comportamento {
  const especifico = estado.filas.get(chave)?.shift()
  if (especifico) return especifico
  const global = estado.filas.get('*')?.shift()
  if (global) return global
  if (estado.padrao) return estado.padrao
  // Roteiro esgotado é erro de teste, não sucesso silencioso: estaciona com
  // motivo visível em vez de fingir que o caso foi resolvido.
  return {
    tipo: 'estacionar',
    motivo: 'roteiro-esgotado',
    recheckEm: new Date(contexto.agora.getTime() + HORA).toISOString(),
  }
}

function criarFake(estado: FakeEstado, db: AppDatabase, relogio: RelogioFalso): Especialista {
  return {
    id: estado.id,
    versao: estado.versao,
    podeAgir: () => true,
    async agir(fatos, contexto) {
      const chave = chaveDoCaso(fatos)
      const chamada = (estado.contagemPorChave.get(chave) ?? 0) + 1
      estado.contagemPorChave.set(chave, chamada)
      estado.chamadas.push({ fatos, contexto })
      for (const gancho of estado.ganchos) {
        if (gancho.chamada !== chamada) continue
        if (gancho.chave !== null && gancho.chave !== chave) continue
        await gancho.fn({ fatos, contexto, chamada, db, relogio })
      }
      const comportamento = proximoComportamento(estado, chave, contexto)
      if (typeof comportamento === 'function') return comportamento(fatos, contexto)
      if (comportamento.tipo === 'lancar') {
        throw typeof comportamento.erro === 'string'
          ? new Error(comportamento.erro)
          : comportamento.erro
      }
      return comportamento
    },
  }
}

// ---------------------------------------------------------------------------
// Falhas de banco injetadas (SQLITE_BUSY)
// ---------------------------------------------------------------------------

export interface FalhaDeBancoProgramada {
  /** Nome do método do AppDatabase interceptado (ex.: `transaction`, `run`). */
  metodo: string
  vezes: number
  mensagem?: string
}

/**
 * Proxy do banco que lança `SQLITE_BUSY` nas próximas N chamadas do método.
 *
 * O erro nasce na borda real (chamada do método do drizzle), como um lock do
 * SQLite nasceria, e não dentro do especialista: o que se prova é a contenção
 * do tick e a retomada, não um `throw` combinado.
 */
export function comFalhasDeBanco(db: AppDatabase, falhas: FalhaDeBancoProgramada[]): AppDatabase {
  const restantes = falhas.map((falha) => ({ ...falha }))
  return new Proxy(db, {
    get(alvo, prop) {
      const valor: unknown = Reflect.get(alvo, prop)
      if (typeof valor !== 'function') return valor
      if (typeof prop !== 'string') return (valor as (...args: unknown[]) => unknown).bind(alvo)
      return (...args: unknown[]) => {
        const falha = restantes.find((f) => f.metodo === prop && f.vezes > 0)
        if (falha) {
          falha.vezes -= 1
          throw new Error(falha.mensagem ?? 'SQLITE_BUSY: database is locked')
        }
        return (valor as (...a: unknown[]) => unknown).apply(alvo, args)
      }
    },
  }) as AppDatabase
}

// ---------------------------------------------------------------------------
// Métricas de liveness
// ---------------------------------------------------------------------------

export interface MetricasLiveness {
  total: number
  terminais: number
  resolvidos: number
  estacionados: number
  estacionadosSemMotivo: number
  /** Ativos que não são terminal nem estacionado (ainda têm trabalho agendado). */
  pendentes: number
  limbo: number
  /** resolvidos ÷ total: resolução que não exigiu entrada humana. */
  taxaResolucaoSemHumano: number
}

/**
 * Lê o ledger bruto e calcula os KPIs do soak.
 *
 * `limbo` usa a consulta de produção (`listarLimbo`) porque é o KPI sob teste;
 * o resto é contado por estado do ledger, sem perguntar à política.
 */
export function medirLiveness(db: AppDatabase, agoraIso: string): MetricasLiveness {
  const linhas = db
    .select({ estado: dfeColetaCasos.estado, motivo: dfeColetaCasos.motivo })
    .from(dfeColetaCasos)
    .all()
  const terminais = linhas.filter((linha) => TERMINAIS.has(linha.estado))
  const resolvidos = linhas.filter((linha) => linha.estado === 'resolvido')
  const estacionados = linhas.filter((linha) => linha.estado === 'estacionado')
  const estacionadosSemMotivo = estacionados.filter(
    (linha) => !linha.motivo || linha.motivo.trim() === '',
  )
  const pendentes = linhas.filter(
    (linha) => !TERMINAIS.has(linha.estado) && linha.estado !== 'estacionado',
  )
  return {
    total: linhas.length,
    terminais: terminais.length,
    resolvidos: resolvidos.length,
    estacionados: estacionados.length,
    estacionadosSemMotivo: estacionadosSemMotivo.length,
    pendentes: pendentes.length,
    limbo: casoRepo.listarLimbo(db, agoraIso).length,
    taxaResolucaoSemHumano: linhas.length === 0 ? 0 : resolvidos.length / linhas.length,
  }
}

/**
 * Critério de aprovação do soak saudável. Existe para ser o MESMO critério
 * aplicado ao cenário de controle "tudo estacionado": se o controle não
 * reprova, o teste é greenwashing.
 */
export function exigirLivenessSaudavel(metricas: MetricasLiveness, minimo = 0.99): void {
  if (metricas.total === 0) throw new Error('liveness: nenhum caso no ledger')
  if (metricas.limbo !== 0) throw new Error(`liveness: ${metricas.limbo} caso(s) em limbo`)
  if (metricas.estacionadosSemMotivo > 0) {
    throw new Error(`liveness: ${metricas.estacionadosSemMotivo} caso(s) estacionado(s) sem motivo`)
  }
  if (metricas.taxaResolucaoSemHumano < minimo) {
    throw new Error(
      `liveness: taxa de resolução sem humano ${(metricas.taxaResolucaoSemHumano * 100).toFixed(1)}% < ${(minimo * 100).toFixed(0)}% (soak com tudo estacionado não passa)`,
    )
  }
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

export interface HarnessOpcoes {
  agoraIso?: string
  semente?: number
  ipPortal?: string
  dono?: string
  maxCasosPorTick?: number
  leaseTtlMs?: number
  prazoAcaoMs?: number
}

export interface ChaveJobInput {
  companyId: string
  chaveAcesso: string
  status?: string
  attempts?: number
  nextRetryAt?: string | null
}

export interface Harness {
  db: AppDatabase
  relogio: RelogioFalso
  rng: RngSemeado
  ip: string
  fechar(): void
  empresa(input?: { nome?: string; documento?: string }): string
  documentoDe(companyId: string): string
  chaveJob(input: ChaveJobInput): void
  programar(id: EspecialistaId, chave: string | null, ...comportamentos: Comportamento[]): void
  programarPadrao(id: EspecialistaId, comportamento: Comportamento): void
  aoChamar(
    id: EspecialistaId,
    chave: string | null,
    chamada: number,
    gancho: GanchoCheckpoint,
  ): void
  tick(opcoes?: { db?: AppDatabase; modo?: 'on' | 'shadow' }): Promise<TickResumo>
  tickComCofre(
    destrancado: boolean,
    opcoes?: { modo?: 'on' | 'shadow' },
  ): Promise<OrquestradorTickResultado>
  rodar(
    ticks: number,
    opcoes?: {
      passoMs?: number
      aoTick?: (indice: number, resumo: TickResumo) => void | Promise<void>
    },
  ): Promise<TickResumo[]>
  avancar(ms: number): void
  agoraIso(): string
  casos(): casoRepo.DfeColetaCaso[]
  casoDeEmpresa(companyId: string): casoRepo.DfeColetaCaso[]
  censo(): censoRepo.DfeErroCenso[]
  chamadas(id: EspecialistaId): ChamadaRegistrada[]
  limbo(horas?: number): casoRepo.DfeColetaCaso[]
  injetarCrash(
    companyId: string,
    opcoes?: { ttlMs?: number; dono?: string },
  ): { casoId: string; leaseExpiraEm: string }
  /** Reagenda um caso ativo para o passado (controle do KPI de limbo). */
  atrasarCaso(companyId: string, atrasoMs: number): casoRepo.DfeColetaCaso
  bloquear(dimensao: DimensaoOrcamento, chave: string, ateIso: string): void
  configurarLimite(dimensao: DimensaoOrcamento, chave: string, limite: number): void
  esgotarOrcamento(dimensao: DimensaoOrcamento, chave: string, limite: number): void
  identidadesDuplicadas(): string[]
  censoFingerprintsDuplicados(): string[]
}

/** Dígitos verificadores do CNPJ (o schema de cliente recusa documento inválido). */
function digitoVerificadorCnpj(base: string): number {
  const pesos =
    base.length === 12
      ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
      : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]
  const soma = [...base].reduce(
    (total, digito, indice) => total + Number(digito) * pesos[indice]!,
    0,
  )
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

/** CNPJ sintético VÁLIDO e único por sequência (não é documento real). */
export function cnpjDeTeste(sequencia: number): string {
  const base = String(112223330000 + sequencia).padStart(12, '0')
  const dv1 = digitoVerificadorCnpj(base)
  const dv2 = digitoVerificadorCnpj(`${base}${dv1}`)
  return `${base}${dv1}${dv2}`
}

function listarTodosOsCasos(db: AppDatabase): casoRepo.DfeColetaCaso[] {
  return db
    .select({ id: dfeColetaCasos.id })
    .from(dfeColetaCasos)
    .all()
    .map((linha) => casoRepo.getById(db, linha.id))
    .filter((caso): caso is casoRepo.DfeColetaCaso => caso !== null)
}

export function criarHarness(opcoes: HarnessOpcoes = {}): Harness {
  const relogio = criarRelogioFalso(opcoes.agoraIso ?? '2026-12-19T12:00:00.000Z')
  const rng = criarRng(opcoes.semente ?? 20261219)
  const { db, close } = createDatabase(':memory:')
  const ip = opcoes.ipPortal ?? '203.0.113.7'
  const dono = opcoes.dono ?? 'harness'
  const maxCasosPorTick = opcoes.maxCasosPorTick ?? 25
  const leaseTtlMs = opcoes.leaseTtlMs ?? 10 * MINUTO
  const prazoAcaoMs = opcoes.prazoAcaoMs ?? 5 * MINUTO

  const fakes = new Map<EspecialistaId, FakeEstado>()
  for (const id of ESPECIALISTAS) {
    fakes.set(id, {
      id,
      versao: 'fake-1',
      filas: new Map(),
      padrao: null,
      chamadas: [],
      contagemPorChave: new Map(),
      ganchos: [],
    })
  }
  const registro = criarRegistro(
    [...fakes.values()].map((estado) => criarFake(estado, db, relogio)),
  )

  const documentos = new Map<string, string>()
  let empresasCriadas = 0
  let jobsCriados = 0

  const harness: Harness = {
    db,
    relogio,
    rng,
    ip,
    fechar: close,

    empresa(input = {}) {
      empresasCriadas += 1
      const documento = input.documento ?? cnpjDeTeste(empresasCriadas)
      const cliente = createClient(db, {
        type: 'PJ',
        name: input.nome ?? `EMPRESA ${empresasCriadas} LTDA`,
        document: documento,
      })
      documentos.set(cliente.id, documento)
      return cliente.id
    },

    documentoDe(companyId) {
      const documento = documentos.get(companyId)
      if (!documento) throw new Error(`empresa sem documento: ${companyId}`)
      return documento
    },

    chaveJob(input) {
      jobsCriados += 1
      db.insert(dfeChaveJobs)
        .values({
          id: `job-${jobsCriados}`,
          companyId: input.companyId,
          cnpj: documentos.get(input.companyId) ?? '00000000000000',
          chaveAcesso: input.chaveAcesso,
          status: input.status ?? 'pendente',
          attempts: input.attempts ?? 0,
          nextRetryAt: input.nextRetryAt ?? null,
          origem: 'teste',
          createdAt: relogio.agoraIso(),
          updatedAt: relogio.agoraIso(),
        })
        .run()
    },

    programar(id, chave, ...comportamentos) {
      const estado = fakes.get(id)
      if (!estado) throw new Error(`especialista desconhecido: ${id}`)
      const fila = estado.filas.get(chave ?? '*') ?? []
      fila.push(...comportamentos)
      estado.filas.set(chave ?? '*', fila)
    },

    programarPadrao(id, comportamento) {
      const estado = fakes.get(id)
      if (!estado) throw new Error(`especialista desconhecido: ${id}`)
      estado.padrao = comportamento
    },

    aoChamar(id, chave, chamada, gancho) {
      const estado = fakes.get(id)
      if (!estado) throw new Error(`especialista desconhecido: ${id}`)
      estado.ganchos.push({ chave, chamada, fn: gancho })
    },

    async tick(tickOpcoes = {}) {
      return executarTick({
        db: tickOpcoes.db ?? db,
        especialistas: registro,
        agora: () => relogio.agora(),
        ipPortal: () => ip,
        maxCasosPorTick,
        leaseTtlMs,
        prazoAcaoMs,
        dono,
        modo: tickOpcoes.modo ?? 'on',
      })
    },

    async tickComCofre(destrancado, tickOpcoes = {}) {
      return runOrquestradorTick({
        db,
        especialistas: registro,
        agora: () => relogio.agora(),
        ipPortal: () => ip,
        maxCasosPorTick,
        leaseTtlMs,
        prazoAcaoMs,
        dono,
        modo: tickOpcoes.modo ?? 'on',
        getSettings: () => ({ dfeModuleEnabled: true }),
        isVaultUnlocked: () => destrancado,
      })
    },

    async rodar(ticks, rodarOpcoes = {}) {
      const passoMs = rodarOpcoes.passoMs ?? 10 * MINUTO
      const resumos: TickResumo[] = []
      for (let i = 0; i < ticks; i++) {
        if (i > 0) relogio.avancar(passoMs)
        const resumo = await harness.tick()
        resumos.push(resumo)
        await rodarOpcoes.aoTick?.(i, resumo)
      }
      return resumos
    },

    avancar(ms) {
      relogio.avancar(ms)
    },

    agoraIso() {
      return relogio.agoraIso()
    },

    casos() {
      return listarTodosOsCasos(db)
    },

    casoDeEmpresa(companyId) {
      return casoRepo.listarPorEmpresa(db, companyId)
    },

    censo() {
      return censoRepo.listar(db, { limite: 500 })
    },

    chamadas(id) {
      return fakes.get(id)?.chamadas ?? []
    },

    limbo(horas = 24) {
      return casoRepo.listarLimbo(db, relogio.agoraIso(), horas)
    },

    injetarCrash(companyId, crashOpcoes = {}) {
      const ttlMs = crashOpcoes.ttlMs ?? 20 * MINUTO
      const caso = listarTodosOsCasos(db).find(
        (linha) => linha.companyId === companyId && !TERMINAIS.has(linha.estado),
      )
      if (!caso) throw new Error(`injetarCrash: sem caso ativo para ${companyId}`)
      const claim = casoRepo.claim(db, caso.id, caso.versao, relogio.agoraIso())
      if (!claim) throw new Error('injetarCrash: claim recusado')
      const lease = leaseRepo.adquirir(db, {
        dimensao: 'certificado',
        chave: `empresa:${companyId}`,
        dono: crashOpcoes.dono ?? 'processo-morto',
        agoraIso: relogio.agoraIso(),
        ttlMs,
      })
      if (!lease.ok) throw new Error('injetarCrash: lease recusado')
      return { casoId: caso.id, leaseExpiraEm: lease.expiresEm }
    },

    atrasarCaso(companyId, atrasoMs) {
      const caso = listarTodosOsCasos(db).find(
        (linha) => linha.companyId === companyId && !TERMINAIS.has(linha.estado),
      )
      if (!caso) throw new Error(`atrasarCaso: sem caso ativo para ${companyId}`)
      const agoraIso = relogio.agoraIso()
      const atrasado = new Date(Date.parse(agoraIso) - atrasoMs).toISOString()
      const ok = casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: caso.estado,
        para: caso.estado,
        versaoEsperada: caso.versao,
        agoraIso,
        motivo: 'atraso-injetado',
        proximoEm: atrasado,
      })
      if (!ok) throw new Error('atrasarCaso: transição recusada')
      return casoRepo.getById(db, caso.id)!
    },

    bloquear(dimensao, chave, ateIso) {
      bloquear(db, dimensao, chave, ateIso, relogio.agoraIso())
    },

    configurarLimite(dimensao, chave, limite) {
      orcamentoRepo.garantir(db, { dimensao, chave, limite, agoraIso: relogio.agoraIso() })
    },

    esgotarOrcamento(dimensao, chave, limite) {
      orcamentoRepo.garantir(db, { dimensao, chave, limite, agoraIso: relogio.agoraIso() })
      const reserva = orcamentoRepo.reservar(db, {
        dimensao,
        chave,
        n: limite,
        agoraIso: relogio.agoraIso(),
      })
      if (!reserva.ok) throw new Error(`esgotarOrcamento recusado: ${reserva.motivo}`)
    },

    identidadesDuplicadas() {
      // Identidade de domínio recalculada aqui, sem passar por `identidadeCaso`:
      // empresa + ambiente + fato fiscal deve aparecer uma única vez no ledger.
      const contagem = new Map<string, number>()
      for (const linha of db.select().from(dfeColetaCasos).all()) {
        const identidade =
          linha.tipo === 'chave'
            ? `chave|${linha.companyId}|${linha.ambiente}|${linha.chaveAcesso ?? ''}`
            : `competencia|${linha.companyId}|${linha.ambiente}|${linha.modelo ?? ''}|${linha.competencia ?? ''}|${linha.direcao ?? ''}`
        contagem.set(identidade, (contagem.get(identidade) ?? 0) + 1)
      }
      return [...contagem.entries()]
        .filter(([, total]) => total > 1)
        .map(([identidade, total]) => `${identidade} (${total})`)
    },

    censoFingerprintsDuplicados() {
      const vistos = new Set<string>()
      const duplicados = new Set<string>()
      for (const linha of db
        .select({ fingerprint: dfeErroCenso.fingerprint })
        .from(dfeErroCenso)
        .all()) {
        if (vistos.has(linha.fingerprint)) duplicados.add(linha.fingerprint)
        vistos.add(linha.fingerprint)
      }
      return [...duplicados]
    },
  }

  return harness
}
