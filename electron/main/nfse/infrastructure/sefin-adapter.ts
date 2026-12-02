import { AppError } from '../../errors'

export interface NfseGatewayResponse {
  status: number
  protocolo?: string | null
  chaveAcesso?: string | null
  raw?: unknown
}

export interface NfseGateway {
  emitirDps(xml: string, meta: Record<string, unknown>): Promise<NfseGatewayResponse>
  consultarStatus(chave: string): Promise<NfseGatewayResponse>
  cancelar(chave: string, motivo: string): Promise<NfseGatewayResponse>
}

/** Stub adapter: em dev retorna sucesso mock. TODO mTLS real. */
export class SefinNacionalAdapter implements NfseGateway {
  constructor(private readonly baseUrl: string) {}

  async emitirDps(xml: string, meta: Record<string, unknown>): Promise<NfseGatewayResponse> {
    if (!xml) throw new AppError('VALIDATION', 'XML vazio')
    // mock success
    const chave = `MOCK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return { status: 201, protocolo: `PROT-${Date.now()}`, chaveAcesso: chave, raw: { meta } }
  }

  async consultarStatus(chave: string): Promise<NfseGatewayResponse> {
    return { status: 200, chaveAcesso: chave, raw: { status: 'autorizada' } }
  }

  async cancelar(chave: string, motivo: string): Promise<NfseGatewayResponse> {
    return { status: 200, chaveAcesso: chave, raw: { cancelado: true, motivo } }
  }
}

export function createGateway(baseUrl?: string): NfseGateway {
  return new SefinNacionalAdapter(baseUrl ?? 'https://sefin.nacional.mock')
}
