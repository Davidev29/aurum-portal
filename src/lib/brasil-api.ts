/**
 * BrasilAPI — consulta de CNPJ para pré-preenchimento do tomador.
 * Best-effort, com consentimento: nunca bloqueia a emissão em caso de falha.
 * https://brasilapi.com.br/docs#tag/CNPJ
 */

export interface BrasilApiCnpj {
  cnpj: string
  razao_social?: string
  nome_fantasia?: string
  descricao_situacao_cadastral?: string
  logradouro?: string
  numero?: string
  complemento?: string
  bairro?: string
  municipio?: string
  uf?: string
  cep?: string
  codigo_municipio_ibge?: string | number
  email?: string
  ddd_telefone_1?: string
}

export interface TomadorSugestao {
  nome: string
  logradouro?: string
  numero?: string
  complemento?: string
  bairro?: string
  municipio?: string
  uf?: string
  cep?: string
  cMun?: string
  email?: string
  telefone?: string
}

export async function consultarCnpjBrasilApi(
  documento: string,
  timeoutMs = 8000,
): Promise<TomadorSugestao | null> {
  const digits = documento.replace(/\D/g, '')
  if (digits.length !== 14) return null
  const controller = new AbortController()
  const timer = window.setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${digits}`, {
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data = (await res.json()) as BrasilApiCnpj
    const nome = data.razao_social || data.nome_fantasia || ''
    if (!nome) return null
    return {
      nome,
      logradouro: data.logradouro,
      numero: data.numero,
      complemento: data.complemento,
      bairro: data.bairro,
      municipio: data.municipio,
      uf: data.uf,
      cep: data.cep?.replace(/\D/g, ''),
      cMun: data.codigo_municipio_ibge != null ? String(data.codigo_municipio_ibge) : undefined,
      email: data.email,
      telefone: data.ddd_telefone_1,
    }
  } catch {
    return null
  } finally {
    window.clearTimeout(timer)
  }
}
