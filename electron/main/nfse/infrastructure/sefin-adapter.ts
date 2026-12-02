import { createHash, randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import type { VaultService } from '../../vault/service'
import { getCertificateRow } from '../../db/repositories/certificates'
import { createMtlsFetch } from './mtls-transport'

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

export interface SefinGatewayOptions {
  /**
   * Base alternativa ao endereço oficial do ambiente (ex.: ponta de teste
   * local no spike). Sem override, comportamento idêntico ao atual.
   */
  baseUrlOverride?: string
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
    private readonly options: SefinGatewayOptions = {},
  ) {}

  get baseUrl(): string {
    return this.options.baseUrlOverride ?? SEFIN_ENVIRONMENTS[this.ambiente].sefin
  }

  private resolveBaseUrl(ambiente: SefinAmbiente): string {
    return this.options.baseUrlOverride ?? SEFIN_ENVIRONMENTS[ambiente].sefin
  }

  private ensureTransport(ambiente: SefinAmbiente): void {
    // Fail-closed por AMBIENTE DA REQUISIÇÃO (não só o do construtor): um
    // gateway construído em homologação nunca alcança produção sem mTLS,
    // mesmo que `meta.ambiente` venha como 'producao'.
    if (!this.fetchImpl && ambiente === 'producao') {
      throw Object.assign(new Error('Transporte mTLS indisponivel em producao (fail-closed)'), {
        code: 'UNAVAILABLE',
      })
    }
  }

  private async request(req: SefinRequest): Promise<NfseGatewayResponse> {
    this.ensureTransport(req.ambiente)
    const url = `${this.resolveBaseUrl(req.ambiente)}${req.path}`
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
  options?: SefinGatewayOptions,
): NfseGateway {
  return new SefinNacionalAdapter(ambiente, fetchImpl, options)
}

export interface RealTransportSource {
  db: AppDatabase
  vault: unknown
  certificateId: string | null | undefined
  /**
   * Espelha `settings.nfseRealTransportEnabled` (default false). Desligado =
   * sempre `undefined` (adapter segue simulado explícito em homologação e
   * fail-closed em produção).
   */
  realTransportEnabled: boolean
}

function asVaultService(vault: unknown): VaultService | null {
  if (!vault || typeof vault !== 'object') return null
  const candidate = vault as Partial<VaultService>
  if (typeof candidate.openPfx !== 'function') return null
  if (typeof candidate.openPfxPassword !== 'function') return null
  return vault as VaultService
}

/**
 * Resolve o `fetchImpl` mTLS a partir do PFX guardado no cofre.
 *
 * Retorna `undefined` (transporte simulado / fail-closed a montante) quando:
 * a flag está desligada, não há `certificateId`, o cofre está indisponível,
 * o certificado não tem material PFX ou a abertura falha. Nunca lança por
 * falta de material — nunca loga pfx/senha.
 */
export function resolveRealTransportFetch(source: RealTransportSource): typeof fetch | undefined {
  if (source.realTransportEnabled !== true) return undefined
  const certificateId = source.certificateId
  if (!certificateId) return undefined
  const vault = asVaultService(source.vault)
  if (!vault) return undefined
  let pfxEnc: string | null
  let pfxPasswordEnc: string | null
  let rowId: string
  try {
    const row = getCertificateRow(source.db, certificateId)
    pfxEnc = row.pfxEnc
    pfxPasswordEnc = row.pfxPasswordEnc
    rowId = row.id
  } catch {
    return undefined
  }
  if (!pfxEnc || !pfxPasswordEnc) return undefined
  let pfx: Buffer
  let passphrase: string
  try {
    pfx = vault.openPfx(rowId, pfxEnc)
    passphrase = vault.openPfxPassword(rowId, pfxPasswordEnc)
  } catch {
    return undefined
  }
  if (pfx.length === 0 || passphrase.length === 0) {
    // Best-effort: o Buffer do PFX é zerado antes de descartar; a passphrase
    // (string imutável) só tem a referência descartada — nunca logada.
    try {
      pfx.fill(0)
    } catch {
      /* best-effort */
    }
    return undefined
  }
  return createMtlsFetch({ pfx, passphrase })
}
