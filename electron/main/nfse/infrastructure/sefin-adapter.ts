import { gunzipSync } from 'node:zlib'
import type { AppDatabase } from '../../db/database'
import type { VaultService } from '../../vault/service'
import { getCertificateRow } from '../../db/repositories/certificates'
import { classificarDocumentoNfseXml, type NfseEventoDetalhe } from '../domain/documento-nfse'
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

/**
 * Nota de serviço tomada (cliente = tomador) retornada pela busca automatizada.
 * `xmlBase64`/`pdfBase64` vêm do portal quando disponíveis; ausentes = só
 * metadados (o serviço de tomadas arquiva o que chegou e completa o par depois).
 */
export interface TomadaConsultada {
  chaveAcesso: string
  /**
   * NSU deste item no lote do ADN quando o portal o expõe por item
   * (`NSU`/`nsu`/`Nsu` em `LoteDFe`). Nem todo lote traz NSU por item —
   * nesse caso o cursor da coleta usa o `ultimoNSU`/`maiorNSU` do lote
   * (top-level). Ver `nfse-nsu-control.ts`.
   */
  nsu?: number | string | null
  numero?: string | null
  competencia?: string | null
  emitenteNome?: string | null
  emitenteDocumento?: string | null
  valorCentavos?: number | null
  situacao?: string | null
  xmlBase64?: string | null
  pdfBase64?: string | null
}

/**
 * Evento NFS-e (cancelamento/substituição) recebido na distribuição.
 * NUNCA vira nota: o serviço aplica a situação na nota-pai quando existir.
 */
export interface NfseEventoConsultado extends NfseEventoDetalhe {
  nsu?: number | string | null
  /** XML do evento em claro (base64) para arquivamento e reaplicação. */
  xmlBase64?: string | null
}

export interface TomadasFiltro {
  /** Documento (só dígitos) do tomador — em geral o CNPJ do cliente. */
  tomadorDocumento: string
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  /** Dica de teto por chamada ao portal; o teto TOTAL da coleta (default 500) é do serviço de tomadas. */
  limite?: number
  /** NSU inicial do ADN Contribuintes (0 = desde o início do acervo). */
  nsu?: number | string
  /** CNPJ/CPF consultado quando diferente do titular do certificado. */
  cnpjConsulta?: string
}

export interface NfseGateway {
  /**
   * Busca automatizada de NFS-e TOMADAS (cliente como tomador).
   * Modo simulado (sem transporte real): retorna lista vazia com
   * `raw.simulado = true` — nunca inventa chave fiscal.
   */
  consultarTomadas(filtro: TomadasFiltro): Promise<{
    status: number
    tomadas: TomadaConsultada[]
    /** Eventos da página: aplicados à nota-pai, nunca persistidos como nota. */
    eventos?: NfseEventoConsultado[]
    raw?: unknown
  }>
  /**
   * Baixa um documento da tomada (XML fiscal ou PDF/DANFSe).
   * Simulado sem transporte: 404 explícito com `raw.simulado = true`.
   */
  obterDocumento(
    chave: string,
    formato: 'xml' | 'pdf',
  ): Promise<{ status: number; bytesBase64?: string | null; raw?: unknown }>
}

export interface SefinGatewayOptions {
  /**
   * Base alternativa ao endereço oficial do ambiente (ex.: ponta de teste
   * local no spike). Sem override, comportamento idêntico ao atual.
   */
  baseUrlOverride?: string
}

/** Lê um bloco XML (com ou sem prefixo de namespace). */
function xmlBloco(xml: string, names: string[]): string | null {
  for (const name of names) {
    const re = new RegExp(
      `<(?:[\\w.-]+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${name}>`,
      'i',
    )
    const value = re.exec(xml)?.[1]
    if (value) return value
  }
  return null
}

/** Lê uma tag XML (com ou sem prefixo de namespace). */
function xmlTag(xml: string | null, names: string[]): string | null {
  if (!xml) return null
  for (const name of names) {
    const re = new RegExp(`<(?:[\\w.-]+:)?${name}\\b[^>]*>([^<]*)<\\/(?:[\\w.-]+:)?${name}>`, 'i')
    const value = re.exec(xml)?.[1]?.trim()
    if (value) return value
  }
  return null
}

/** `ArquivoXml` do ADN vem em GZip+Base64; o acervo guarda XML em claro. */
function decodeXmlDoAdn(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  try {
    const buffer = Buffer.from(value, 'base64')
    if (buffer.length === 0) return null
    const xml = (buffer[0] === 0x1f && buffer[1] === 0x8b ? gunzipSync(buffer) : buffer).toString(
      'utf8',
    )
    return xml.trim().length > 0 ? xml : null
  } catch {
    return null
  }
}

