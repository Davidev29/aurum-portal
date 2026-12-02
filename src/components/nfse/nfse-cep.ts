// Opt-in BrasilAPI CEP lookup for the NFS-e module. Privacy-first: no request
// is made unless `enabled === true` (ADR 0007). The renderer never calls SEFIN;
// this helper only fills address fields from a public CEP service.
//
// TODO: migrate to a Main IPC handler (nfse:cepLookup) so the request goes
// through the same allowlist/audit path as the CNPJ lookup. Until then this
// wrapper keeps the lookup opt-in and best-effort.

import { onlyDigits } from '@shared/validation'

export interface NfseCepResult {
  cep: string
  state: string
  city: string
  neighborhood: string
  street: string
  service: string
}

export async function lookupNfseCep(
  cep: string,
  options: { enabled?: boolean } = {},
): Promise<NfseCepResult | null> {
  if (options.enabled !== true) return null
  const digits = onlyDigits(cep)
  if (digits.length !== 8) return null
  try {
    const response = await fetch(`https://brasilapi.com.br/api/cep/v1/${digits}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) return null
    const data = (await response.json()) as Record<string, unknown>
    return {
      cep: typeof data.cep === 'string' ? data.cep : digits,
      state: typeof data.state === 'string' ? data.state : '',
      city: typeof data.city === 'string' ? data.city : '',
      neighborhood: typeof data.neighborhood === 'string' ? data.neighborhood : '',
      street: typeof data.street === 'string' ? data.street : '',
      service: typeof data.service === 'string' ? data.service : '',
    }
  } catch {
    return null
  }
}
