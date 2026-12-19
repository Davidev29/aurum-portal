import { BUILTIN_SERVICE_IDS } from '../../../shared/constants'
import { formatDocument } from '../../../shared/validation'
import { logger } from '../logger'
import type { SigaTipoOperacao, SigaXlsxArquivo, SigaXlsxFonte } from './dfe-siga-coleta'
import {
  conduzirSiga,
  interpretarEstadoSiga,
  planejarAcaoSiga,
  scriptAcaoSiga,
  SIGA_PERCEBER_SCRIPT,
} from './siga-driver'

/**
 * Fonte SIGA baseada na SESSÃO invisível do app (builtin-siga-sefaz-ce).
 *
 * A sessão Electron autentica por certificado (Keycloak + broker) e termina em
 * `/ui/selecao-contribuinte`. Dentro dela, o executor intra-página chama a API
 * da própria SPA (`/api/v1`) com os cookies da sessão:
 *
 *   1. navega até `/ui/contribuinte/<cnpj>/informacoes-fiscais/nfe`;
 *   2. `POST /api/v1/unidades/<cnpj>/documentos-fiscais/<nf-e|nfc-e>/download`
 *      (formato-arquivo=XLSX, dat-referencia=AAAA-MM, tipo-operacao=SAIDA);
 *   3. acompanha `GET /api/v1/solicitacoes?sort=criacao,desc` pela solicitação
 *      nova até o status "Concluído";
 *   4. baixa o blob em `GET /api/v1/solicitacoes/<id>/download` e devolve os
 *      bytes ao orquestrador (`executarColetaSiga`).
 *
 * Com janela de período, repete 2–4 mês a mês na MESMA sessão. A sessão é
 * sempre fechada ao final; nada é exibido ao usuário.
 */

/** Superfície mínima do SessionManager usada pela fonte (testável). */
export interface SigaSessaoManager {
  open(request: {
    serviceId: string
    clientId: string
    certificateId?: string | null
    authMethod: 'certificate'
    forceNew?: boolean
    background?: boolean
    injectScripts?: string[]
    captureAuthorization?: boolean
  }): Promise<{ sessionId: string; reused: boolean }>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  /** Bearer observado na partição da sessão (memória do main; opcional). */
  authorizationFor?(id: string): string | null
  /** Descarta o Bearer capturado antes de forçar renovação (opcional). */
  esquecerAuthorization?(id: string): void
  /** Expiração (ms) do Bearer capturado (opcional). */
  authorizationExpiraEm?(id: string): number | null
  /**
   * Reinício duro da autenticação da sessão (limpa cookies/storage da partição
   * e recarrega). Usado só quando o SSO persistido está morto e a reautenticação
   * por certificado é a única saída automática. Opcional em testes.
   */
  limparArmazenamento?(id: string): Promise<void>
  close?(id: string): void
  list(): Array<{ id: string; status: string }>
}

export interface SigaSessaoFonteDeps {
  sessions: SigaSessaoManager
  /** Certificado vinculado da empresa (null = empresa inelegível). */
  resolveCertificateId: (companyId: string) => string | null
  serviceId?: string
  /** Relógio injetável (mês corrente do `dat-referencia` quando sem período). */
  now?: () => Date
  /** Tempo máximo para a receita autenticar (default 120 s). */
  authTimeoutMs?: number
  authPollMs?: number
  /** Tempo máximo aguardando o XLSX ficar pronto (default 5 min por mês). */
  downloadTimeoutMs?: number
  downloadPollMs?: number
  /** Teto de meses por chamada (default 36). */
  maxMeses?: number
  /** Teto de páginas da listagem por documento (itens, size 100). */
  maxPaginasItens?: number
  sleep?: (ms: number) => Promise<void>
}

export class SigaSessaoError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'SigaSessaoError'
  }
}

/**
 * Variantes da listagem por documento, da mais eficiente à mais fiel à SPA.
 * A SPA usa página 1-based e 10 linhas; a API pode aceitar páginas maiores.
 * A camada tenta na ordem e segue com a primeira que responder.
 */
const VARIANTES_ITENS = [
  { tamanho: 100, paginaBase: 1 },
  { tamanho: 50, paginaBase: 1 },
  { tamanho: 10, paginaBase: 1 },
  { tamanho: 10, paginaBase: 0 },
] as const

/**
 * Injetado a cada `dom-ready` da sessão oculta: a SPA do SIGA usa Keycloak e
 * envia `Authorization: Bearer <token>` em toda chamada `/api/v1`. Sem repetir
 * esse header, o fetch intra-página leva 401. O hook apenas OBSERVA os headers
 * que a própria SPA já envia (fetch/XHR) e guarda o último token em `window`;
 * nunca cria, altera ou vaza credencial.
 */
export const SIGA_TOKEN_HOOK_SCRIPT = String.raw`(() => {
  if (window.__pvSigaTokenHook) return;
  window.__pvSigaTokenHook = true;
  // Só aceita o Bearer de chamadas da PRÓPRIA origem para /api/v1: nunca
  // reutiliza token de outra audiência/host que a página venha a contactar.
  const aceitar = (url) => {
    try {
      const u = new URL(String(url || ''), location.href);
      return u.origin === location.origin && u.pathname.startsWith('/api/v1');
    } catch { return false; }
  };
  const guardar = (valor, url) => {
    const v = typeof valor === 'string' ? valor.trim() : '';
    if (!aceitar(url)) return;
    if (/^Bearer\s+\S+/i.test(v)) window.__pvSigaToken = v;
  };
  try {
    const fetchOriginal = window.fetch;
    window.fetch = function (...args) {
      try {
        const entrada = args[0];
        const url = entrada && typeof entrada === 'object' && 'url' in entrada ? entrada.url : entrada;
        const init = args[1] || {};
        const headers = init.headers || (entrada && typeof entrada === 'object' ? entrada.headers : null);
        if (headers) {
          if (typeof headers.get === 'function') guardar(headers.get('Authorization'), url);
          else guardar(headers.Authorization || headers.authorization, url);
        }
      } catch {}
      return fetchOriginal.apply(this, args);
    };
  } catch {}
  try {
    const openOriginal = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (metodo, url) {
      try { this.__pvSigaUrl = url; } catch {}
      return openOriginal.apply(this, arguments);
    };
    const setOriginal = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (nome, valor) {
      try {
        if (String(nome).toLowerCase() === 'authorization') guardar(String(valor), this.__pvSigaUrl);
      } catch {}
      return setOriginal.apply(this, arguments);
    };
  } catch {}
})()`

