import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import type { AppSettings } from '@shared/types'

import {
  createParametrizacaoGateway,
  resolveParametrizacaoFetch,
  type ParametrizacaoAmbiente,
} from '../infrastructure/parametrizacao-adapter'

export interface ParametrizacaoDeps {
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault: unknown
}

interface CacheEntry {
  at: number
  data: ParametrizacaoResult
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const cache = new Map<string, CacheEntry>()

export interface ParametrizacaoResult {
  cMun: string
  competencia: string
  ambiente: ParametrizacaoAmbiente
  simulated: boolean
  convenioAderente: boolean | null
  servicos: Array<{ cTribNac: string; cTribMun?: string | null; descricao?: string | null }>
  aliquotaSugerida: number | null
  fonte: string
  fetchedAt: string
}

function cacheKey(cMun: string, competencia: string, ambiente: string): string {
  return `${ambiente}:${cMun}:${competencia}`
}

export async function consultarParametrizacao(
  db: AppDatabase,
  deps: ParametrizacaoDeps,
  input: {
    clientId: string
    cMun: string
    competencia: string
    uf?: string | null
    municipio?: string | null
    cServ?: string | null
    certificateId?: string | null
    ambiente?: ParametrizacaoAmbiente
  },
): Promise<ParametrizacaoResult> {
  const settings = deps.getSettings()
  const ambiente: ParametrizacaoAmbiente =
    input.ambiente ?? (settings.nfseProductionEnabled === true ? 'producao' : 'homologacao')
  const key = cacheKey(input.cMun, input.competencia, ambiente)
  const cached = cache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.data
  }

  const fetchImpl = resolveParametrizacaoFetch({
    db,
    vault: deps.vault,
    certificateId: input.certificateId ?? null,
    realTransportEnabled: settings.nfseRealTransportEnabled === true,
  })

  const simulated = !fetchImpl
  const gw = createParametrizacaoGateway(ambiente, fetchImpl)

  let convenioAderente: boolean | null = null
  let servicos: ParametrizacaoResult['servicos'] = []
  let aliquotaSugerida: number | null = null

  try {
    const conv = await gw.consultarConvenio(input.cMun)
    if (conv.convenio) convenioAderente = conv.convenio.aderenteAmbienteNacional
  } catch {
    // portal indisponível: mantém null
  }

  try {
    const svc = await gw.consultarServicos(input.cMun, input.competencia)
    if (svc.servicos) servicos = svc.servicos.servicos
  } catch {
    // mantém vazio
  }

  if (input.cServ) {
    try {
      const al = await gw.consultarAliquota(input.cMun, input.cServ, input.competencia)
      if (al.aliquota) aliquotaSugerida = al.aliquota.aliquota
    } catch {
      // mantém null
    }
  }

  const fetchedAt = new Date().toISOString()
  const fonte = simulated
    ? 'simulado (transporte desligado)'
    : convenioAderente === false
      ? 'portal: município não aderente'
      : 'portal parametrização municipal'

  const result: ParametrizacaoResult = {
    cMun: input.cMun,
    competencia: input.competencia,
    ambiente,
    simulated,
    convenioAderente,
    servicos,
    aliquotaSugerida,
    fonte,
    fetchedAt,
  }

  cache.set(key, { at: Date.now(), data: result })

  // Persiste snapshot (best-effort, não bloqueia).
  try {
    const { sql } = await import('drizzle-orm')
    const now = new Date().toISOString()
    const existing = db.get(
      sql`SELECT id FROM nfse_municipal_params WHERE client_id = ${input.clientId} AND c_mun = ${input.cMun}`,
    ) as { id: string } | undefined
    const payload = JSON.stringify(result)
    const uf = input.uf ?? null
    const municipio = input.municipio ?? null
    if (existing?.id) {
      db.run(
        sql`UPDATE nfse_municipal_params SET uf=${uf}, municipio=${municipio}, source='portal', status=${simulated ? 'simulado' : 'ok'}, payload_json=${payload}, fetched_at=${fetchedAt}, updated_by='parametrizacao-service', updated_at=${now} WHERE id=${existing.id}`,
      )
    } else {
      db.run(
        sql`INSERT INTO nfse_municipal_params (id,client_id,c_mun,uf,municipio,source,status,payload_json,fetched_at,updated_by,created_at,updated_at) VALUES (${randomUUID()},${input.clientId},${input.cMun},${uf},${municipio},'portal',${simulated ? 'simulado' : 'ok'},${payload},${fetchedAt},'parametrizacao-service',${now},${now})`,
      )
    }
  } catch {
    // best-effort
  }

  return result
}

export function resolveAliquotaEfetiva(input: {
  parametrizacao: ParametrizacaoResult | null
  taxSettingsIssAliquota: string | null | undefined
  perfilPAliq?: number | null
}): { aliquota: number | null; fonte: string } {
  if (input.parametrizacao?.aliquotaSugerida != null) {
    return { aliquota: input.parametrizacao.aliquotaSugerida, fonte: input.parametrizacao.fonte }
  }
  if (input.perfilPAliq != null && Number.isFinite(input.perfilPAliq)) {
    return { aliquota: input.perfilPAliq, fonte: 'perfil (exceção manual)' }
  }
  const tax = input.taxSettingsIssAliquota ? Number(input.taxSettingsIssAliquota) : null
  if (tax != null && Number.isFinite(tax)) {
    return { aliquota: tax, fonte: 'configurações fiscais (exceção)' }
  }
  return { aliquota: null, fonte: 'não resolvida' }
}

export function invalidateParametrizacaoCache(cMun?: string, competencia?: string): void {
  if (!cMun) {
    cache.clear()
    return
  }
  for (const key of Array.from(cache.keys())) {
    if (key.includes(`:${cMun}:${competencia ?? ''}`)) cache.delete(key)
  }
}
