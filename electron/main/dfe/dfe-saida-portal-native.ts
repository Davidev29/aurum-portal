import {
  competenciaParaIntervaloSiget,
  DteClient,
  DteSigetError,
  montarPedidoNfeEmitidas,
  SigetClient,
  type DteCertificateMaterial,
  type FetchLike,
  type SigetNfeFiltro,
  type SigetNfePedido,
  type SigetSession,
} from './dte-siget-client'

/**
 * Coleta das notas EMITIDAS (SAÍDA) pelo SIGET usando HTTP nativo, sem
 * navegador. Substitui o robô de DOM do DT-e no caminho do portal:
 *
 *  DT-e (nonce assinado com o PFX) -> token -> URL do SIGET
 *  SIGET (header tokenAcesso) -> quantidade, taxa, pedido, download do ZIP
 *
 * Regra de ouro: NUNCA gera/paga DAE automaticamente. Se `valorTaxa > 0`, o
 * passo para em `manual` e o operador decide (pagar ou importar os XMLs).
 */

export interface SaidaPortalNativeCertificate extends DteCertificateMaterial {
  /** CNPJ do titular do certificado (14 dígitos), usado para escolher a empresa. */
  cnpj: string
}

/** Subconjunto da API do SIGET usado pela coleta (injetável em teste). */
export interface SigetNfeApi {
  quantidadeArquivos: (filtro: SigetNfeFiltro) => Promise<number>
  valorTaxa: (quantidade: number) => Promise<number>
  inserirPedido: (pedido: SigetNfePedido) => Promise<unknown>
  pedidosFeitos: () => Promise<unknown>
  pedidoLotes: (id: number | string) => Promise<unknown>
  baixarXml: (id: number | string) => Promise<Buffer>
  baixarXmlPorLote: (id: number | string, lote: number | string) => Promise<Buffer>
}

export interface DteApi {
  autenticar: DteClient['autenticar']
  abrirSiget: DteClient['abrirSiget']
}

export interface SaidaPortalNativeDeps {
  resolveCertificate: (companyId: string) => Promise<SaidaPortalNativeCertificate | null>
  fetchImpl?: FetchLike
  sigetBaseUrl?: string
  /** Injetável em teste; default `new DteClient`. */
  createDte?: (fetchImpl?: FetchLike) => DteApi
  /** Injetável em teste; default `new SigetClient`. */
  createSiget?: (session: SigetSession, fetchImpl?: FetchLike) => SigetNfeApi
}

export interface ExecuteSaidaPortalNativeInput {
  companyId: string
  competencia: string
  etapa: 'solicitar' | 'baixar'
  deps: SaidaPortalNativeDeps
}

export interface SaidaPortalNativeDownload {
  name: string
  data: Buffer
}

export interface ExecuteSaidaPortalNativeResult {
  ok: boolean
  stage: 'solicitado' | 'baixando' | 'manual' | 'erro'
  detail: string
  message: string
  downloaded: SaidaPortalNativeDownload[]
  /** Valor da taxa consultado (R$); null quando não consultado. */
  fee: number | null
}

function baseResult(
  overrides: Partial<ExecuteSaidaPortalNativeResult> = {},
): ExecuteSaidaPortalNativeResult {
  return {
    ok: false,
    stage: 'erro',
    detail: 'desconhecido',
    message: '',
    downloaded: [],
    fee: null,
    ...overrides,
  }
}

function empresaParaCnpj(
  empresas: Array<{ codigo: number | string; cnpj: string }>,
  cnpj: string,
): { codigo: number | string } | null {
  const alvo = cnpj.replace(/\D/g, '')
  if (empresas.length === 0) return null
  const exata = alvo ? empresas.find((empresa) => empresa.cnpj === alvo) : undefined
  if (exata) return { codigo: exata.codigo }
  // Certificado com uma única empresa: não há ambiguidade.
  if (empresas.length === 1) return { codigo: empresas[0]!.codigo }
  return null
}

function normalizarRecibos(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>
  const obj = (raw ?? {}) as Record<string, unknown>
  for (const key of ['nfeRecibos', 'recibos', 'resultado', 'pedidos']) {
    if (Array.isArray(obj[key])) return obj[key] as Array<Record<string, unknown>>
  }
  return []
}

function normalizarLotes(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>
  const obj = (raw ?? {}) as Record<string, unknown>
  for (const key of ['lotes', 'nfeLotes', 'resultado', 'data']) {
    if (Array.isArray(obj[key])) return obj[key] as Array<Record<string, unknown>>
  }
  return []
}

/** Situação do pedido: o portal usa os códigos 0/1/2. */
export function situacaoPedidoXml(
  icAtendido: unknown,
): 'disponivel' | 'aguardando-pagamento' | 'processando' | 'outra' {
  const value = String(icAtendido ?? '')
  if (value === '1') return 'disponivel'
  if (value === '2') return 'aguardando-pagamento'
  if (value === '0') return 'processando'
  return 'outra'
}

