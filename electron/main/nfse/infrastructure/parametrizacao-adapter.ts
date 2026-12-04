import type { AppDatabase } from '../../db/database'

export const PARAMETRIZACAO_ENVIRONMENTS = {
  producao: 'https://adn.nfse.gov.br',
  homologacao: 'https://adn.producaorestrita.nfse.gov.br',
} as const

export type ParametrizacaoAmbiente = keyof typeof PARAMETRIZACAO_ENVIRONMENTS

export interface ParametrizacaoConvenio {
  cMun: string
  aderenteAmbienteNacional: boolean | null
  raw: unknown
}

export interface ParametrizacaoAliquota {
  cMun: string
  cServ: string
  competencia: string
  aliquota: number | null
  raw: unknown
}

export interface ParametrizacaoServico {
  cTribNac: string
  cTribMun?: string | null
  descricao?: string | null
}

export interface ParametrizacaoServicos {
  cMun: string
  competencia: string
  servicos: ParametrizacaoServico[]
  raw: unknown
}

export interface ParametrizacaoGateway {
  consultarConvenio(
    cMun: string,
  ): Promise<{ status: number; convenio: ParametrizacaoConvenio | null; raw?: unknown }>
  consultarAliquota(
    cMun: string,
    cServ: string,
    competencia: string,
  ): Promise<{ status: number; aliquota: ParametrizacaoAliquota | null; raw?: unknown }>
  consultarServicos(
    cMun: string,
    competencia: string,
  ): Promise<{ status: number; servicos: ParametrizacaoServicos | null; raw?: unknown }>
}

export class ParametrizacaoNacionalAdapter implements ParametrizacaoGateway {
  constructor(
    private readonly ambiente: ParametrizacaoAmbiente = 'homologacao',
    private readonly fetchImpl?: typeof fetch,
    private readonly baseUrlOverride?: string,
  ) {}

  get baseUrl(): string {
    return this.baseUrlOverride ?? PARAMETRIZACAO_ENVIRONMENTS[this.ambiente]
  }