function metadataDoXml(xml: string, item: Record<string, unknown>): Partial<TomadaConsultada> {
  const dh = xmlTag(xml, ['dhEmi', 'dCompet', 'dhEmiNfse']) ?? ''
  // Valor só quando a tag existe: ausência é null (nunca 0 inventado).
  const valorTexto = xmlTag(xml, ['vServ', 'vServico'])
  const valor = valorTexto ? Number(valorTexto) : Number.NaN
  // Identidade da nota: Id do infNFSe é a fonte. chNFSe só é usado quando não
  // há Id (pode aparecer aninhado num documento de dedução e não identifica a
  // nota); o ChaveAcesso do envelope é cross-check. Divergência Id × envelope
  // = fail-closed (chave vazia, documento contado).
  const valida50 = (valor: string | null | undefined): valor is string =>
    Boolean(valor) && /^[0-9A-Za-z]{50}$/.test(valor!)
  const chaveId =
    /<(?:[\w.-]+:)?infNFSe\b[^>]*\bId\s*=\s*"NFS([0-9A-Za-z]{50})"/i.exec(xml)?.[1] ?? null
  const chaveXml = xmlTag(xml, ['chNFSe', 'ChaveAcesso', 'chAcesso'])
  const chaveItem = typeof item['ChaveAcesso'] === 'string' ? item['ChaveAcesso'].trim() : null
  const fonte =
    chaveId ?? (valida50(chaveXml) ? chaveXml : null) ?? (valida50(chaveItem) ? chaveItem : null)
  const chave50 = valida50(fonte) ? fonte : ''
  const divergente = Boolean(chave50) && valida50(chaveItem) && chaveItem !== chave50
  return {
    chaveAcesso: divergente ? '' : chave50,
    numero:
      (typeof item['Numero'] === 'string' ? item['Numero'] : null) ??
      xmlTag(xml, ['nNFSe', 'nNF', 'Numero', 'nDps']),
    competencia: /^(19|20)\d{2}-(0[1-9]|1[0-2])/.exec(dh)?.[0] ?? null,
    emitenteNome:
      (typeof item['EmitenteNome'] === 'string' ? item['EmitenteNome'] : null) ??
      xmlTag(xml, ['xNome', 'RazaoSocial', 'xNomPrest']),
    emitenteDocumento:
      (typeof item['EmitenteDocumento'] === 'string' ? item['EmitenteDocumento'] : null) ??
      xmlTag(xmlBloco(xml, ['prest', 'prestador', 'emit']), ['CNPJ', 'CPF']) ??
      xmlTag(xml, ['CNPJ', 'CPF']),
    valorCentavos: Number.isFinite(valor) ? Math.round(valor * 100) : null,
  }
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

  /**
   * Distribuição de documentos do ADN Contribuintes (rota oficial):
   * `GET /contribuintes/DFe/{NSU}?cnpjConsulta=...&lote=true`.
   * O endpoint `/SefinNacional/tomadas` usado antes não existe na documentação
   * pública e nunca devolveu notas em ambiente real.
   */
  async consultarTomadas(filtro: TomadasFiltro): Promise<{
    status: number
    tomadas: TomadaConsultada[]
    eventos?: NfseEventoConsultado[]
    raw?: unknown
  }> {
    const nsu = Number(filtro.nsu ?? 0)
    // Sem transporte real = simulado explícito com lista VAZIA (nunca inventa nota fiscal).
    if (!this.fetchImpl) {
      return {
        status: 200,
        tomadas: [],
        raw: { simulado: true, ambiente: this.ambiente, nsu, filtro: { ...filtro } },
      }
    }
    const params = new URLSearchParams({ lote: 'true' })
    const cnpjConsulta = String(filtro.cnpjConsulta ?? filtro.tomadorDocumento ?? '').replace(
      /\D/g,
      '',
    )
    if (cnpjConsulta) {
      // A rota oficial separa pessoa jurídica (cnpjConsulta) de pessoa física
      // (cpfConsulta); enviar CPF em cnpjConsulta faz o ADN recusar a consulta.
      params.set(cnpjConsulta.length === 11 ? 'cpfConsulta' : 'cnpjConsulta', cnpjConsulta)
    }
    const url = `${SEFIN_ENVIRONMENTS[this.ambiente].adn}/contribuintes/DFe/${Number.isFinite(nsu) ? nsu : 0}?${params.toString()}`
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 20000)
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: ctrl.signal,
      })
      const text = await res.text().catch(() => '')
      let raw: unknown = null
      try {
        raw = text ? JSON.parse(text) : null
      } catch {
        /* mantém vazio: contrato ADN é JSON */
      }
      // 200 com corpo não-JSON (página de login/WAF) NÃO é "sem documentos":
      // seria mascarar uma sessão inválida e limpar o erro do cursor.
      if (res.ok && text.trim() !== '' && raw === null) {
        return {
          status: 502,
          tomadas: [],
          raw: { motivo: 'resposta-nao-json', httpStatus: res.status, bytes: text.length },
        }
      }
      const obj = (raw ?? {}) as Record<string, unknown>
      const codigo = obj['Codigo'] ?? obj['codigo'] ?? obj['CodigoErro'] ?? null
      const mensagem =
        obj['Mensagem'] ?? obj['mensagem'] ?? obj['Descricao'] ?? obj['descricao'] ?? null
      const loteCru = obj['LoteDFe'] ?? obj['loteDFe']
      // 404 da distribuição do ADN = não há documentos a partir do NSU
      // informado. A documentação cita E2220/E2230/E2240, mas o portal já
      // respondeu 404 com outros códigos E com `LoteDFe` VAZIO: sem itens o
      // significado é o mesmo (fim do lote), nunca falha da coleta. O código
      // original fica em `raw` para diagnóstico.
      if (res.status === 404 && (!Array.isArray(loteCru) || loteCru.length === 0)) {
        return {
          status: 200,
          tomadas: [],
          raw: {
            ...obj,
            semDados: true,
            ambiente: this.ambiente,
            httpStatusOriginal: 404,
            codigo,
          },
        }
      }
      if (!res.ok)
        return {
          status: res.status,
          tomadas: [],
          raw: { ...obj, httpStatus: res.status, codigo, mensagem },
        }
      if (obj['StatusProcessamento'] === 'SEM_DADOS') {
        return { status: res.status, tomadas: [], raw: { ...obj, semDados: true } }
      }
      const lote = Array.isArray(obj['LoteDFe'])
        ? (obj['LoteDFe'] as Record<string, unknown>[])
        : Array.isArray(obj['loteDFe'])
          ? (obj['loteDFe'] as Record<string, unknown>[])
          : []
      const tomadas: TomadaConsultada[] = []
      const eventos: NfseEventoConsultado[] = []
      // Itens sem ArquivoXml decodificável são ignorados para persistência
      // (sem documento fiscal não há o que arquivar), mas são CONTADOS:
      // o serviço de coletas soma este contador em `ignoradosSemXml` e
      // avança o cursor por cima deles (o NSU consumido não pode ser
      // rebuscado para sempre só por vir sem XML).
      let ignoradosSemXml = 0
      // Mesma regra para XML que não é NFS-e (evento é roteado; DPS/resumo é
      // contado) e para NFS-e sem chave legível. O cursor avança por todos.
      let ignoradosNaoNfse = 0
      let ignoradosSemChave = 0
      let eventosChaveDivergente = 0
      for (const item of lote) {
        const xml = decodeXmlDoAdn(item['ArquivoXml'] ?? item['arquivoXml'] ?? item['xmlBase64'])
        if (!xml) {
          ignoradosSemXml += 1
          continue
        }
        const nsu = (item['NSU'] ?? item['nsu'] ?? item['Nsu'] ?? null) as number | string | null
        // Evento de NFS-e (cancelamento/substituição) não é nota: segue para
        // o serviço aplicar na nota-pai. DPS/resumo/XML desconhecido nunca
        // entra no acervo de notas.
        const documento = classificarDocumentoNfseXml(xml)
        if (documento.tipo === 'evento') {
          const detalhe: NfseEventoDetalhe = documento.evento ?? {
            idEvento: null,
            chaveNfse: null,
            tpEvento: null,
            sequencia: null,
            descricao: null,
            dataEvento: null,
            situacao: null,
          }
          // Cross-check com o metadado do item: se o ChaveAcesso do lote for
          // uma chave NFS-e (50) e divergir do XML, não aplica em nota errada.
          const itemChave =
            typeof item['ChaveAcesso'] === 'string' ? item['ChaveAcesso'].trim() : ''
          const chaveConfirmada =
            detalhe.chaveNfse &&
            /^[0-9A-Za-z]{50}$/.test(itemChave) &&
            itemChave !== detalhe.chaveNfse
              ? null
              : detalhe.chaveNfse
          if (detalhe.chaveNfse && chaveConfirmada === null) eventosChaveDivergente += 1
          eventos.push({
            ...detalhe,
            chaveNfse: chaveConfirmada,
            nsu,
            xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
          })
          continue
        }
        if (documento.tipo !== 'nfse') {
          ignoradosNaoNfse += 1
          continue
        }
        const meta = metadataDoXml(xml, item)
        if (!meta.chaveAcesso) {
          ignoradosSemChave += 1
          continue
        }
        tomadas.push({
          chaveAcesso: meta.chaveAcesso,
          nsu,
          numero: meta.numero ?? null,
          competencia: meta.competencia ?? filtro.competencia ?? null,
          emitenteNome: meta.emitenteNome ?? null,
          emitenteDocumento: meta.emitenteDocumento ?? null,
          valorCentavos: meta.valorCentavos ?? null,
          situacao: typeof item['situacao'] === 'string' ? item['situacao'] : 'coletada',
          xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
          pdfBase64: typeof item['pdfBase64'] === 'string' ? item['pdfBase64'] : null,
        })
      }
      const ultimoNSU = obj['UltimoNSU'] ?? obj['ultimoNSU'] ?? obj['MaiorNSU'] ?? null
      const maiorNSU = obj['MaiorNSU'] ?? obj['maiorNSU'] ?? null
      return {
        status: res.status,
        tomadas,
        eventos,
        raw: {
          ...obj,
          ultimoNSU,
          maiorNSU,
          ignoradosSemXml,
          ignoradosNaoNfse,
          ignoradosSemChave,
          eventos: eventos.length,
          eventosChaveDivergente,
          nsu,
          simulado: false,
          origem: 'adn',
        },
      }
    } finally {
      clearTimeout(t)
    }
  }

  async obterDocumento(
    chave: string,
    formato: 'xml' | 'pdf',
  ): Promise<{ status: number; bytesBase64?: string | null; raw?: unknown }> {
    if (!this.fetchImpl) {
      return { status: 404, bytesBase64: null, raw: { simulado: true, ambiente: this.ambiente } }
    }
    // DANFSe (PDF): endpoint oficial ADN GET /danfse/{chave} (ref. saviski/nfse-nacional-mcp).
    // XML: tenta SEFIN /nfse/{chave} e extrai nfseXmlGZipB64 se JSON.
    const adnBase = SEFIN_ENVIRONMENTS[this.ambiente].adn
    const url =
      formato === 'pdf'
        ? `${adnBase}/danfse/${encodeURIComponent(chave)}`
        : `${this.resolveBaseUrl(this.ambiente)}/SefinNacional/nfse/${encodeURIComponent(chave)}`
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 20000)
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: formato === 'xml' ? 'application/json, application/xml' : 'application/pdf',
        },
        signal: ctrl.signal,
      })
      if (!res.ok) return { status: res.status, bytesBase64: null, raw: { httpStatus: res.status } }
      const buf = Buffer.from(await res.arrayBuffer())
      if (formato === 'pdf') {
        const ct = (res.headers.get('content-type') || '').toLowerCase()
        if (ct.includes('application/pdf') || buf.slice(0, 4).toString('ascii') === '%PDF') {
          return { status: res.status, bytesBase64: buf.toString('base64'), raw: null }
        }
        return { status: 502, bytesBase64: null, raw: { motivo: 'DANFSe não retornou PDF' } }
      }
      // XML: pode ser JSON com nfseXmlGZipB64 ou XML direto
      const ct = (res.headers.get('content-type') || '').toLowerCase()
      if (ct.includes('json')) {
        try {
          const obj = JSON.parse(buf.toString('utf8')) as Record<string, unknown>
          const b64 = (obj.nfseXmlGZipB64 ?? obj.NfseXmlGZipB64 ?? obj.NFSeXmlGZipB64) as
            string | undefined
          if (typeof b64 === 'string' && b64) {
            const xml = gunzipSync(Buffer.from(b64, 'base64'))
            return { status: res.status, bytesBase64: xml.toString('base64'), raw: obj }
          }
        } catch {
          /* cai para raw */
        }
      }
      return { status: res.status, bytesBase64: buf.toString('base64'), raw: null }
    } finally {
      clearTimeout(t)
    }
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
 * Verifica, sem abrir o PFX, se o transporte real pode ser estabelecido.
 * Usado por diagnóstico/teste de conexão para não anunciar "conectividade"
 * quando na verdade o gateway está em modo simulado.
 */
export function hasRealTransportMaterial(source: RealTransportSource): boolean {
  if (source.realTransportEnabled !== true || !source.certificateId) return false
  if (!asVaultService(source.vault)) return false
  try {
    const row = getCertificateRow(source.db, source.certificateId)
    return Boolean(row.pfxEnc && row.pfxPasswordEnc)
  } catch {
    return false
  }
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
