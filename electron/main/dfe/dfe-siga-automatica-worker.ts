import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import { logger } from '../logger'
import { listarEmpresasElegiveisSiga, type SigaEmpresaElegivel } from './dfe-siga-automatica'
import {
  mesCorrente,
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
  type SigaCompetenciasRunnerResultado,
} from './dfe-siga-competencias-runner'
import * as competenciasRepo from './repositories/dfe-siga-competencias'
import type { SigaXlsxFonte } from './dfe-siga-coleta'
import { createSigaSessaoFonte, type SigaSessaoManager } from './dfe-siga-sessao-fonte'
import type { MandatoRuntime } from './dfe-saida-status'
import { escolherCertificadoSiga, resolveDfeAnchorCnpj } from './dfe-transport'

/**
 * Worker da coleta automática de chaves de saída (SAÍDA) do SIGA.
 *
 * Roda em background (tick periódico, sem UI): planeja a competência corrente
 * para as empresas elegíveis (PJ ativa, UF=CE, e-CNPJ vinculado) e drena a
 * fila durável `dfe_siga_competencias` (status por mês, retomada após crash,
 * mês corrente sempre parcial). A fonte padrão usa a sessão invisível do app.
 *
 * Mandato em runtime (`mandato`):
 * - pausa global/empresa: nada é planejado nem executado; as linhas abertas são
 *   adiadas 15 min SEM consumir tentativa;
 * - `on`: só planeja (o orquestrador é o dono da execução);
 * - `shadow`: planeja e executa (lane antiga);
 * - `off`: não planeja nem executa.
 *
 * O próximo tick segue o relógio durável da coleta: quando o runner devolve
 * `proximaEm` (backoff de recuperação, retomada de linha ou teto de lote), o
 * worker acorda nesse prazo em vez de esperar o teto fixo de 6 h.
 */

export interface DfeSigaAutomaticaWorkerDeps {
  db: AppDatabase
  getSettings: () => { dfeModuleEnabled: boolean }
  isVaultUnlocked: () => boolean
  /** Fonte SIGA; ausente = derivada de `sessions` ou não calibrada. */
  fonte?: SigaXlsxFonte
  /** Gerenciador de sessões Electron (fonte SIGA invisível). */
  sessions?: SigaSessaoManager
  tickMs?: number
  bootDelayMs?: number
  /** Teto de empresas por tick (rotação pelo último acesso ao SIGA). */
  maxEmpresas?: number
  /** Raiz do acervo DF-e (importação de XMLs baixados do SIGA). */
  rootPath?: string
  /** Progresso ao vivo para a UI (canal `dfe:progress`). */
  broadcast?: (canal: string, payload?: unknown) => void
  /** Trilha de auditoria encadeada; nunca bloqueia o worker. */
  audit?: (
    tipo: string,
    entidade: string,
    id: string | null,
    meta?: Record<string, unknown>,
  ) => void
  /**
   * Só planeja competências (o orquestrador é quem as processa). Mantido para
   * chamadores antigos; com `mandato`, o modo por empresa governa e este flag
   * é ignorado.
   */
  somentePlanejar?: boolean
  /** Mandato compartilhado com as demais lanes (pausa e modo por empresa). */
  mandato?: MandatoRuntime
  /** Seam de teste: lista de empresas elegíveis (default: regra real). */
  listarElegiveis?: (db: AppDatabase, maxEmpresas?: number) => SigaEmpresaElegivel[]
  /** Relógio injetável (recheck do mandato e intervalo). */
  now?: () => number
  shouldStop?: () => boolean
}

/** Piso entre ticks para `proximaEm` vencido não virar laço quente. */
const INTERVALO_MINIMO_MS = 30_000

/**
 * Intervalo até o próximo tick: o menor entre o teto `tickMs` e o próximo
 * prazo devido (recuperação/backoff), com piso de 30 s. Determinístico: o
 * mesmo prazo e o mesmo relógio produzem sempre o mesmo intervalo.
 */
export function proximoIntervaloMs(
  proximaEm: string | null | undefined,
  agoraMs: number,
  tickMs: number,
): number {
  if (!proximaEm) return tickMs
  const alvo = Date.parse(proximaEm)
  if (!Number.isFinite(alvo)) return tickMs
  return Math.min(tickMs, Math.max(INTERVALO_MINIMO_MS, alvo - agoraMs))
}

