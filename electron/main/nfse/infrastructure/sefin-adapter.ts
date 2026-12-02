import { createHash, randomUUID } from 'node:crypto'

export const SEFIN_ENVIRONMENTS = {
  producao: {
    sefin: 'https://sefin.nfse.gov.br',
    adn: 'https://adn.nfse.gov.br',
  },
  homologacao: {
    sefin: 'https://sefin.producaorestrita.nfse.gov.br',
    adn: 'https://adn.producaorestrita.nfse.gov.br',
  },
} as const

export type SefinAmbiente = keyof typeof SEFIN_ENVIRONMENTS

export interface SefinRequest {
  ambiente: SefinAmbiente
  method: 'POST' | 'GET'
  path: string
  body?: string
  idempotencyKey?: string
  certificateThumbprint?: string | null
  timeoutMs?: number
}

export interface NfseGatewayResponse {
  status: number
  protocolo?: string | null
  chaveAcesso?: string | null
  raw?: unknown
}

export interface NfseGateway {
  emitirDps(xml: string, meta: Record<string, unknown>): Promise<NfseGatewayResponse>
  consultarStatus(chave: string): Promise<NfseGatewayResponse>
  consultarDps(idDps: string): Promise<NfseGatewayResponse>
  cancelar(chave: string, motivo: string): Promise<NfseGatewayResponse>
  registrarEvento(
    chave: string,
    tipo: string,
    payload: Record<string, unknown>,
  ): Promise<NfseGatewayResponse>
}

/**
 * Adapter SEFIN Nacional com separação real de ambiente.
 * Transporte mTLS real é injetado via `fetchImpl` (cofre/PFX). Sem injeção em produção = fail-closed.
 * Em homologação sem certificado, opera em modo simulado explícito (nunca confundido com produção).
 */
export class SefinNacionalAdapter implements NfseGateway {
  constructor(
    private readonly ambiente: SefinAmbiente = 'homologacao',
    private readonly fetchImpl?: typeof fetch,
  ) {}

  get baseUrl(): string {
    return SEFIN_ENVIRONMENTS[this.ambiente].sefin
  }

  private ensureTransport(): void {
    if (!this.fetchImpl && this.ambiente === 'producao') {
      throw Object.assign(new Error('Transporte mTLS indisponivel em producao (fail-closed)'), {
        code: 'UNAVAILABLE',
      })
    }
  }

  private async request(req: SefinRequest): Promise<NfseGatewayResponse> {
    this.ensureTransport()
    const url = `${SEFIN_ENVIRONMENTS[req.ambiente].sefin}${req.path}`
    const headers: Record<string, string> = { 'Content-Type': 'application/xml' }
    if (req.idempotencyKey) headers['Idempotency-Key'] = req.idempotencyKey
    if (req.certificateThumbprint) headers['X-Cert-Thumbprint'] = req.certificateThumbprint
    if (!this.fetchImpl) {
      // Modo simulado explícito (homologação sem rede): resposta determinística, marcada como simulada.
      const seed = createHash('sha256')
        .update(`${req.method}:${req.path}:${req.body ?? ''}`)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase()
      if (req.method === 'GET')
        return { status: 200, raw: { simulado: true, ambiente: req.ambiente, url } }
      return {
        status: 201,
        protocolo: `SIM-PROT-${seed}`,
        chaveAcesso: `SIM-CHAVE-${seed}${randomUUID().slice(0, 4).toUpperCase()}`,
        raw: { simulado: true, ambiente: req.ambiente, url },
      }
    }
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), req.timeoutMs ?? 15000)
    try {
      const res = await this.fetchImpl(url, {
        method: req.method,
        headers,
        body: req.body,
        signal: ctrl.signal,
      })
      const text = await res.text().catch(() => '')
      let raw: unknown = text
      try {
        raw = text ? JSON.parse(text) : null
      } catch {
        /* xml/plain */
      }
      const out = raw as Record<string, unknown> | null
      return {
        status: res.status,
        protocolo: typeof out?.protocolo === 'string' ? out.protocolo : null,
        chaveAcesso: typeof out?.chaveAcesso === 'string' ? out.chaveAcesso : null,
        raw,
      }
    } finally {
      clearTimeout(t)
    }
  }

  async emitirDps(xml: string, meta: Record<string, unknown>): Promise<NfseGatewayResponse> {
    const ambiente = (meta.ambiente as SefinAmbiente) ?? this.ambiente
    if (ambiente !== 'producao' && ambiente !== 'homologacao') throw new Error('Ambiente invalido')
    return this.request({
      ambiente,
      method: 'POST',
      path: '/SefinNacional/dps',
      body: xml,
      idempotencyKey: typeof meta.idempotencyKey === 'string' ? meta.idempotencyKey : undefined,
      certificateThumbprint: typeof meta.thumbprint === 'string' ? meta.thumbprint : null,
    })
  }

  async consultarStatus(chave: string): Promise<NfseGatewayResponse> {
    return this.request({
      ambiente: this.ambiente,
      method: 'GET',
      path: `/SefinNacional/nfse/${encodeURIComponent(chave)}`,
    })
  }

  async consultarDps(idDps: string): Promise<NfseGatewayResponse> {
    return this.request({
      ambiente: this.ambiente,
      method: 'GET',
      path: `/SefinNacional/dps/${encodeURIComponent(idDps)}`,
    })
  }

  async cancelar(chave: string, motivo: string): Promise<NfseGatewayResponse> {
    return this.request({
      ambiente: this.ambiente,
      method: 'POST',
      path: `/SefinNacional/nfse/${encodeURIComponent(chave)}/eventos`,
      body: JSON.stringify({ tipo: '101101', motivo }),
    })
  }

  async registrarEvento(
    chave: string,
    tipo: string,
    payload: Record<string, unknown>,
  ): Promise<NfseGatewayResponse> {
    return this.request({
      ambiente: this.ambiente,
      method: 'POST',
      path: `/SefinNacional/nfse/${encodeURIComponent(chave)}/eventos`,
      body: JSON.stringify({ tipo, ...payload }),
    })
  }
}

export function createGateway(
  ambiente: SefinAmbiente = 'homologacao',
  fetchImpl?: typeof fetch,
): NfseGateway {
  return new SefinNacionalAdapter(ambiente, fetchImpl)
}
