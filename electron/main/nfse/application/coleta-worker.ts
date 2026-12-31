import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'
import { listClients } from '../../db/repositories/clients'
import { listCertificates } from '../../db/repositories/certificates'
import { logger } from '../../logger'
import * as nsuControlRepo from '../infrastructure/nfse-nsu-control'
import { buscarTomadas, resolverAmbienteNfse, type TomadasDeps } from './tomadas-service'
import { normalizarTiposDocumentoNfse } from './acervo-normalizacao'
import { reconciliarEventosPendentes } from './eventos-nfse'
import { coletaKey, releaseColeta, tryAcquireColeta } from './coleta-lock'

/**
 * Passo NFS-e do Worker DF-e.
 *
 * O Worker NÃO fala com o ADN diretamente: ele orquestra `buscarTomadas`, que
 * é a única dona do cursor `nfse_nsu_control` e do acervo
 * `nfse_collected_notes`. Cada empresa é isolada: falha de uma nunca derruba
 * as demais nem a ronda DF-e.
 */
export interface NfseColetaWorkerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  broadcast?: (channel: string, payload?: unknown) => void
  vault?: unknown
  audit: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  now?: () => number
  /** Injeção para testes/spikes (default: gateway mTLS do cofre). */
  gatewayFactory?: TomadasDeps['gatewayFactory']
  /** Janela mínima entre coletas da mesma empresa (default 60 min). */
  cooldownMs?: number
  /** Teto de documentos por empresa/ronda (default 500). */
  limitePorEmpresa?: number
  /**
   * Máximo de empresas por ronda. Default: todas as empresas ativas (a janela
   * de 60 min por empresa e o backoff continuam sendo o controle de consumo).
   */
  maxEmpresas?: number
}

export interface NfseColetaEmpresaResultado {
  companyId: string
  companyName: string
  outcome: 'coletado' | 'sem-dados' | 'pulado' | 'erro'
  message?: string
  nsuInicial?: number
  nsuFinal?: number
  hasMore?: boolean
  novas?: number
  atualizadas?: number
}

export interface NfseColetaRoundResult {
  ran: boolean
  reason?: string
  ambiente?: string
  empresasConsultadas: number
  empresasPuladas: number
  empresasErro: number
  /** Empresas puladas por não terem certificado A1 com PFX no cofre. */
  empresasSemCertificado: number
  encontradas: number
  novas: number
  atualizadas: number
  /** Empresas cuja coleta retornou `hasMore` (há mais no ADN). */
  hasMore: number
  perCompany: NfseColetaEmpresaResultado[]
}

const HORA_MS = 60 * 60_000
const BACKOFF_ESCALONADO_MS = [HORA_MS, 6 * HORA_MS, 24 * HORA_MS]

function proximoBackoff(errorCount: number, nowMs: number): string {
  const idx = Math.min(Math.max(errorCount, 1) - 1, BACKOFF_ESCALONADO_MS.length - 1)
  return new Date(nowMs + BACKOFF_ESCALONADO_MS[idx]!).toISOString()
}

function vazio(reason: string): NfseColetaRoundResult {
  return {
    ran: false,
    reason,
    empresasConsultadas: 0,
    empresasPuladas: 0,
    empresasErro: 0,
    empresasSemCertificado: 0,
    encontradas: 0,
    novas: 0,
    atualizadas: 0,
    hasMore: 0,
    perCompany: [],
  }
}