  private async request(path: string): Promise<{ status: number; raw: unknown }> {
    const url = `${this.baseUrl}${path}`
    if (!this.fetchImpl) {
      return { status: 200, raw: { simulado: true, ambiente: this.ambiente, url } }
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 15000)
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      })
      const text = await res.text().catch(() => '')
      let raw: unknown = text
      try {
        raw = text ? JSON.parse(text) : null
      } catch {
        /* mantém texto */
      }
      return { status: res.status, raw }
    } finally {
      clearTimeout(t)
    }
  }

  async consultarConvenio(
    cMun: string,
  ): Promise<{ status: number; convenio: ParametrizacaoConvenio | null; raw?: unknown }> {
    const { status, raw } = await this.request(
      `/parametrizacao/${encodeURIComponent(cMun)}/convenio`,
    )
    const obj = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
    if (status >= 400 || !obj) return { status, convenio: null, raw }
    const params = (obj['parametrosConvenio'] ?? obj) as Record<string, unknown> | null
    const aderente = params?.['aderenteAmbienteNacional'] ?? params?.['aderente'] ?? null
    const isSimNao = (v: unknown): boolean | null => {
      if (v === true || v === 1 || v === '1' || v === 'S' || v === 's') return true
      if (v === false || v === 0 || v === '0' || v === 'N' || v === 'n') return false
      return null
    }
    return {
      status,
      convenio: {
        cMun,
        aderenteAmbienteNacional: isSimNao(aderente),
        raw: obj,
      },
      raw,
    }
  }

  async consultarAliquota(
    cMun: string,
    cServ: string,
    competencia: string,
  ): Promise<{ status: number; aliquota: ParametrizacaoAliquota | null; raw?: unknown }> {
    const path = `/parametrizacao/${encodeURIComponent(cMun)}/${encodeURIComponent(cServ)}/${encodeURIComponent(competencia)}/aliquota`
    const { status, raw } = await this.request(path)
    const obj = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
    if (status >= 400 || !obj) return { status, aliquota: null, raw }
    const aliquotas = obj['aliquotas'] as Record<string, unknown> | null
    // aliquotas é um mapa codigoServico -> Aliquota[]
    let list: Record<string, unknown>[] = []
    if (aliquotas && typeof aliquotas === 'object') {
      // tenta a chave cServ; senão pega a primeira lista disponível
      const byKey = aliquotas[cServ] ?? aliquotas[cServ.replace(/\D/g, '')]
      if (Array.isArray(byKey)) list = byKey as Record<string, unknown>[]
      else {
        const firstKey = Object.keys(aliquotas)[0]
        if (firstKey && Array.isArray(aliquotas[firstKey]))
          list = aliquotas[firstKey] as Record<string, unknown>[]
      }
    }
    // fallback: aliquota direta
    if (list.length === 0) {
      const direct = obj['aliquota'] ?? obj['Aliq'] ?? null
      const num =
        typeof direct === 'number' ? direct : typeof direct === 'string' ? Number(direct) : null
      if (Number.isFinite(num as number)) {
        return {
          status,
          aliquota: { cMun, cServ, competencia, aliquota: num as number, raw: obj },
          raw,
        }
      }
    }
    // escolhe a alíquota vigente na competência (DtIni <= competencia <= DtFim)
    let chosen: number | null = null
    for (const a of list) {
      if (!a) continue
      const al = a['Aliq'] ?? a['aliquota'] ?? a['valor'] ?? null
      const num = typeof al === 'number' ? al : typeof al === 'string' ? Number(al) : null
      if (!Number.isFinite(num as number)) continue
      const dtIni = a['DtIni'] ? String(a['DtIni']).slice(0, 10) : null
      const dtFim = a['DtFim'] ? String(a['DtFim']).slice(0, 10) : null
      const comp = competencia.slice(0, 10)
      if ((!dtIni || comp >= dtIni) && (!dtFim || comp <= dtFim)) {
        chosen = num as number
        break
      }
    }
    if (chosen === null && list.length > 0) {
      const a = list[0]!
      const al = a['Aliq'] ?? a['aliquota'] ?? a['valor'] ?? null
      const num = typeof al === 'number' ? al : typeof al === 'string' ? Number(al) : null
      if (Number.isFinite(num as number)) chosen = num as number
    }
    return {
      status,
      aliquota: {
        cMun,
        cServ,
        competencia,
        aliquota: chosen,
        raw: obj,
      },
      raw,
    }
  }

  async consultarServicos(
    cMun: string,
    competencia: string,
  ): Promise<{ status: number; servicos: ParametrizacaoServicos | null; raw?: unknown }> {
    const path = `/parametrizacao/${encodeURIComponent(cMun)}/${encodeURIComponent(competencia)}/servicos`
    const { status, raw } = await this.request(path)
    const obj = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null
    if (status >= 400 || !obj) return { status, servicos: null, raw }
    const list = Array.isArray(obj['servicos'])
      ? (obj['servicos'] as Record<string, unknown>[])
      : []
    const servicos: ParametrizacaoServico[] = list.map((s) => ({
      cTribNac: String(s['cTribNac'] ?? s['codigoTributacaoNacional'] ?? '').replace(/\D/g, ''),
      cTribMun: s['cTribMun'] != null ? String(s['cTribMun']) : null,
      descricao: typeof s['descricao'] === 'string' ? s['descricao'] : null,
    }))
    return {
      status,
      servicos: { cMun, competencia, servicos, raw: obj },
      raw,
    }
  }
}

export function createParametrizacaoGateway(
  ambiente: ParametrizacaoAmbiente = 'homologacao',
  fetchImpl?: typeof fetch,
  baseUrlOverride?: string,
): ParametrizacaoGateway {
  return new ParametrizacaoNacionalAdapter(ambiente, fetchImpl, baseUrlOverride)
}

export function resolveParametrizacaoFetch(source: {
  db: AppDatabase
  vault: unknown
  certificateId: string | null | undefined
  realTransportEnabled: boolean
}): typeof fetch | undefined {
  // Reusa a mesma resolução mTLS do SEFIN (mesmo PFX/certificado).
  if (source.realTransportEnabled !== true) return undefined
  if (!source.certificateId) return undefined
  // Import dinâmico para evitar ciclo.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { resolveRealTransportFetch } = require('./sefin-adapter')
  return resolveRealTransportFetch({
    db: source.db,
    vault: source.vault,
    certificateId: source.certificateId,
    realTransportEnabled: source.realTransportEnabled,
  })
}