/**
 * Header de autenticação dentro dos scripts. O token vem do main no momento
 * da chamada (imune a navegação que apaga `window`); o global da página fica
 * só como fallback do hook.
 */
function authHeaderJs(token: string | null): string {
  return `const token = ${token ? JSON.stringify(token) : 'null'} || window.__pvSigaToken || null;
const auth = token ? { Authorization: token } : {};
// O Angular HttpClient manda X-XSRF-TOKEN lendo o cookie XSRF-TOKEN; o fetch
// cru não faz isso sozinho.
const xsrf = (document.cookie.match(/(?:^|;\\s*)XSRF-TOKEN=([^;]+)/) || [])[1];
if (xsrf) auth['X-XSRF-TOKEN'] = decodeURIComponent(xsrf);`
}

/** Classifica o 401 sem expor o token: ausente × inválido/expirado × recusado. */
function classificarAuth(comAuth: boolean, wwwAuth?: string | null): string {
  if (!comAuth) return 'Bearer ausente'
  if (/invalid_token/i.test(wwwAuth ?? '')) return 'Bearer inválido/expirado'
  return 'Bearer recusado'
}

const sleepPadrao = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Quantas sessões novas a condução pode abrir na mesma empresa. */
const TENTATIVAS_SESSAO = 2

/**
 * Erro transitório (sessão/entrada/lista/download) merece uma segunda sessão.
 * Recusa determinística da API (parâmetro, permissão) não adianta repetir.
 */
function erroTransitorioSiga(err: unknown): boolean {
  if (!(err instanceof SigaSessaoError)) return false
  return /^siga-(sessao|contribuinte|lista|download-timeout)/.test(err.code)
}

