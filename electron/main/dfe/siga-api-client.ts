import { z } from 'zod'

/**
 * Cliente tipado da API do SIGA/SEFAZ-CE (`/api/v1`), executada dentro da
 * sessão invisível do app.
 *
 * Este módulo é a fronteira de contrato: constrói os scripts intra-página,
 * valida TODA resposta com Zod antes de o chamador confiar nela e tipa os
 * códigos de erro e os status da fila de solicitações. Nada aqui abre sessão
 * nem conhece Electron: o ciclo de vida da sessão (login, Bearer, polling)
 * continua em `dfe-siga-sessao-fonte.ts`, que consome este cliente.
 *
 * Regras de status (fail-closed):
 * - resposta fora da forma esperada vira erro `siga-contrato`, nunca objeto
 *   parcial confiado por cast;
 * - status de solicitação desconhecido NÃO é "pronta": é `desconhecida` e o
 *   polling apenas aguarda até o timeout, com o status bruto no erro.
 */

export type SigaModelo = '55' | '65'
export type SigaModeloSlug = 'nf-e' | 'nfc-e'
export type SigaTipoOperacao = 'SAIDA' | 'ENTRADA'

/** Modelo fiscal -> slug da rota `/documentos-fiscais/{slug}` (exaustivo). */
export const SIGA_MODELO_SLUG: Record<SigaModelo, SigaModeloSlug> = {
  '55': 'nf-e',
  '65': 'nfc-e',
}

export function sigaModeloSlug(modelo: SigaModelo): SigaModeloSlug {
  return SIGA_MODELO_SLUG[modelo]
}

export function sigaModeloDoSlug(slug: SigaModeloSlug): SigaModelo {
  switch (slug) {
    case 'nf-e':
      return '55'
    case 'nfc-e':
      return '65'
  }
}

export const sigaTipoOperacaoSchema = z.enum(['SAIDA', 'ENTRADA'])

/** Competência `AAAA-MM` aceita pelo `dat-referencia` do SIGA. */
export const sigaCompetenciaSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'competência fora do formato AAAA-MM')

export type SigaCompetencia = z.infer<typeof sigaCompetenciaSchema>

/** Códigos estáveis de falha da coleta SIGA (o código vence o texto). */
export const SIGA_CODIGOS_ERRO = [
  'siga-certificado-ausente',
  'siga-nao-contribuinte',
  'siga-sessao-sem-token',
  'siga-sessao-nao-autenticada',
  'siga-sessao-timeout',
  'siga-contribuinte-nao-abriu',
  'siga-lista-falhou',
  'siga-exportacao-falhou',
  'siga-solicitacao-duplicada',
  'siga-solicitacao-sumiu',
  'siga-solicitacao-falhou',
  'siga-download-timeout',
  'siga-exportacao-e-itens-falharam',
  'siga-contrato',
  'siga-falhou',
] as const

export type SigaCodigoErro = (typeof SIGA_CODIGOS_ERRO)[number]

export const sigaCodigoErroSchema = z.enum(SIGA_CODIGOS_ERRO)

export class SigaSessaoError extends Error {
  readonly code: SigaCodigoErro
  constructor(code: SigaCodigoErro, message: string) {
    super(message)
    this.code = code
    this.name = 'SigaSessaoError'
  }
}

/**
 * A empresa não aparece na seleção de contribuintes do SIGA (lista vazia e
 * estável). Não é falha de rede, token ou certificado: não adianta retentar o
 * mesmo mês; o chamador encerra a empresa e segue para a próxima.
 */
export class SigaNaoContribuinteError extends SigaSessaoError {
  constructor(detalhe?: string) {
    super(
      'siga-nao-contribuinte',
      `A empresa não aparece como contribuinte no SIGA (seleção vazia para este certificado).${detalhe ? ` ${detalhe}` : ''}`,
    )
    this.name = 'SigaNaoContribuinteError'
  }
}

