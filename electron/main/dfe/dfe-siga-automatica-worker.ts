import type { AppDatabase } from '../db/database'
import { getClient } from '../db/repositories/clients'
import { logger } from '../logger'
import { listarEmpresasElegiveisSiga } from './dfe-siga-automatica'
import {
  mesCorrente,
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
} from './dfe-siga-competencias-runner'
import type { SigaXlsxFonte } from './dfe-siga-coleta'
import { createSigaSessaoFonte, type SigaSessaoManager } from './dfe-siga-sessao-fonte'
import { escolherCertificadoSiga, resolveDfeAnchorCnpj } from './dfe-transport'

/**
 * Worker da coleta automática de chaves de saída (SAÍDA) do SIGA.
 *
 * Roda em background (tick periódico, sem UI): planeja a competência corrente
 * para as empresas elegíveis (PJ ativa, UF=CE, e-CNPJ vinculado) e drena a
 * fila durável `dfe_siga_competencias` (status por mês, retomada após crash,
 * mês corrente sempre parcial). A fonte padrão usa a sessão invisível do app.
 *
 * O próximo tick segue o relógio durável da coleta: quando o runner devolve
 * `proximaEm` (backoff de recuperação, retomada de linha ou teto de lote), o
 * worker acorda nesse prazo em vez de esperar o teto fixo de 6 h — um backoff
 * de 5 min passa a valer 5 min de verdade.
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
   * Só planeja competências (o orquestrador é quem as processa). Usado quando
   * o orquestrador está em modo `on` para não haver dois donos do agendamento.
   */
  somentePlanejar?: boolean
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
    const elegiveis = listarEmpresasElegiveisSiga(deps.db, deps.maxEmpresas)
    const corrente = mesCorrente()
    let planejadas = 0
    for (const empresa of elegiveis) {
      planejadas += planejarCompetenciasSiga(deps.db, {
        companyId: empresa.companyId,
        cnpj: empresa.anchor,
        modelos: ['55', '65'],
        tiposOperacao: ['SAIDA'],
        periodoIni: corrente,
        periodoFim: corrente,
        origem: 'automatico',
      })
      // NFC-e de entrada: documentos endereçados à empresa. NF-e de
      // entrada já é coberta pela distribuição DF-e.
      planejadas += planejarCompetenciasSiga(deps.db, {
        companyId: empresa.companyId,
        cnpj: empresa.anchor,
        modelos: ['65'],
        tiposOperacao: ['ENTRADA'],
        periodoIni: corrente,
        periodoFim: corrente,
        origem: 'automatico-entrada',
      })
    }
    if (deps.somentePlanejar) {
      // O orquestrador é o dono do agendamento: este worker só garante as
      // linhas de competência do mês; quem as processa é o despachante.
      logger.info('dfe.siga_automatica.tick', {
        empresas: elegiveis.length,
        planejadas,
        somentePlanejar: true,
      })
      return tickMs
    }
    const resultado = await processarCompetenciasSiga({
      db: deps.db,
      sessions: deps.sessions,
      fonte,
      broadcast: deps.broadcast,
      audit: deps.audit,
      limite: Math.max(elegiveis.length * 4, 8),
      rootPath: deps.rootPath,
    })
    // O tick automático não tem UI: o resumo fica no log estruturado.
    logger.info('dfe.siga_automatica.tick', {
      empresas: elegiveis.length,
      planejadas,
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
    return proximoIntervaloMs(resultado.proximaEm, Date.now(), tickMs)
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
  }

  activeStop = stop
  return stop
}