export interface DfeSigaRodadaResultado {
  /** Empresas elegíveis consideradas. */
  empresas: number
  /** Empresas adiadas por pausa (linhas empurradas 15 min, sem tentativa). */
  pausadas: number
  /** Empresas puladas por modo `off`. */
  desligadas: number
  /** Competências criadas pelo planejador. */
  planejadas: number
  /** Empresas entregues à execução da lane antiga. */
  executaveis: number
  /** Menor prazo futuro de trabalho (recuperação/backoff/pausa). */
  proximaEm: string | null
  /** Resumo do runner quando houve execução. */
  resultado?: SigaCompetenciasRunnerResultado
}

/**
 * Um giro da coleta automática do SIGA, com o mandato aplicado empresa a
 * empresa. Exportado para teste: o agendador só chama isto e calcula o
 * intervalo.
 */
export async function executarRodadaSigaAutomatica(
  deps: DfeSigaAutomaticaWorkerDeps & { fonte: SigaXlsxFonte },
): Promise<DfeSigaRodadaResultado> {
  const { db } = deps
  const agora = deps.now?.() ?? Date.now()
  const recheck = deps.mandato?.recheckEm(agora) ?? new Date(agora + 15 * 60_000).toISOString()
  const planejaveis: SigaEmpresaElegivel[] = []
  const executaveis: string[] = []
  const pausadas = new Set<string>()
  const desligadas = new Set<string>()
  const adiarPausada = (companyId: string, motivo: string | null): void => {
    pausadas.add(companyId)
    // Nada abre sessão nem consome tentativa: só adia as linhas abertas.
    try {
      competenciasRepo.adiarEmpresa(
        db,
        companyId,
        recheck,
        `Mandato até ${recheck}: ${motivo ?? 'coleta bloqueada'}`,
      )
    } catch {
      /* adiamento nunca derruba o tick */
    }
  }
  // Pré-filtro ANTES do teto de rotação: empresa bloqueada não consome a vaga
  // de quem pode coletar. A classificação é guardada para adiar as pausadas.
  const classificar = (companyId: string): boolean => {
    const estado = deps.mandato!.estado(companyId)
    if (estado.pausada) {
      adiarPausada(companyId, estado.motivo)
      return false
    }
    if (estado.modo === 'off') {
      desligadas.add(companyId)
      return false
    }
    return true
  }
  const elegiveis = deps.listarElegiveis
    ? deps.listarElegiveis(db, deps.maxEmpresas)
    : listarEmpresasElegiveisSiga(
        db,
        deps.maxEmpresas,
        undefined,
        deps.mandato ? classificar : undefined,
      )

  for (const empresa of elegiveis) {
    if (deps.mandato) {
      // Relê: o mandato pode ter mudado entre a listagem e esta tarefa.
      const estado = deps.mandato.estado(empresa.companyId)
      if (estado.pausada) {
        adiarPausada(empresa.companyId, estado.motivo)
        continue
      }
      if (estado.modo === 'off') {
        desligadas.add(empresa.companyId)
        continue
      }
      planejaveis.push(empresa)
      if (estado.modo === 'shadow') executaveis.push(empresa.companyId)
    } else {
      planejaveis.push(empresa)
      executaveis.push(empresa.companyId)
    }
  }

  const corrente = mesCorrente()
  let planejadas = 0
  for (const empresa of planejaveis) {
    planejadas += planejarCompetenciasSiga(db, {
      companyId: empresa.companyId,
      cnpj: empresa.anchor,
      modelos: ['55', '65'],
      tiposOperacao: ['SAIDA'],
      periodoIni: corrente,
      periodoFim: corrente,
      origem: 'automatico',
    })
    // NFC-e de entrada: documentos endereçados à empresa. NF-e de entrada já
    // é coberta pela distribuição DF-e.
    planejadas += planejarCompetenciasSiga(db, {
      companyId: empresa.companyId,
      cnpj: empresa.anchor,
      modelos: ['65'],
      tiposOperacao: ['ENTRADA'],
      periodoIni: corrente,
      periodoFim: corrente,
      origem: 'automatico-entrada',
    })
  }

  const rodada: DfeSigaRodadaResultado = {
    empresas: elegiveis.length,
    pausadas: pausadas.size,
    desligadas: desligadas.size,
    planejadas,
    executaveis: executaveis.length,
    proximaEm: null,
  }

  const executarLegado = deps.somentePlanejar && !deps.mandato ? false : executaveis.length > 0
  if (!executarLegado) {
    if (pausadas.size > 0) rodada.proximaEm = recheck
    else if (executaveis.length > 0) {
      // Planejamento do mês corrente pode ter deixado linhas devidas agora.
      rodada.proximaEm = competenciasRepo.proximaRetomada(
        db,
        new Date(agora).toISOString(),
        executaveis,
      )
    }
    logger.info('dfe.siga_automatica.tick', {
      empresas: elegiveis.length,
      planejadas,
      pausadas: pausadas.size,
      desligadas: desligadas.size,
      executaveis: 0,
      somentePlanejar: deps.somentePlanejar ?? false,
    })
    return rodada
  }

  const resultado = await processarCompetenciasSiga(
    {
      db,
      sessions: deps.sessions,
      fonte: deps.fonte,
      broadcast: deps.broadcast,
      audit: deps.audit,
      limite: Math.max(elegiveis.length * 4, 8),
      rootPath: deps.rootPath,
    },
    // Só as empresas que pertencem à lane antiga (`shadow`). `on` é do
    // orquestrador e `off`/pausada nem foi planejada.
    { companyIds: executaveis },
  )
  rodada.resultado = resultado
  rodada.proximaEm =
    [resultado.proximaEm, pausadas.size > 0 ? recheck : null]
      .filter((iso): iso is string => !!iso)
      .sort()[0] ?? null
  // O tick automático não tem UI: o resumo fica no log estruturado.
  logger.info('dfe.siga_automatica.tick', {
    empresas: elegiveis.length,
    planejadas,
    pausadas: pausadas.size,
    desligadas: desligadas.size,
    executaveis: executaveis.length,
    processados: resultado.processados,
    concluidos: resultado.concluidos,
    parciais: resultado.parciais,
    erros: resultado.erros,
    semDados: resultado.semDados,
    adiadas: resultado.adiadas,
    proximaEm: resultado.proximaEm,
    chaves: resultado.chaves,
    enfileiradas: resultado.enfileiradas,
  })
  return rodada
}

