import type { AppDatabase } from '../db/database'
import { logger } from '../logger'
import { listarEmpresasElegiveisSiga } from './dfe-siga-automatica'
import {
  mesCorrente,
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
} from './dfe-siga-competencias-runner'
import type { SigaXlsxFonte } from './dfe-siga-coleta'
import { createSigaSessaoFonte, type SigaSessaoManager } from './dfe-siga-sessao-fonte'
import { listDfeLinkedCertificateCandidates } from './dfe-transport'

/**
 * Worker da coleta automática de chaves de saída (SAÍDA) do SIGA.
 *
 * Roda em background (tick periódico, sem UI): planeja a competência corrente
 * para as empresas elegíveis (PJ ativa, UF=CE, e-CNPJ vinculado) e drena a
 * fila durável `dfe_siga_competencias` (status por mês, retomada após crash,
 * mês corrente sempre parcial). A fonte padrão usa a sessão invisível do app.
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
  /**
   * Só planeja competências (o orquestrador é quem as processa). Usado quando
   * o orquestrador está em modo `on` para não haver dois donos do agendamento.
   */
  somentePlanejar?: boolean
  shouldStop?: () => boolean
}

let activeStop: (() => Promise<void>) | null = null

export function startDfeSigaAutomatico(deps: DfeSigaAutomaticaWorkerDeps): () => Promise<void> {
  if (activeStop) void activeStop()
  const tickMs = deps.tickMs ?? 6 * 60 * 60_000
  const bootDelayMs = deps.bootDelayMs ?? 60_000
  let inFlight: Promise<unknown> | null = null
  let interval: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null

  const fonte: SigaXlsxFonte | undefined =
    deps.fonte ??
    (deps.sessions
      ? createSigaSessaoFonte({
          sessions: deps.sessions,
          resolveCertificateId: (companyId) =>
            listDfeLinkedCertificateCandidates(deps.db, companyId)[0]?.id ?? null,
        })
      : undefined)

  const run = (): Promise<unknown> => {
    if (inFlight) return inFlight
    inFlight = Promise.resolve()
      .then(async () => {
        const settings = deps.getSettings()
        if (settings.dfeModuleEnabled === false) return 'desativado'
        if (!deps.isVaultUnlocked()) return 'cofre-bloqueado'
        if (!fonte) return 'nao-calibrada'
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
          return { empresas: elegiveis.length, planejadas, somentePlanejar: true }
        }
        const resultado = await processarCompetenciasSiga({
          db: deps.db,
          sessions: deps.sessions,
          fonte,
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
          chaves: resultado.chaves,
          enfileiradas: resultado.enfileiradas,
        })
        return resultado
      })
      .catch((err: unknown) => {
        // Falha por tick não derruba o loop.
        return `erro:${err instanceof Error ? err.message : String(err)}`
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }

  bootTimer = setTimeout(() => {
    void run()
    interval = setInterval(() => void run(), tickMs)
    interval.unref?.()
  }, bootDelayMs)
  bootTimer.unref?.()

  const stop = async () => {
    if (bootTimer) clearTimeout(bootTimer)
    if (interval) clearInterval(interval)
    bootTimer = null
    interval = null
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