/** Competência `AAAA-MM` de uma data do SIGET (`dd/MM/yyyy`, `ddMMyyyy...` ou ISO). */
export function competenciaDeDataSiget(value: unknown): string | null {
  const text = String(value ?? '')
  const iso = text.match(/^(\d{4})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}`
  const digits = text.replace(/\D/g, '')
  if (digits.length < 8) return null
  const dia = Number(digits.slice(0, 2))
  const mes = Number(digits.slice(2, 4))
  const ano = Number(digits.slice(4, 8))
  if (dia < 1 || dia > 31 || mes < 1 || mes > 12 || ano < 2000) return null
  return `${String(ano).padStart(4, '0')}-${String(mes).padStart(2, '0')}`
}

export async function executeSaidaPortalStepNative(
  input: ExecuteSaidaPortalNativeInput,
): Promise<ExecuteSaidaPortalNativeResult> {
  const deps = input.deps
  let material: SaidaPortalNativeCertificate | null
  try {
    material = await deps.resolveCertificate(input.companyId)
  } catch (err) {
    return baseResult({
      detail: 'falha-certificado',
      message: `Não foi possível ler o certificado: ${err instanceof Error ? err.message : String(err)}`,
    })
  }
  if (!material?.pfx?.length || !material.passphrase) {
    return baseResult({
      detail: 'certificado-indisponivel',
      message: 'Nenhum e-CNPJ A1 com PFX disponível para esta empresa.',
    })
  }

  try {
    const dte = deps.createDte?.(deps.fetchImpl) ?? new DteClient({ fetchImpl: deps.fetchImpl })
    let session = await dte.autenticar(material)

    if (session.empresas.length > 0) {
      const empresa = empresaParaCnpj(session.empresas, material.cnpj)
      if (!empresa) {
        return baseResult({
          stage: 'manual',
          detail: 'empresa-nao-identificada',
          message:
            'O certificado tem mais de uma empresa no DT-e e nenhuma corresponde ao CNPJ desta coleta.',
        })
      }
      session = await dte.autenticar(material, { codigoEmpresa: empresa.codigo })
    }

    const sigetSession = await dte.abrirSiget(session.token)
    const siget =
      deps.createSiget?.(sigetSession, deps.fetchImpl) ??
      new SigetClient({
        token: sigetSession.token,
        baseUrl: deps.sigetBaseUrl,
        fetchImpl: deps.fetchImpl,
      })
    const intervalo = competenciaParaIntervaloSiget(input.competencia)

    if (input.etapa === 'solicitar') {
      const quantidade = await siget.quantidadeArquivos(intervalo)
      if (!quantidade || quantidade <= 0) {
        return baseResult({
          ok: true,
          stage: 'solicitado',
          detail: 'sem-documentos',
          message: `O SIGET não tem XMLs emitidos em ${input.competencia}.`,
        })
      }
      const valor = await siget.valorTaxa(quantidade)
      if (valor > 0) {
        return baseResult({
          stage: 'manual',
          detail: `taxa-${valor.toFixed(2)}`,
          fee: valor,
          message:
            `A solicitação de ${quantidade} XML(s) custa R$ ${valor.toFixed(2)} (DAE). ` +
            'Pagamento não é automático: pague o DAE no portal ou importe os XMLs.',
        })
      }
      await siget.inserirPedido(
        montarPedidoNfeEmitidas({
          competencia: input.competencia,
          quantidade,
          valor,
        }),
      )
      return baseResult({
        ok: true,
        stage: 'solicitado',
        detail: `pedido-${quantidade}`,
        fee: valor,
        message: `Pedido de ${quantidade} XML(s) enviado ao SIGET (sem taxa).`,
      })
    }

    // Baixar: procura um pedido DISPONÍVEL (icAtendido=1) de lotes da competência.
    const pedidos = await siget.pedidosFeitos()
    const recibos = normalizarRecibos(pedidos)
    let aguardandoPagamento = 0
    for (const recibo of recibos) {
      const id = recibo.idReciboObterNfe
      if (typeof id !== 'string' && typeof id !== 'number') continue
      const situacao = situacaoPedidoXml(recibo.icAtendido)
      if (situacao === 'aguardando-pagamento') {
        aguardandoPagamento++
        continue
      }
      if (situacao !== 'disponivel') continue
      const lotes = normalizarLotes(await siget.pedidoLotes(id))
      const lote = lotes.find((item) => competenciaDeDataSiget(item.dtInicio) === input.competencia)
      if (!lote) continue
      const numeroLote = lote.numeroLote
      const data =
        typeof numeroLote === 'string' || typeof numeroLote === 'number'
          ? await siget.baixarXmlPorLote(id, numeroLote)
          : await siget.baixarXml(id)
      return baseResult({
        ok: true,
        stage: 'baixando',
        detail: `baixado-${id}`,
        downloaded: [{ name: `nfe-${input.competencia}-${String(id)}.zip`, data }],
        message: `ZIP de ${input.competencia} baixado do SIGET.`,
      })
    }

    if (aguardandoPagamento > 0) {
      return baseResult({
        stage: 'manual',
        detail: 'aguardando-pagamento',
        message:
          'Há pedido aguardando pagamento de DAE. Pague no portal ou importe os XMLs; a coleta tenta de novo depois.',
      })
    }
    return baseResult({
      detail: 'sem-pedido-disponivel',
      message: `Nenhum pedido disponível para ${input.competencia}. Solicite antes de baixar.`,
    })
  } catch (err) {
    if (err instanceof DteSigetError) {
      return baseResult({
        stage: err.status === 429 ? 'erro' : 'erro',
        detail: `${err.stage}:${err.message}`,
        message: err.message,
      })
    }
    return baseResult({
      detail: 'falha-portal',
      message: err instanceof Error ? err.message : String(err),
    })
  }
}