function mesCorrente(data: Date): string {
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}`
}

/**
 * Remove segredos de um texto vindo do portal antes de log/auditoria/UI:
 * Bearer, cookies, parâmetros de token/código. Defesa em profundidade (o
 * token só vive em memória, mas o corpo de erro pode ecoá-lo).
 */
export function mascararSegredos(texto: string): string {
  return (
    texto
      // Só tokens de verdade (JWT/opaco longo); "Bearer ausente/recusado" é
      // classificação útil e não pode ser mascarada.
      .replace(
        /Bearer\s+(?:[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|[A-Za-z0-9._~+/=-]{20,})/gi,
        'Bearer [REDACTED]',
      )
      .replace(
        /((?:access_token|refresh_token|id_token|session_code|JSESSIONID|token|code)=)[^&;\s"']+/gi,
        '$1[REDACTED]',
      )
      .replace(/((?:Cookie|Set-Cookie)["']?\s*[:=]\s*)[^,}\n]+/gi, '$1[REDACTED]')
  )
}

function scriptSolicitar(input: {
  cnpj: string
  modeloSlug: 'nf-e' | 'nfc-e'
  periodo: string
  formato: 'XLSX' | 'XML'
  tipoOperacao: SigaTipoOperacao
  token: string | null
}): string {
  return `(async () => {
  ${authHeaderJs(input.token)}
  const params = new URLSearchParams()
  params.set('formato-arquivo', ${JSON.stringify(input.formato)})
  params.set('tipo-operacao', ${JSON.stringify(input.tipoOperacao)})
  params.set('dat-referencia', ${JSON.stringify(input.periodo)})
  const url = '/api/v1/unidades/' + ${JSON.stringify(input.cnpj)} +
    '/documentos-fiscais/' + ${JSON.stringify(input.modeloSlug)} + '/download?' + params.toString()
  const descricao = 'AurumBit - coleta automatica de ' +
    (${JSON.stringify(input.tipoOperacao)} === 'ENTRADA' ? 'entrada' : 'saida') + ' ' +
    (${JSON.stringify(input.modeloSlug)} === 'nfc-e' ? 'NFC-e' : 'NF-e') + ' ' + ${JSON.stringify(input.periodo)}
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...auth },
    body: JSON.stringify({ descricao }),
  })
  const contentType = (res.headers.get('content-type') || '').toLowerCase()
  // Alguns caminhos devolvem o próprio arquivo no POST (sem fila assíncrona).
  if (res.ok && contentType && !contentType.includes('json')) {
    const buf = await res.arrayBuffer()
    const bytes = new Uint8Array(buf)
    let bin = ''
    for (let i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
    }
    return {
      stage: 'solicitar',
      status: res.status,
      ok: true,
      comAuth: Boolean(token),
      wwwAuth: null,
      arquivoBase64: btoa(bin),
      contentType,
    }
  }
  const texto = await res.text()
  return {
    stage: 'solicitar',
    status: res.status,
    ok: res.ok,
    comAuth: Boolean(token),
    wwwAuth: res.headers.get('www-authenticate'),
    body: texto.slice(0, 300),
  }
})()`
}

function scriptItens(input: {
  cnpj: string
  modeloSlug: 'nf-e' | 'nfc-e'
  periodo: string
  pagina: number
  tamanho: number
  tipoOperacao: SigaTipoOperacao
  token: string | null
}): string {
  return `(async () => {
  ${authHeaderJs(input.token)}
  const params = new URLSearchParams()
  params.set('size', ${JSON.stringify(String(input.tamanho))})
  params.set('page', ${JSON.stringify(String(input.pagina))})
  params.set('sort', 'datEmissao,desc')
  params.set('dat-referencia', ${JSON.stringify(input.periodo)})
  params.set('tipo-operacao', ${JSON.stringify(input.tipoOperacao)})
  const url = '/api/v1/unidades/' + ${JSON.stringify(input.cnpj)} +
    '/documentos-fiscais/' + ${JSON.stringify(input.modeloSlug)} + '?' + params.toString()
  const res = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json', ...auth } })
  let corpo = null
  try { corpo = await res.json() } catch {}
  let total = null
  try { total = corpo && (corpo.totalElements ?? corpo.total ?? corpo.count ?? null) } catch {}
  return { stage: 'itens', status: res.status, ok: res.ok, total, corpo }
})()`
}

function scriptListar(token: string | null): string {
  return `(async () => {
  ${authHeaderJs(token)}
  const res = await fetch('/api/v1/solicitacoes?sort=criacao,desc&size=200', {
    credentials: 'include',
    headers: { Accept: 'application/json', ...auth },
  })
  if (!res.ok)
    return {
      stage: 'listar',
      status: res.status,
      ok: false,
      comAuth: Boolean(token),
      wwwAuth: res.headers.get('www-authenticate'),
      itens: [],
    }
  const corpo = await res.json()
  // Shape não versionado: aceita array puro ou a maior lista de objetos com id
  // dentro de data/content/itens/items/results.
  const acharLista = (v) => {
    if (Array.isArray(v)) {
      return v.some((i) => i && typeof i === 'object' && 'id' in i) ? v : null
    }
    if (!v || typeof v !== 'object') return null
    for (const nome of ['data', 'content', 'itens', 'items', 'results']) {
      const achado = acharLista(v[nome])
      if (achado) return achado
    }
    for (const valor of Object.values(v)) {
      const achado = acharLista(valor)
      if (achado) return achado
    }
    return null
  }
  const itens = acharLista(corpo) || []
  return {
    stage: 'listar',
    status: res.status,
    ok: true,
    itens: itens.slice(0, 100).map((i) => ({
      id: i.id,
      nomeArquivo: i.nomeArquivo ?? '',
      status: typeof i.status === 'string' ? i.status : (i.status?.value ?? ''),
      cnpj: String(i.cnpj ?? '').replace(/\\D/g, ''),
      descricao: String(i.descricao ?? '').slice(0, 200),
      criacao: i.criacao ?? null,
      expiracao: i.expiracao ?? null,
      filtro: i.filtro && typeof i.filtro === 'object' ? {
        'dat-referencia': i.filtro['dat-referencia'] ?? i.filtro.datReferencia ?? null,
        'tipo-operacao': i.filtro['tipo-operacao'] ?? i.filtro.tipoOperacao ?? null,
      } : {},
    })),
  }
})()`
}

function scriptBaixar(id: string, token: string | null): string {
  return `(async () => {
  ${authHeaderJs(token)}
  const res = await fetch('/api/v1/solicitacoes/' + encodeURIComponent(${JSON.stringify(id)}) + '/download', {
    credentials: 'include',
    headers: { Accept: 'application/octet-stream', ...auth },
  })
  if (!res.ok) return { stage: 'baixar', status: res.status, base64: null }
  const buf = await res.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))
  }
  return { stage: 'baixar', status: res.status, base64: btoa(bin) }
})()`
}

interface SolicitacaoItem {
  id: string | number
  nomeArquivo: string
  status: string
  cnpj?: string
  descricao?: string
  criacao?: unknown
  expiracao?: unknown
  filtro?: { 'dat-referencia'?: unknown; 'tipo-operacao'?: unknown }
}

type SituacaoSolicitacao = 'pronta' | 'andamento' | 'erro'

/** Rótulos da fila variam: só "em andamento" espera; "erro" nunca baixa. */
function situacaoSolicitacao(status: string): SituacaoSolicitacao {
  if (/erro|falha|cancel|recusad|expirad/i.test(status)) return 'erro'
  if (/process|pendente|solicitad|aguard|fila|gerando/i.test(status)) return 'andamento'
  return 'pronta'
}

/**
 * Casa uma solicitação da fila com a empresa/período/modelo pedidos. Só aceita
 * quando o CNPJ e o período vêm no item e o modelo aparece na descrição: na
 * dúvida (campo ausente) NÃO casa, para nunca baixar o arquivo de outro mês.
 */
export interface AvaliacaoSolicitacao {
  cnpjItem: string
  cnpjAlvo: string
  cnpjOk: boolean
  refDig: string
  alvoDig: string
  periodoOk: boolean
  modeloItem: 'nf-e' | 'nfc-e' | null
  modeloOk: boolean
  tipoItem: string
  tipoOk: boolean
  casa: boolean
}

/** Avaliação detalhada do casamento (diagnóstico da fila sem expor o CNPJ). */
export function avaliarSolicitacao(
  item: SolicitacaoItem,
  alvo: {
    cnpj: string
    periodo: string
    modeloSlug: 'nf-e' | 'nfc-e'
    tipoOperacao?: SigaTipoOperacao
  },
): AvaliacaoSolicitacao {
  const cnpjItem = item.cnpj ?? ''
  // Mesmo CNPJ ou mesma raiz-8 (matriz/filial): o parser ainda valida o
  // emitente de cada chave contra os CNPJs permitidos da empresa.
  const cnpjOk =
    cnpjItem !== '' &&
    (cnpjItem === alvo.cnpj ||
      (cnpjItem.length >= 8 && cnpjItem.slice(0, 8) === alvo.cnpj.slice(0, 8)))
  const ref = item.filtro?.['dat-referencia']
  const refTexto = typeof ref === 'string' || typeof ref === 'number' ? String(ref) : ''
  const refDig = refTexto.replace(/\D/g, '')
  const alvoDig = alvo.periodo.replace(/\D/g, '')
  // Aceita mês exato ou só o ano (a API pode devolver a referência reduzida).
  const periodoOk = refDig.length >= 4 && (refDig.startsWith(alvoDig) || alvoDig.startsWith(refDig))
  const descricao = `${item.descricao ?? ''} ${item.nomeArquivo ?? ''}`
  const modeloItem = /NFC-e/i.test(descricao) ? 'nfc-e' : /NF-e/i.test(descricao) ? 'nf-e' : null
  // Modelo desconhecido: aceita (o parser valida o modelo das chaves depois);
  // só recusa quando a fila afirma ser o OUTRO modelo.
  const modeloOk = modeloItem === null || modeloItem === alvo.modeloSlug
  // Direção: um item de ENTRADA nunca pode ser baixado por uma coleta de SAÍDA
  // (e vice-versa). Item legado sem o campo só serve para SAÍDA.
  const alvoTipo = alvo.tipoOperacao ?? 'SAIDA'
  const tipoBruto = item.filtro?.['tipo-operacao']
  const tipoItem = typeof tipoBruto === 'string' ? tipoBruto.trim().toUpperCase() : ''
  const tipoOk = tipoItem ? tipoItem === alvoTipo : alvoTipo === 'SAIDA'
  return {
    cnpjItem,
    cnpjAlvo: alvo.cnpj,
    cnpjOk,
    refDig,
    alvoDig,
    periodoOk,
    modeloItem,
    modeloOk,
    tipoItem,
    tipoOk,
    casa: cnpjOk && periodoOk && modeloOk && tipoOk,
  }
}

export function casarSolicitacao(
  item: SolicitacaoItem,
  alvo: {
    cnpj: string
    periodo: string
    modeloSlug: 'nf-e' | 'nfc-e'
    tipoOperacao?: SigaTipoOperacao
  },
): boolean {
  return avaliarSolicitacao(item, alvo).casa
}

/** Solicitação vencida (expiração de 2 dias no SIGA) não pode ser reaproveitada. */
function solicitacaoExpirada(item: SolicitacaoItem, agoraMs = Date.now()): boolean {
  if (typeof item.expiracao !== 'string') return false
  const exp = Date.parse(item.expiracao)
  return Number.isFinite(exp) && exp <= agoraMs
}

function lerItens(valor: unknown): SolicitacaoItem[] {
  if (!valor || typeof valor !== 'object') return []
  const itens = (valor as { itens?: unknown }).itens
  if (!Array.isArray(itens)) return []
  return itens.filter(
    (i): i is SolicitacaoItem => Boolean(i) && typeof i === 'object' && 'id' in i && 'status' in i,
  )
}

/**
 * Lista de objetos de uma resposta JSON não versionada. Prioriza chaves
 * conhecidas (`data`, `content`, `itens`, ...) e só então a maior lista
 * encontrada: um array auxiliar maior não pode esconder os documentos.
 */
export function maiorListaDeObjetos(valor: unknown): Array<Record<string, unknown>> {
  const objetos = (v: unknown): Array<Record<string, unknown>> | null => {
    if (!Array.isArray(v)) return null
    return v.filter(
      (i): i is Record<string, unknown> => Boolean(i) && typeof i === 'object' && !Array.isArray(i),
    )
  }
  const CONHECIDAS = ['data', 'content', 'itens', 'items', 'results', 'documentos']
  const porChave = (v: unknown): Array<Record<string, unknown>> | null => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const o = v as Record<string, unknown>
    for (const chave of CONHECIDAS) {
      const lista = objetos(o[chave])
      if (lista) return lista
    }
    for (const item of Object.values(o)) {
      const achado = porChave(item)
      if (achado) return achado
    }
    return null
  }
  const preferida = porChave(valor)
  if (preferida) return preferida
  let melhor: Array<Record<string, unknown>> = []
  const visitar = (v: unknown): void => {
    if (Array.isArray(v)) {
      const lista = objetos(v) ?? []
      if (lista.length > melhor.length) melhor = lista
      for (const item of v) visitar(item)
      return
    }
    if (v && typeof v === 'object') {
      for (const item of Object.values(v as Record<string, unknown>)) visitar(item)
    }
  }
  visitar(valor)
  return melhor
}

/** Meses (AAAA-MM) entre os limites, inclusive; [] quando não há período. */
export function mesesDoPeriodo(periodoIni?: string, periodoFim?: string, maxMeses = 36): string[] {
  if (!periodoIni) return []
  const fim = periodoFim && periodoFim >= periodoIni ? periodoFim : periodoIni
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodoIni) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(fim)) {
    return []
  }
  const meses: string[] = []
  let [ano, mes] = periodoIni.split('-').map(Number) as [number, number]
  const [anoFim, mesFim] = fim.split('-').map(Number) as [number, number]
  while (meses.length < maxMeses) {
    meses.push(`${ano}-${String(mes).padStart(2, '0')}`)
    if (ano === anoFim && mes === mesFim) break
    mes += 1
    if (mes > 12) {
      mes = 1
      ano += 1
    }
  }
  return meses
}

export function createSigaSessaoFonte(deps: SigaSessaoFonteDeps): SigaXlsxFonte {
  const serviceId = deps.serviceId ?? BUILTIN_SERVICE_IDS.sigaSefazCe
  const authTimeoutMs = deps.authTimeoutMs ?? 120_000
  const authPollMs = deps.authPollMs ?? 2_000
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? 2 * 60_000
  const downloadPollMs = deps.downloadPollMs ?? 5_000
  const maxMeses = deps.maxMeses ?? 36
  const maxPaginasItens = deps.maxPaginasItens ?? 50
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? sleepPadrao

  /**
   * Bearer inválido/expirado: descarta o token velho, recarrega a página para
   * o Keycloak renovar a sessão. Se o reload cair no SSO, reconduz pelo
   * certificado digital (o driver clica no provedor quando ele existe) e volta
   * à página de Downloads. Uma vez por coleta (o chamador controla).
   */
  async function renovarPagina(sessionId: string, cnpjDigitos: string): Promise<void> {
    deps.sessions.esquecerAuthorization?.(sessionId)
    try {
      await deps.sessions.executeInSession(sessionId, 'location.reload(); "recarregando"', 3_000)
    } catch {
      /* o reload destrói o contexto de execução */
    }
    await sleep(Math.min(Math.max(authPollMs * 2, 1_000), 5_000))
    try {
      const onde = String(
        await deps.sessions.executeInSession(
          sessionId,
          'location.hostname + " " + location.pathname',
          3_000,
        ),
      )
      if (onde && onde.includes('sso.sefaz.ce.gov.br')) {
        // SSO expirado: refaz o login por certificado na mesma sessão oculta.
        logger.info('dfe.siga.renovacao_sso', { onde: onde.slice(0, 120) })
        await garantirContribuinte(
          sessionId,
          cnpjDigitos ? formatDocument(cnpjDigitos) : '',
          cnpjDigitos,
        )
      }
    } catch (err) {
      if (err instanceof SigaSessaoError) throw err
      /* página navegando: sem veredito */
    }
  }

  /** Renova proativamente quando o Bearer está a menos de 5 min de expirar. */
  async function renovarSeNecessario(sessionId: string, cnpjDigitos: string): Promise<void> {
    const exp = deps.sessions.authorizationExpiraEm?.(sessionId) ?? null
    if (exp !== null && exp <= Date.now() + 5 * 60_000) {
      await renovarPagina(sessionId, cnpjDigitos)
    }
  }

  /**
   * Garante um Bearer utilizável antes do mês: renova se perto de expirar e,
   * se não houver token, recarrega, refaz a condução uma vez e espera a captura.
   */
  async function garantirToken(sessionId: string, cnpjDigitos: string): Promise<void> {
    if (deps.sessions.authorizationFor?.(sessionId)) {
      await renovarSeNecessario(sessionId, cnpjDigitos)
      return
    }
    try {
      await deps.sessions.executeInSession(sessionId, 'location.reload(); "recarregando"', 3_000)
    } catch {
      /* reload destrói o contexto */
    }
    await sleep(Math.min(authPollMs, 3_000))
    try {
      await garantirContribuinte(sessionId, formatDocument(cnpjDigitos), cnpjDigitos)
    } catch {
      /* a falha real aparece na chamada seguinte */
    }
    const limite = Date.now() + 8_000
    while (!deps.sessions.authorizationFor?.(sessionId) && Date.now() < limite) {
      await sleep(250)
    }
    // Último recurso automático: se nem o reload nem a recondução emitiram
    // Bearer, a sessão SSO persistida está morta. Limpa a partição isolada
    // (cliente+certificado) e refaz o login por certificado do zero.
    if (!deps.sessions.authorizationFor?.(sessionId) && deps.sessions.limparArmazenamento) {
      try {
        await deps.sessions.limparArmazenamento(sessionId)
      } catch {
        /* sem permissão de limpar: segue com o erro original */
      }
      await sleep(Math.min(Math.max(authPollMs, 1_000), 5_000))
      try {
        await garantirContribuinte(sessionId, formatDocument(cnpjDigitos), cnpjDigitos)
      } catch {
        /* a falha real aparece na chamada seguinte */
      }
      const limite2 = Date.now() + 12_000
      while (!deps.sessions.authorizationFor?.(sessionId) && Date.now() < limite2) {
        await sleep(250)
      }
    }
  }

  async function esperarAutenticada(sessionId: string): Promise<void> {
    const limite = Date.now() + authTimeoutMs
    for (;;) {
      // Aviso modal do SIGA bloqueia a navegação: usa a MESMA política
      // conservadora do driver (só diálogo, só rótulo seguro, nunca termo).
      try {
        const bruto = await deps.sessions.executeInSession(sessionId, SIGA_PERCEBER_SCRIPT, 3_000)
        const acao = planejarAcaoSiga(interpretarEstadoSiga(bruto), {
          cnpjFormatado: '',
          cnpjDigitos: '',
          alvo: 'selecao',
          tentativas: 0,
        })
        if (acao.tipo === 'dispensar-aviso') {
          const script = scriptAcaoSiga(acao, '')
          if (script) await deps.sessions.executeInSession(sessionId, script, 3_000)
        }
      } catch {
        // Página navegando: o próximo ciclo tenta de novo.
      }
      const sessao = deps.sessions.list().find((s) => s.id === sessionId)
      if (sessao?.status === 'authenticated') return
      if (sessao?.status === 'manual' || sessao?.status === 'error') {
        throw new SigaSessaoError(
          'siga-sessao-nao-autenticada',
          `Sessão SIGA terminou em "${sessao.status}" (certificado, captcha ou desafio do portal).`,
        )
      }
      if (Date.now() >= limite) {
        throw new SigaSessaoError(
          'siga-sessao-timeout',
          'Tempo esgotado aguardando a autenticação da sessão SIGA.',
        )
      }
      await sleep(authPollMs)
    }
  }

  /**
   * Conduz a sessão até a página de Downloads do contribuinte pela camada
   * adaptativa (perceber → decidir → agir → verificar), em vez de seletores
   * fixos. Devolve as competências vistas na página para o planejamento.
   */
  async function garantirContribuinte(
    sessionId: string,
    cnpjFormatado: string,
    cnpjDigitos: string,
  ): Promise<string[]> {
    const resultado = await conduzirSiga(
      {
        execute: (script, timeoutMs) =>
          deps.sessions.executeInSession(sessionId, script, timeoutMs),
        sleep,
        timeoutMs: 90_000,
        pollMs: Math.max(authPollMs, 500),
      },
      { cnpjFormatado, cnpjDigitos, alvo: 'downloads' },
    )
    if (!resultado.ok) {
      throw new SigaSessaoError(
        'siga-contribuinte-nao-abriu',
        `A sessão SIGA não chegou à página de Downloads (${resultado.motivo ?? 'sem progresso'}): ${resultado.trace
          .slice(-8)
          .join(' > ')}`,
      )
    }
    return resultado.competencias
  }

  /** Listagem por documento (chaves) quando a exportação XLSX não responder. */
  async function obterItens(input: {
    sessionId: string
    cnpj: string
    modeloSlug: 'nf-e' | 'nfc-e'
    periodo: string
    tipoOperacao: SigaTipoOperacao
  }): Promise<{
    itens: Array<Record<string, unknown>>
    completa: boolean
    falha: string | null
    /** Total informado pelo portal (totalElements), quando presente. */
    total: number | null
  }> {
    const acumulado: Array<Record<string, unknown>> = []
    let total: number | null = null
    const consultar = async (
      pagina: number,
      tamanho: number,
    ): Promise<{
      ok?: boolean
      status?: number
      total?: unknown
      corpo?: unknown
      erro?: string
    }> => {
      try {
        return (await deps.sessions.executeInSession(
          input.sessionId,
          scriptItens({
            ...input,
            pagina,
            tamanho,
            token: deps.sessions.authorizationFor?.(input.sessionId) ?? null,
          }),
        )) as { ok?: boolean; status?: number; total?: unknown; corpo?: unknown }
      } catch (err) {
        // Navegação/contexto destruído não pode virar "HTTP ?" mudo.
        return { ok: false, erro: err instanceof Error ? err.message : String(err) }
      }
    }

    // Descobre a variante aceita (tamanho de página e base da paginação).
    let variante: { tamanho: number; paginaBase: number } | null = null
    let ultimaFalha = 'sem resposta'
    let renovada = false
    for (const v of VARIANTES_ITENS) {
      let res = await consultar(v.paginaBase, v.tamanho)
      if (res?.status === 401 && !renovada) {
        // Bearer expirou no meio do range: renova UMA vez e repete.
        renovada = true
        await renovarPagina(input.sessionId, input.cnpj)
        res = await consultar(v.paginaBase, v.tamanho)
      } else if (!res?.ok && res?.status === undefined) {
        // Contexto pode ter sido destruído pela navegação: uma retentativa
        // (o token é relido do main dentro de `consultar`).
        await sleep(1_000)
        res = await consultar(v.paginaBase, v.tamanho)
      }
      if (!res?.ok) {
        ultimaFalha = res?.status ? `HTTP ${res.status}` : (res?.erro ?? 'sem resposta')
        // Auth/rate limit/indisponibilidade: outras variantes só pioram.
        if (res?.status === 401 || res?.status === 429 || res?.status === 503) break
        continue
      }
      variante = { tamanho: v.tamanho, paginaBase: v.paginaBase }
      if (typeof res.total === 'number') total = res.total
      const itens = maiorListaDeObjetos(res.corpo)
      acumulado.push(...itens)
      if (itens.length < v.tamanho) return { itens: acumulado, completa: true, falha: null, total }
      break
    }
    if (!variante) return { itens: [], completa: false, falha: ultimaFalha, total }

    for (let n = 1; n < maxPaginasItens; n += 1) {
      let res = await consultar(variante.paginaBase + n, variante.tamanho)
      if (res?.status === 401 && !renovada) {
        renovada = true
        await renovarPagina(input.sessionId, input.cnpj)
        res = await consultar(variante.paginaBase + n, variante.tamanho)
      }
      if (!res?.ok) {
        // Página N falhou: preserva o parcial e informa o motivo.
        return {
          itens: acumulado,
          completa: false,
          falha: res?.status ? `HTTP ${res.status}` : (res?.erro ?? 'sem resposta'),
          total,
        }
      }
      if (typeof res.total === 'number') total = res.total
      const itens = maiorListaDeObjetos(res.corpo)
      acumulado.push(...itens)
      if (itens.length < variante.tamanho) break
    }
    return { itens: acumulado, completa: true, falha: null, total }
  }

  async function obterMes(input: {
    sessionId: string
    /** CNPJ da unidade em 14 dígitos: o path da API quebra com pontuação. */
    cnpj: string
    modeloSlug: 'nf-e' | 'nfc-e'
    periodo?: string
    /** Formato pedido ao endpoint de downloads; XLSX é a visão analítica. */
    formato?: 'XLSX' | 'XML'
    /** Direção da consulta: SAIDA (emitidas) ou ENTRADA (destinadas). */
    tipoOperacao?: SigaTipoOperacao
  }): Promise<SigaXlsxArquivo> {
    const { sessionId, cnpj, modeloSlug, periodo } = input
    const formato = input.formato ?? 'XLSX'
    const tipoOperacao = input.tipoOperacao ?? 'SAIDA'
    const datReferencia = periodo ?? mesCorrente(now())
    // Token lido da memória do main no momento de cada chamada: navegação não
    // apaga (o global da página é só fallback do hook).
    const tokenAtual = (): string | null => deps.sessions.authorizationFor?.(sessionId) ?? null
    // Bearer utilizável antes do mês (range longo pode durar mais que o token).
    await garantirToken(sessionId, cnpj)

    // 1) Listagem por documento (JSON): caminho direto e rápido para as chaves.
    //    Só faz sentido no modo XLSX: o pedido de XML é uma exportação
    //    assíncrona de arquivos fiscais.
    let itens: Awaited<ReturnType<typeof obterItens>> | null = null
    if (formato === 'XLSX') {
      itens = await obterItens({
        sessionId,
        cnpj,
        modeloSlug,
        periodo: datReferencia,
        tipoOperacao,
      })
      if (itens.falha === null) {
        // O portal pode dizer que há documentos (totalElements) e a extração não
        // achar chave nenhuma: isso precisa aparecer na auditoria, nunca virar
        // "zero notas" silencioso.
        const aviso =
          itens.itens.length === 0 && (itens.total ?? 0) > 0
            ? `itens-total-${itens.total}-sem-chaves`
            : undefined
        return {
          bytes: Buffer.alloc(0),
          nomeArquivo: `siga-${modeloSlug}-itens-${datReferencia}.json`,
          itens: itens.itens,
          aviso,
        }
      }
    }

    // 2) Exportação XLSX assíncrona (fallback quando a listagem falha).
    try {
      // Snapshot da fila antes de solicitar (para achar a solicitação nova).
      // Falha de lista NUNCA vira snapshot vazio: isso faria uma solicitação
      // antiga (outro mês/visão) ser confundida com a nova.
      type ListaResult = {
        ok?: boolean
        status?: number
        comAuth?: boolean
        wwwAuth?: string | null
        itens?: unknown
      }
      let listaAntes: ListaResult | null = null
      for (let tentativa = 0; tentativa < 2; tentativa += 1) {
        listaAntes = (await deps.sessions.executeInSession(
          sessionId,
          scriptListar(tokenAtual()),
        )) as ListaResult
        if (listaAntes?.ok !== false) break
        // 401 = token ainda não observado/vencido: re-semeia e tenta de novo.
        if (listaAntes.status === 401 && tentativa === 0) {
          await renovarPagina(sessionId, cnpj)
          continue
        }
        throw new SigaSessaoError(
          'siga-lista-falhou',
          `A fila de downloads do SIGA não respondeu (HTTP ${listaAntes.status ?? '?'}, ${classificarAuth(
            Boolean(listaAntes.comAuth),
            listaAntes.wwwAuth,
          )}).`,
        )
      }
      const alvoCnj = { cnpj, periodo: datReferencia, modeloSlug, tipoOperacao }
      let alvo: SolicitacaoItem | null =
        lerItens(listaAntes).find(
          (i) =>
            casarSolicitacao(i, alvoCnj) &&
            !solicitacaoExpirada(i) &&
            situacaoSolicitacao(i.status) !== 'erro',
        ) ?? null

      if (!alvo) {
        type SolicitarResult = {
          ok?: boolean
          status?: number
          comAuth?: boolean
          wwwAuth?: string | null
          body?: string
          arquivoBase64?: string | null
          contentType?: string
        }
        const solicitar = (formatoPedido: 'XLSX' | 'XML') =>
          deps.sessions.executeInSession(
            sessionId,
            scriptSolicitar({
              cnpj,
              modeloSlug,
              periodo: datReferencia,
              formato: formatoPedido,
              tipoOperacao,
              token: tokenAtual(),
            }),
          ) as Promise<SolicitarResult>
        let solicitacao = await solicitar(formato)
        // Bearer expirou no meio do range: renova UMA vez e repete o POST.
        if (solicitacao?.status === 401) {
          await renovarPagina(sessionId, cnpj)
          solicitacao = await solicitar(formato)
        }
        // XML pode não ser aceito para a visão/modelo: cai para XLSX na mesma
        // execução (o consumidor detecta o tipo real pelos bytes).
        if (
          formato === 'XML' &&
          !solicitacao?.ok &&
          solicitacao?.status !== 401 &&
          solicitacao?.status !== 409
        ) {
          solicitacao = await solicitar('XLSX')
        }
        // Exportação síncrona: o POST já devolveu o arquivo.
        if (solicitacao?.arquivoBase64) {
          return {
            bytes: Buffer.from(solicitacao.arquivoBase64, 'base64'),
            nomeArquivo: `siga-${modeloSlug}-${datReferencia}.arquivo`,
          }
        }
        if (!solicitacao?.ok && solicitacao?.status !== 409) {
          throw new SigaSessaoError(
            'siga-exportacao-falhou',
            `O SIGA recusou a exportação (HTTP ${solicitacao?.status ?? '?'}, ${classificarAuth(
              Boolean(solicitacao?.comAuth),
              solicitacao?.wwwAuth,
            )}): ${mascararSegredos(String(solicitacao?.body ?? '')).slice(0, 300)}`,
          )
        }
        // 409 = pedido idêntico já existe (execução anterior): procura na
        // fila por até 60 s (a lista pode demorar a refletir o pedido).
        const limiteBusca = Date.now() + Math.min(downloadTimeoutMs, 60_000)
        let ultimaFila: SolicitacaoItem[] = []
        for (;;) {
          const depois = (await deps.sessions.executeInSession(
            sessionId,
            scriptListar(tokenAtual()),
          )) as ListaResult
          ultimaFila = lerItens(depois)
          alvo =
            ultimaFila.find((i) => casarSolicitacao(i, alvoCnj) && !solicitacaoExpirada(i)) ?? null
          if (alvo || Date.now() >= limiteBusca) break
          await sleep(downloadPollMs)
        }
        if (!alvo) {
          // Diagnóstico sem segredo: por que a fila não casou (CNPJ mascarado).
          const amostra = ultimaFila.slice(0, 5).map((i) => {
            const av = avaliarSolicitacao(i, alvoCnj)
            return {
              id: i.id,
              cnpj: `${String(i.cnpj ?? '').slice(0, 8)}/${String(i.cnpj ?? '').length}`,
              status: i.status,
              ref: String(i.filtro?.['dat-referencia'] ?? ''),
              exp: i.expiracao ? String(i.expiracao).slice(0, 19) : null,
              desc: String(i.descricao ?? '').slice(0, 70),
              casa: av.casa,
              cnpjOk: av.cnpjOk,
              periodoOk: av.periodoOk,
              modeloItem: av.modeloItem,
              refDig: av.refDig,
              alvoDig: av.alvoDig,
              expirada: solicitacaoExpirada(i),
            }
          })
          throw new SigaSessaoError(
            'siga-solicitacao-duplicada',
            `O SIGA informou que a solicitação já existe, mas ela não apareceu na fila (alvo ${cnpj.slice(0, 8)} ${datReferencia} ${modeloSlug}; fila ${ultimaFila.length}: ${JSON.stringify(amostra)}).`,
          )
        }
      }

      let alvoAtual: SolicitacaoItem = alvo
      const limite = Date.now() + downloadTimeoutMs
      let renovada = false
      for (;;) {
        const situacao = situacaoSolicitacao(alvoAtual.status)
        if (situacao === 'pronta') {
          const baixado = (await deps.sessions.executeInSession(
            sessionId,
            scriptBaixar(String(alvoAtual.id), tokenAtual()),
          )) as { base64?: string | null; status?: number }
          if (baixado?.base64) {
            const sufixo = periodo ? `-${periodo}` : ''
            const original = alvoAtual.nomeArquivo || `siga-${modeloSlug}-download.arquivo`
            const ponto = original.lastIndexOf('.')
            const nomeArquivo =
              ponto > 0
                ? `${original.slice(0, ponto)}${sufixo}${original.slice(ponto)}`
                : `${original}${sufixo}`
            return {
              bytes: Buffer.from(baixado.base64, 'base64'),
              nomeArquivo,
            }
          }
        } else if (situacao === 'erro') {
          throw new SigaSessaoError(
            'siga-solicitacao-falhou',
            `A solicitação do SIGA terminou em "${alvoAtual.status}".`,
          )
        }
        if (Date.now() >= limite) {
          throw new SigaSessaoError(
            'siga-download-timeout',
            `Tempo esgotado aguardando o SIGA gerar o arquivo XLSX (solicitação #${alvoAtual.id}, status ${alvoAtual.status}).`,
          )
        }
        await sleep(downloadPollMs)
        const atualizada = (await deps.sessions.executeInSession(
          sessionId,
          scriptListar(tokenAtual()),
        )) as ListaResult
        if (atualizada?.ok === false) {
          if (atualizada.status === 401 && !renovada) {
            renovada = true
            await renovarPagina(sessionId, cnpj)
          }
          continue
        }
        const atual = lerItens(atualizada).find((i) => String(i.id) === String(alvoAtual.id))
        if (!atual) {
          throw new SigaSessaoError(
            'siga-solicitacao-sumiu',
            'A solicitação do SIGA desapareceu da fila (expirada ou cancelada).',
          )
        }
        alvoAtual = atual
      }
    } catch (err) {
      // A exportação pode não existir para o modelo/visão: preserva o parcial
      // da listagem (se houver) ou compõe as duas causas.
      const original = err instanceof Error ? err.message : String(err)
      if (itens && itens.itens.length > 0) {
        return {
          bytes: Buffer.alloc(0),
          nomeArquivo: `siga-${modeloSlug}-itens-${datReferencia}.json`,
          itens: itens.itens,
          aviso: `itens-parcial (${itens.falha})`,
        }
      }
      throw new SigaSessaoError(
        'siga-exportacao-e-itens-falharam',
        `${original}${itens ? ` Listagem por documento: ${itens.falha}.` : ''}`,
      )
    }
  }

  // Sessões mantidas abertas entre meses (uma por empresa) quando o chamador
  // pede `manterAberta`; o runner encerra com `encerrar(companyId)`.
  const sessoesMantidas = new Map<string, { sessionId: string; reused: boolean }>()

  const fecharSessao = (
    companyId: string,
    sessao: { sessionId: string; reused: boolean },
  ): void => {
    sessoesMantidas.delete(companyId)
    if (sessao.reused) return
    try {
      deps.sessions.close?.(sessao.sessionId)
    } catch {
      /* já encerrada */
    }
  }

  return {
    async obter({
      companyId,
      cnpj,
      modelo,
      periodoIni,
      periodoFim,
      manterAberta,
      formatoArquivo,
      tipoOperacao,
    }): Promise<SigaXlsxArquivo[]> {
      const certificateId = deps.resolveCertificateId(companyId)
      if (!certificateId) {
        throw new SigaSessaoError(
          'siga-certificado-ausente',
          'Empresa sem e-CNPJ vinculado válido para abrir a sessão SIGA.',
        )
      }
      // Rota da SPA usa o CNPJ formatado; a API (/api/v1/unidades/{cnpj}/...)
      // exige 14 dígitos — com pontuação a barra quebra o path e o SIGA
      // responde "No static resource .../unidades/54.509.552/0001-59/...".
      const cnpjFormatado = formatDocument(cnpj)
      const cnpjDigitos = cnpj.replace(/\D/g, '')
      const modeloSlug = modelo === '55' ? 'nf-e' : 'nfc-e'
      const manter = manterAberta === true

      let ultimoErro: unknown = null
      for (let tentativa = 1; tentativa <= TENTATIVAS_SESSAO; tentativa += 1) {
        let sessao = manter ? sessoesMantidas.get(companyId) : undefined
        const veioDoCache = Boolean(sessao)
        if (!sessao) {
          sessao = await deps.sessions.open({
            serviceId,
            clientId: companyId,
            certificateId,
            authMethod: 'certificate',
            forceNew: true,
            background: true,
            // Captura o Bearer no nível de rede do main (imune à corrida do
            // bootstrap Angular) além do hook de página como fallback.
            captureAuthorization: true,
            // Captura o Bearer que a SPA envia em /api/v1 (sem isso o fetch
            // intra-página responde 401, como visto no log de 17/dez).
            injectScripts: [SIGA_TOKEN_HOOK_SCRIPT],
          })
          if (manter) sessoesMantidas.set(companyId, sessao)
        }
        try {
          await esperarAutenticada(sessao.sessionId)
          const competencias = await garantirContribuinte(
            sessao.sessionId,
            cnpjFormatado,
            cnpjDigitos,
          )
          // Período aberto (só inicio): completa o fim com a competência mais
          // recente que a própria página conhece. Sem descoberta, mês corrente.
          const fimDescoberto = !periodoFim && periodoIni ? competencias[0] : undefined
          const meses = mesesDoPeriodo(periodoIni, periodoFim ?? fimDescoberto, maxMeses)
          const periodos: Array<string | undefined> = meses.length > 0 ? meses : [undefined]
          const arquivos: SigaXlsxArquivo[] = []
          for (const periodo of periodos) {
            arquivos.push(
              await obterMes({
                sessionId: sessao.sessionId,
                cnpj: cnpjDigitos,
                modeloSlug,
                periodo,
                formato: formatoArquivo,
                tipoOperacao,
              }),
            )
          }
          return arquivos
        } catch (err) {
          ultimoErro = err
          // Sessão de cache contaminada: descarta antes de retentar com nova.
          if (veioDoCache) fecharSessao(companyId, sessao)
          // Auto-recuperação limitada: erro transitório reabre a sessão UMA
          // vez. Sessão reusada e erro determinístico sobem na hora.
          if (sessao.reused || tentativa >= TENTATIVAS_SESSAO || !erroTransitorioSiga(err)) {
            throw err
          }
        } finally {
          if (!manter) fecharSessao(companyId, sessao)
        }
      }
      throw ultimoErro instanceof Error
        ? ultimoErro
        : new SigaSessaoError('siga-falhou', String(ultimoErro))
    },
    async encerrar(companyId: string): Promise<void> {
      const sessao = sessoesMantidas.get(companyId)
      if (sessao) fecharSessao(companyId, sessao)
    },
  }
}
