import { BUILTIN_SERVICE_IDS } from '../../../shared/constants'
import { formatDocument } from '../../../shared/validation'
import type { SigaXlsxArquivo, SigaXlsxFonte } from './dfe-siga-coleta'

/**
 * Fonte SIGA baseada na SESSÃO invisível do app (builtin-siga-sefaz-ce).
 *
 * A sessão Electron autentica por certificado (Keycloak + broker) e termina em
 * `/ui/selecao-contribuinte`. Dentro dela, o executor intra-página chama a API
 * da própria SPA (`/api/v1`) com os cookies da sessão:
 *
 *   1. navega até `/ui/contribuinte/<cnpj>/informacoes-fiscais/nfe`;
 *   2. `POST /api/v1/unidades/<cnpj>/documentos-fiscais/<nf-e|nfc-e>/download`
 *      (formato-arquivo=XLSX, dat-referencia=AAAA-MM, tipo-operacao=EMITENTE);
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
  }): Promise<{ sessionId: string; reused: boolean }>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  close?(id: string): void
  list(): Array<{ id: string; status: string }>
}

export interface SigaSessaoFonteDeps {
  sessions: SigaSessaoManager
  /** Certificado vinculado da empresa (null = empresa inelegível). */
  resolveCertificateId: (companyId: string) => string | null
  serviceId?: string
  /** Tempo máximo para a receita autenticar (default 120 s). */
  authTimeoutMs?: number
  authPollMs?: number
  /** Tempo máximo aguardando o XLSX ficar pronto (default 5 min por mês). */
  downloadTimeoutMs?: number
  downloadPollMs?: number
  /** Teto de meses por chamada (default 36). */
  maxMeses?: number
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

const STATUS_PRONTO = 'Concluído'

const sleepPadrao = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function scriptGarantirContribuinte(cnpjFormatado: string): string {
  return `(() => {
  const cnpj = ${JSON.stringify(cnpjFormatado)}
  const alvo = '/ui/contribuinte/' + cnpj + '/informacoes-fiscais/nfe'
  if (!location.pathname.startsWith('/ui/contribuinte/' + cnpj)) {
    location.assign(alvo)
    return { stage: 'navegando', path: location.pathname }
  }
  return { stage: 'pronto', path: location.pathname }
})()`
}

function scriptSolicitar(input: {
  cnpjFormatado: string
  modeloSlug: 'nf-e' | 'nfc-e'
  periodo?: string
}): string {
  const periodo = input.periodo
    ? `params.set('dat-referencia', ${JSON.stringify(input.periodo)})`
    : ''
  return `(async () => {
  const params = new URLSearchParams()
  params.set('formato-arquivo', 'XLSX')
  params.set('tipo-operacao', 'EMITENTE')
  ${periodo}
  const url = '/api/v1/unidades/' + ${JSON.stringify(input.cnpjFormatado)} +
    '/documentos-fiscais/' + ${JSON.stringify(input.modeloSlug)} + '/download?' + params.toString()
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ descricao: 'AurumBit - coleta automatica de saida' }),
  })
  const texto = await res.text()
  return { stage: 'solicitar', status: res.status, ok: res.ok, body: texto.slice(0, 300) }
})()`
}

function scriptListar(): string {
  return `(async () => {
  const res = await fetch('/api/v1/solicitacoes?sort=criacao,desc', {
    credentials: 'include',
    headers: { Accept: 'application/json' },
  })
  if (!res.ok) return { stage: 'listar', status: res.status, itens: [] }
  const corpo = await res.json()
  const itens = Array.isArray(corpo) ? corpo : (corpo.data ?? [])
  return {
    stage: 'listar',
    status: res.status,
    itens: itens.slice(0, 50).map((i) => ({
      id: i.id,
      nomeArquivo: i.nomeArquivo ?? '',
      status: typeof i.status === 'string' ? i.status : (i.status?.value ?? ''),
    })),
  }
})()`
}