export async function runNfseColetaRound(
  deps: NfseColetaWorkerDeps,
  isStopped: () => boolean = () => false,
): Promise<NfseColetaRoundResult> {
  const nowFn = deps.now ?? (() => Date.now())
  const settings = deps.getSettings()

  if (settings.nfseModuleEnabled !== true) return vazio('Módulo NFS-e desativado')
  // Normalização do acervo legado não depende de transporte: roda mesmo numa
  // ronda sem coleta para evento/DPS deixarem de aparecer como nota.
  const root = settings.filesRoot?.path
  if (root) {
    try {
      await normalizarTiposDocumentoNfse(deps.db, root, 50)
    } catch {
      /* best-effort: a coleta segue */
    }
  }
  // Evento que chegou antes da nota: aplica assim que a nota existir.
  try {
    reconciliarEventosPendentes(deps.db, 200)
  } catch {
    /* best-effort: a coleta segue */
  }
  if (settings.dfeNfseEnabled !== true) return vazio('Passo NFS-e do Worker desativado')
  // Sem transporte real a coleta é simulada (lista vazia): o Worker não tem o
  // que buscar nem monitorar. O botão manual continua dando feedback do modo.
  if (settings.nfseRealTransportEnabled !== true) return vazio('Transporte real NFS-e desligado')
  if (!deps.isVaultUnlocked()) return vazio('Cofre bloqueado')
  // Sem pasta de arquivos a coleta não teria onde arquivar XML/PDF e o cursor
  // avançaria sobre notas inoperáveis: pula a ronda com motivo explícito.
  if (!root) return vazio('Pasta de arquivos não configurada')

  const ambiente = resolverAmbienteNfse(settings)
  const cooldownMs = deps.cooldownMs ?? HORA_MS
  const limite = deps.limitePorEmpresa ?? 500
  const maxEmpresas = deps.maxEmpresas ?? Number.POSITIVE_INFINITY

  const empresas = listClients(deps.db, { status: 'active' }).filter(
    (client) => (client.document ?? '').replace(/\D/g, '').length > 0,
  )

  const resultado: NfseColetaRoundResult = {
    ran: true,
    ambiente,
    empresasConsultadas: 0,
    empresasPuladas: 0,
    empresasErro: 0,
    empresasSemCertificado: 0,
    encontradas: 0,
    novas: 0,
    atualizadas: 0,
    hasMore: 0,
    perCompany: [],
  }

  for (const empresa of empresas) {
    if (isStopped()) break
    if (resultado.empresasConsultadas >= maxEmpresas) break

    const cnpj = (empresa.document ?? '').replace(/\D/g, '')
    const controle = nsuControlRepo.get(deps.db, empresa.id, cnpj, ambiente)
    const nowMs = nowFn()

    if (controle?.backoffUntil && Date.parse(controle.backoffUntil) > nowMs) {
      resultado.empresasPuladas += 1
      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: 'pulado',
        message: `backoff até ${controle.backoffUntil}`,
      })
      continue
    }

    if (controle?.lastSyncAt && nowMs - Date.parse(controle.lastSyncAt) < cooldownMs) {
      resultado.empresasPuladas += 1
      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: 'pulado',
        message: 'janela de consulta ainda não venceu',
      })
      continue
    }

    // Sem certificado A1 com PFX não há mTLS possível: pula SEM penalizar com
    // backoff (assim que o certificado for vinculado, a empresa entra na
    // próxima ronda). O erro de transporte real fica reservado a falhas reais.
    // Histórico incluído: a cadeia de renovação pode esconder um certificado
    // A1 com PFX válido atrás do certificado "atual" (ex.: Windows). A coleta
    // precisa enxergar o material mTLS disponível em toda a cadeia.
    const certificados = listCertificates(deps.db, {
      clientId: empresa.id,
      status: 'all',
      includeHistory: true,
    })
    const temCertificado = certificados.some((c) => c.hasPfx && c.status !== 'expired')
    if (!temCertificado) {
      resultado.empresasPuladas += 1
      resultado.empresasSemCertificado += 1
      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: 'pulado',
        message: 'sem certificado A1 com PFX no cofre',
      })
      continue
    }

    const key = coletaKey(empresa.id, ambiente)
    if (!tryAcquireColeta(key)) {
      resultado.empresasPuladas += 1
      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: 'pulado',
        message: 'coleta em andamento',
      })
      continue
    }

    try {
      resultado.empresasConsultadas += 1
      const coleta = await buscarTomadas(
        deps.db,
        {
          getSettings: deps.getSettings,
          isVaultUnlocked: deps.isVaultUnlocked,
          audit: deps.audit,
          vault: deps.vault,
          gatewayFactory: deps.gatewayFactory,
        },
        { clientId: empresa.id, limite, ambiente },
      )

      resultado.encontradas += coleta.encontradas
      resultado.novas += coleta.novas
      resultado.atualizadas += coleta.atualizadas
      if (coleta.hasMore) resultado.hasMore += 1

      nsuControlRepo.upsert(deps.db, {
        clientId: empresa.id,
        cnpjConsulta: cnpj,
        ambiente,
        ultNsu: String(coleta.nsuFinal),
        lastSyncAt: new Date(nowMs).toISOString(),
        lastError: null,
        backoffUntil: null,
        errorCount: 0,
      })

      if (coleta.novas > 0 || coleta.atualizadas > 0) {
        deps.broadcast?.('nfse:changed', { origem: 'worker', clientId: empresa.id })
      }

      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: coleta.encontradas > 0 ? 'coletado' : 'sem-dados',
        nsuInicial: coleta.nsuInicial,
        nsuFinal: coleta.nsuFinal,
        hasMore: coleta.hasMore,
        novas: coleta.novas,
        atualizadas: coleta.atualizadas,
      })
    } catch (err) {
      resultado.empresasErro += 1
      const mensagem = (err instanceof Error ? err.message : String(err)).slice(0, 500)
      logger.warn('nfse.coleta_empresa_falhou', {
        companyId: empresa.id,
        ambiente,
        message: mensagem.slice(0, 300),
      })
      const errorCount = (controle?.errorCount ?? 0) + 1
      nsuControlRepo.upsert(deps.db, {
        clientId: empresa.id,
        cnpjConsulta: cnpj,
        ambiente,
        ultNsu: controle?.ultNsu ?? '0',
        lastError: mensagem,
        backoffUntil: proximoBackoff(errorCount, nowMs),
        errorCount,
      })
      resultado.perCompany.push({
        companyId: empresa.id,
        companyName: empresa.name,
        outcome: 'erro',
        message: mensagem,
      })
    } finally {
      releaseColeta(key)
    }
  }

  return resultado
}