let activeStop: (() => Promise<void>) | null = null

export function startDfeSigaAutomatico(deps: DfeSigaAutomaticaWorkerDeps): () => Promise<void> {
  if (activeStop) void activeStop()
  const tickMs = deps.tickMs ?? 6 * 60 * 60_000
  const bootDelayMs = deps.bootDelayMs ?? 60_000
  let inFlight: Promise<unknown> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let parado = false

  const fonte: SigaXlsxFonte | undefined =
    deps.fonte ??
    (deps.sessions
      ? createSigaSessaoFonte({
          sessions: deps.sessions,
          // Sessão e rota usam o MESMO CNPJ (âncora): certificado de outro
          // estabelecimento gera veredito falso de não-contribuinte.
          resolveCertificateId: (companyId) => {
            const cliente = getClient(deps.db, companyId)
            const alvo = cliente ? resolveDfeAnchorCnpj(deps.db, companyId, cliente.document) : null
            return escolherCertificadoSiga(deps.db, companyId, alvo)?.id ?? null
          },
        })
      : undefined)

  const agendar = (ms: number): void => {
    if (parado) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      void run()
    }, ms)
    timer.unref?.()
  }

  /** Um giro do worker; devolve o intervalo até o próximo. */
  const executar = async (): Promise<number> => {
    const settings = deps.getSettings()
    if (settings.dfeModuleEnabled === false) return tickMs
    if (!deps.isVaultUnlocked()) return tickMs
    if (!fonte) return tickMs
    const rodada = await executarRodadaSigaAutomatica({ ...deps, fonte })
    return proximoIntervaloMs(rodada.proximaEm, deps.now?.() ?? Date.now(), tickMs)
  }

  const run = (): Promise<unknown> => {
    if (inFlight) return inFlight
    const ciclo = Promise.resolve()
      .then(executar)
      .catch((err: unknown) => {
        // Falha por tick não derruba o loop: volta no teto normal.
        return `erro:${err instanceof Error ? err.message : String(err)}`
      })
      .then((resultado) => {
        const intervalo = typeof resultado === 'number' ? resultado : tickMs
        agendar(intervalo)
        return resultado
      })
      .finally(() => {
        if (inFlight === ciclo) inFlight = null
      })
    inFlight = ciclo
    return ciclo
  }

  const bootTimer = setTimeout(() => {
    void run()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    parado = true
    clearTimeout(bootTimer)
    if (timer) clearTimeout(timer)
    timer = null
    if (inFlight) {
      try {
        await inFlight
      } catch {
        /* encerramento nunca lança */
      }
    }
    if (activeStop === stop) activeStop = null
  }

  activeStop = stop
  return stop
}