function scriptBaixar(id: string): string {
  return `(async () => {
  const res = await fetch('/api/v1/solicitacoes/' + encodeURIComponent(${JSON.stringify(id)}) + '/download', {
    credentials: 'include',
    headers: { Accept: 'application/octet-stream' },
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
}

function lerItens(valor: unknown): SolicitacaoItem[] {
  if (!valor || typeof valor !== 'object') return []
  const itens = (valor as { itens?: unknown }).itens
  if (!Array.isArray(itens)) return []
  return itens.filter(
    (i): i is SolicitacaoItem => Boolean(i) && typeof i === 'object' && 'id' in i && 'status' in i,
  )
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
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? 5 * 60_000
  const downloadPollMs = deps.downloadPollMs ?? 5_000
  const maxMeses = deps.maxMeses ?? 36
  const sleep = deps.sleep ?? sleepPadrao

  async function esperarAutenticada(sessionId: string): Promise<void> {
    const limite = Date.now() + authTimeoutMs
    for (;;) {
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

  async function garantirContribuinte(sessionId: string, cnpjFormatado: string): Promise<void> {
    const limite = Date.now() + 60_000
    for (;;) {
      const res = (await deps.sessions.executeInSession(
        sessionId,
        scriptGarantirContribuinte(cnpjFormatado),
      )) as { stage?: string }
      if (res?.stage === 'pronto') return
      if (Date.now() >= limite) {
        throw new SigaSessaoError(
          'siga-contribuinte-nao-abriu',
          `A sessão SIGA não abriu a tela do contribuinte ${cnpjFormatado}.`,
        )
      }
      await sleep(authPollMs)
    }
  }

  async function obterMes(input: {
    sessionId: string
    cnpjFormatado: string
    modeloSlug: 'nf-e' | 'nfc-e'
    periodo?: string
  }): Promise<SigaXlsxArquivo> {
    const { sessionId, cnpjFormatado, modeloSlug, periodo } = input
    // Snapshot da fila antes de solicitar (para achar a solicitação nova).
    const antes = new Set<string>(
      lerItens(await deps.sessions.executeInSession(sessionId, scriptListar())).map((i) =>
        String(i.id),
      ),
    )

    const solicitacao = (await deps.sessions.executeInSession(
      sessionId,
      scriptSolicitar({ cnpjFormatado, modeloSlug, periodo }),
    )) as { ok?: boolean; status?: number; body?: string }
    if (!solicitacao?.ok) {
      throw new SigaSessaoError(
        'siga-exportacao-falhou',
        `O SIGA recusou a exportação (HTTP ${solicitacao?.status ?? '?'}): ${solicitacao?.body ?? ''}`,
      )
    }

    const limite = Date.now() + downloadTimeoutMs
    let alvo: SolicitacaoItem | null = null
    for (;;) {
      const itens = lerItens(await deps.sessions.executeInSession(sessionId, scriptListar()))
      const novos = itens.filter((i) => !antes.has(String(i.id)))
      alvo =
        novos.find((i) => i.status === STATUS_PRONTO) ??
        novos.find((i) => i.status !== 'Processando' && i.status !== 'Solicitado') ??
        null
      if (alvo) break
      if (Date.now() >= limite) {
        throw new SigaSessaoError(
          'siga-download-timeout',
          'Tempo esgotado aguardando o SIGA gerar o arquivo XLSX.',
        )
      }
      await sleep(downloadPollMs)
    }

    const baixado = (await deps.sessions.executeInSession(
      sessionId,
      scriptBaixar(String(alvo.id)),
    )) as { base64?: string | null; status?: number }
    if (!baixado?.base64) {
      throw new SigaSessaoError(
        'siga-download-falhou',
        `Falha ao baixar o XLSX do SIGA (HTTP ${baixado?.status ?? '?'}).`,
      )
    }
    const sufixo = periodo ? `-${periodo}` : ''
    return {
      bytes: Buffer.from(baixado.base64, 'base64'),
      nomeArquivo: (alvo.nomeArquivo || `siga-${modeloSlug}-detalhamento.xlsx`).replace(
        /\.xlsx$/i,
        `${sufixo}.xlsx`,
      ),
    }
  }

  return {
    async obter({ companyId, cnpj, modelo, periodoIni, periodoFim }): Promise<SigaXlsxArquivo[]> {
      const certificateId = deps.resolveCertificateId(companyId)
      if (!certificateId) {
        throw new SigaSessaoError(
          'siga-certificado-ausente',
          'Empresa sem e-CNPJ vinculado válido para abrir a sessão SIGA.',
        )
      }
      const cnpjFormatado = formatDocument(cnpj)
      const modeloSlug = modelo === '55' ? 'nf-e' : 'nfc-e'
      const meses = mesesDoPeriodo(periodoIni, periodoFim, maxMeses)
      const periodos: Array<string | undefined> = meses.length > 0 ? meses : [undefined]

      const { sessionId } = await deps.sessions.open({
        serviceId,
        clientId: companyId,
        certificateId,
        authMethod: 'certificate',
        forceNew: true,
        background: true,
      })
      try {
        await esperarAutenticada(sessionId)
        await garantirContribuinte(sessionId, cnpjFormatado)
        const arquivos: SigaXlsxArquivo[] = []
        for (const periodo of periodos) {
          arquivos.push(await obterMes({ sessionId, cnpjFormatado, modeloSlug, periodo }))
        }
        return arquivos
      } finally {
        try {
          deps.sessions.close?.(sessionId)
        } catch {
          /* sessão já encerrada */
        }
      }
    },
  }
}