/**
 * Classe estável de uma falha da coleta SIGA (nunca carrega segredo). Decide a
 * política durável de recuperação: SESSAO/CERTIFICADO escalam a cascata
 * L1→L4; CONTRATO, THROTTLE, CAPTCHA e TRANSIENTE têm prazo próprio e não
 * limpam a partição.
 */
export type SigaFalhaClasse =
  'SESSAO' | 'CERTIFICADO' | 'CAPTCHA' | 'THROTTLE' | 'CONTRATO' | 'TRANSIENTE' | 'DESCONHECIDO'

/** Códigos do SIGA que são fila/porta instável, não quebra de sessão ou contrato. */
const CODIGOS_TRANSITORIOS: ReadonlySet<SigaCodigoErro> = new Set([
  'siga-download-timeout',
  'siga-solicitacao-duplicada',
  'siga-solicitacao-sumiu',
  'siga-solicitacao-falhou',
])

/**
 * Classifica a falha pelo tipo/código primeiro e pelo texto depois.
 * Determinística: a mesma entrada vira sempre a mesma classe.
 */
export function classificarFalhaSiga(erro: unknown): SigaFalhaClasse {
  const texto = (erro instanceof Error ? erro.message : String(erro ?? '')).toLowerCase()
  if (erro instanceof SigaSessaoError) {
    // Código explícito vence o texto: a mensagem genérica de sessão cita
    // "certificado, captcha ou desafio" e não pode virar CAPTCHA/CERTIFICADO.
    switch (erro.code) {
      case 'siga-certificado-ausente':
        return 'CERTIFICADO'
      case 'siga-nao-contribuinte':
      case 'siga-contrato':
        return 'CONTRATO'
      case 'siga-sessao-sem-token':
      case 'siga-sessao-nao-autenticada':
      case 'siga-sessao-timeout':
      case 'siga-contribuinte-nao-abriu':
        return 'SESSAO'
    }
    if (CODIGOS_TRANSITORIOS.has(erro.code)) {
      // HTTP explícito na mensagem ainda vence (401/429/5xx têm política própria).
      if (/http\s*40[13]|bearer ausente|bearer inv/.test(texto)) return 'SESSAO'
      if (/http\s*429|consumo indevido/.test(texto)) return 'THROTTLE'
      if (/http\s*5\d\d/.test(texto)) return 'TRANSIENTE'
      return 'TRANSIENTE'
    }
  }
  if (/http\s*40[13]|bearer ausente|bearer inv[aá]lido/.test(texto)) return 'SESSAO'
  if (/http\s*429|consumo indevido|m[uú]ltiplas consultas/.test(texto)) return 'THROTTLE'
  if (
    /http\s*5\d\d|etimedout|econnreset|enotfound|timeout|socket hang up|rede inst[aá]vel/.test(
      texto,
    )
  ) {
    return 'TRANSIENTE'
  }
  if (/captcha|rob[oô]/.test(texto)) return 'CAPTCHA'
  if (/certificad|e-cnpj/.test(texto)) return 'CERTIFICADO'
  if (/sess[aã]o|login|autentic|bearer|sso|token/.test(texto)) return 'SESSAO'
  if (/planilha|xlsx|layout|cab[eç]alho|parse|schema|contrato|exporta[cç][aã]o/.test(texto)) {
    return 'CONTRATO'
  }
  return 'DESCONHECIDO'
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
      // JSON de token (ex.: corpo do endpoint do Keycloak) antes da regra solta.
      .replace(
        /(["']?(?:access_token|refresh_token|id_token|session_code)["']?\s*:\s*["']?)[^"'&\s,}]+/gi,
        '$1[REDACTED]',
      )
      // JWT solto, sem o prefixo Bearer.
      .replace(/\b[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, '[REDACTED]')
      .replace(
        /((?:access_token|refresh_token|id_token|session_code|JSESSIONID|token|code)=)[^&;\s"']+/gi,
        '$1[REDACTED]',
      )
      .replace(/((?:Cookie|Set-Cookie)["']?\s*[:=]\s*)[^,}\n]+/gi, '$1[REDACTED]')
  )
}

// ---------------------------------------------------------------------------
// Contratos das respostas dos scripts intra-página (validados com Zod).
// Os campos extras da SPA são ignorados; os usados são tipados aqui.
// ---------------------------------------------------------------------------

export const sigaItensResultSchema = z.object({
  stage: z.literal('itens').optional(),
  status: z.number(),
  ok: z.boolean(),
  total: z.unknown().optional(),
  corpo: z.unknown().optional(),
  erro: z.string().optional(),
})
export type SigaItensResult = z.infer<typeof sigaItensResultSchema>

export function parseSigaItensResult(raw: unknown): SigaItensResult {
  const r = sigaItensResultSchema.safeParse(raw)
  if (!r.success) {
    throw new SigaSessaoError(
      'siga-contrato',
      `Resposta inesperada da listagem do SIGA (${r.error.issues[0]?.path.join('.') || 'forma'}).`,
    )
  }
  return r.data
}

export const sigaSolicitacaoItemSchema = z.object({
  id: z.union([z.string(), z.number()]),
  nomeArquivo: z.string().default(''),
  status: z.string().default(''),
  cnpj: z.string().default(''),
  descricao: z.string().default(''),
  criacao: z.unknown().optional(),
  expiracao: z.unknown().optional(),
  filtro: z
    .object({
      'dat-referencia': z.unknown().optional(),
      'tipo-operacao': z.unknown().optional(),
    })
    .default({}),
})
export type SigaSolicitacaoItem = z.infer<typeof sigaSolicitacaoItemSchema>
/** Nome histórico usado pela fonte de sessão. */
export type SolicitacaoItem = SigaSolicitacaoItem

export const sigaListarResultSchema = z.object({
  stage: z.literal('listar').optional(),
  status: z.number(),
  ok: z.boolean(),
  comAuth: z.boolean().optional(),
  wwwAuth: z.string().nullable().optional(),
  itens: z.array(sigaSolicitacaoItemSchema).default([]),
})
export type SigaListarResult = z.infer<typeof sigaListarResultSchema>

export function parseSigaListarResult(raw: unknown): SigaListarResult {
  const r = sigaListarResultSchema.safeParse(raw)
  if (!r.success) {
    throw new SigaSessaoError(
      'siga-contrato',
      `Resposta inesperada da fila de downloads do SIGA (${r.error.issues[0]?.path.join('.') || 'forma'}).`,
    )
  }
  return r.data
}

export const sigaSolicitarResultSchema = z.object({
  stage: z.literal('solicitar').optional(),
  status: z.number(),
  ok: z.boolean(),
  comAuth: z.boolean().optional(),
  wwwAuth: z.string().nullable().optional(),
  body: z.string().optional(),
  arquivoBase64: z.string().nullable().optional(),
  contentType: z.string().optional(),
})
export type SigaSolicitarResult = z.infer<typeof sigaSolicitarResultSchema>

export function parseSigaSolicitarResult(raw: unknown): SigaSolicitarResult {
  const r = sigaSolicitarResultSchema.safeParse(raw)
  if (!r.success) {
    throw new SigaSessaoError(
      'siga-contrato',
      `Resposta inesperada da exportação do SIGA (${r.error.issues[0]?.path.join('.') || 'forma'}).`,
    )
  }
  return r.data
}

export const sigaBaixarResultSchema = z.object({
  stage: z.literal('baixar').optional(),
  status: z.number(),
  base64: z.string().nullable().optional(),
})
export type SigaBaixarResult = z.infer<typeof sigaBaixarResultSchema>

export function parseSigaBaixarResult(raw: unknown): SigaBaixarResult {
  const r = sigaBaixarResultSchema.safeParse(raw)
  if (!r.success) {
    throw new SigaSessaoError(
      'siga-contrato',
      `Resposta inesperada do download da solicitação do SIGA (${r.error.issues[0]?.path.join('.') || 'forma'}).`,
    )
  }
  return r.data
}

// ---------------------------------------------------------------------------
// Fila de solicitações: situação tipada e casamento fail-closed.
// ---------------------------------------------------------------------------

export type SituacaoSolicitacao = 'pronta' | 'andamento' | 'erro' | 'desconhecida'

/**
 * Rótulos da fila variam: só "em andamento" espera; "erro" nunca baixa.
 * Status fora dos sinônimos conhecidos é `desconhecida` (fail-closed: nunca
 * baixa arquivo por suposição) e o chamador aguarda até o timeout.
 */
export function situacaoSolicitacao(status: string): SituacaoSolicitacao {
  if (/erro|falha|cancel|recusad|expirad/i.test(status)) return 'erro'
  if (/process|pendente|solicitad|aguard|fila|gerando|criad/i.test(status)) return 'andamento'
  if (/conclu|pront|dispon|finalizad|baixad|gerad/i.test(status)) return 'pronta'
  return 'desconhecida'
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
  modeloItem: SigaModeloSlug | null
  modeloOk: boolean
  tipoItem: string
  tipoOk: boolean
  casa: boolean
}

/** Avaliação detalhada do casamento (diagnóstico da fila sem expor o CNPJ). */
export function avaliarSolicitacao(
  item: SigaSolicitacaoItem,
  alvo: {
    cnpj: string
    periodo: string
    modeloSlug: SigaModeloSlug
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
  // (e vice-versa). Item legado sem o campo só serve para SAIDA.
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
  item: SigaSolicitacaoItem,
  alvo: {
    cnpj: string
    periodo: string
    modeloSlug: SigaModeloSlug
    tipoOperacao?: SigaTipoOperacao
  },
): boolean {
  return avaliarSolicitacao(item, alvo).casa
}

/** Solicitação vencida (expiração de 2 dias no SIGA) não pode ser reaproveitada. */
export function solicitacaoExpirada(item: SigaSolicitacaoItem, agoraMs = Date.now()): boolean {
  if (typeof item.expiracao !== 'string') return false
  const exp = Date.parse(item.expiracao)
  return Number.isFinite(exp) && exp <= agoraMs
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
export function mesesDoPeriodo(periodoIni?: string, periodoFim?: string, maxMeses = 500): string[] {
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

// ---------------------------------------------------------------------------
// Scripts intra-página: a única forma de falar com `/api/v1` a partir da
// sessão. O Bearer vem do main no momento da chamada; o global da página é
// só fallback do hook de observação.
// ---------------------------------------------------------------------------

/**
 * Header de autenticação dentro dos scripts. O token vem do main no momento
 * da chamada (imune a navegação que apaga `window`); o global da página fica
 * só como fallback do hook.
 */
function authHeaderJs(token: string | null): string {
  return `const expiraMs = (v) => {
  try {
    const partes = String(v || '').replace(/^Bearer\\s+/i, '').split('.');
    if (partes.length !== 3) return 0;
    const b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
    const dados = JSON.parse(atob(b64 + '==='.slice((b64.length + 3) % 4)));
    return typeof dados.exp === 'number' ? dados.exp * 1000 : 0;
  } catch { return 0; }
};
// Fallback da página só se ainda estiver vivo: token vencido não é repetido.
const daPagina = window.__pvSigaToken && expiraMs(window.__pvSigaToken) > Date.now() ? window.__pvSigaToken : null;
const token = ${token ? JSON.stringify(token) : 'null'} || daPagina || null;
const auth = token ? { Authorization: token } : {};
// O Angular HttpClient manda X-XSRF-TOKEN lendo o cookie XSRF-TOKEN; o fetch
// cru não faz isso sozinho.
const xsrf = (document.cookie.match(/(?:^|;\\s*)XSRF-TOKEN=([^;]+)/) || [])[1];
if (xsrf) auth['X-XSRF-TOKEN'] = decodeURIComponent(xsrf);`
}

export function scriptSolicitarSiga(input: {
  cnpj: string
  modeloSlug: SigaModeloSlug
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

export function scriptItensSiga(input: {
  cnpj: string
  modeloSlug: SigaModeloSlug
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

export function scriptListarSiga(token: string | null): string {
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

export function scriptBaixarSiga(id: string, token: string | null): string {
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
