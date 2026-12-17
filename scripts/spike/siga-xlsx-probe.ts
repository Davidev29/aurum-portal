/*
 * Sondagem SOMENTE LEITURA do SIGA/SEFAZ-CE com um certificado real (A1).
 *
 * Objetivo: calibrar a fonte AUTOMÁTICA de chaves de saída sem DT-e —
 * provar se o login por certificado (Keycloak OIDC + broker) é replicável
 * via HTTP com o PFX do cofre e descobrir os endpoints da exportação
 * analítica (Informações Fiscais > NF-e/NFC-e, Emissor) e da aba Downloads.
 *
 * O que este script faz:
 *   1. segue a cadeia de redirects SIGA -> SSO -> broker de certificado
 *      (client-cert no handshake TLS) -> seleção de contribuinte, usando
 *      um jar de cookies em memória (valores NUNCA impressos);
 *   2. sonda (GET, somente leitura) caminhos candidatos da API /api/v1,
 *      OpenAPI e das telas de Informações Fiscais/Downloads;
 *   3. imprime status/estágios — nunca PFX, senha, cookie, token ou chave.
 *
 * O que ele NUNCA faz:
 *   - solicitar download, baixar XLSX/XML, emitir/cancelar qualquer coisa;
 *   - resolver captcha ou contornar desafio do portal (se houver, para e
 *     reporta o estágio).
 *
 * Segurança:
 *   - PFX/senha vêm SÓ de variáveis de ambiente;
 *   - use certificado A1 de empresa de TESTE (com autorização do titular);
 *   - o PFX é zerado (best-effort) ao final.
 *
 * Uso:
 *   $env:SIGA_PROBE_PFX_PATH="C:\caminho\e-cnpj-teste.pfx"
 *   $env:SIGA_PROBE_PFX_PASSWORD="senha"
 *   npx tsx scripts/spike/siga-xlsx-probe.ts --cnpj 00000000000000 [--json]
 *
 * Se a etapa de login por HTTP não fechar (JS/WAF do broker), o relatório
 * indica o estágio e o fallback: capturar o HAR (DevTools > Network >
 * Export HAR) durante UM "Baixar Tabela" analítico manual na sessão já
 * logada, para fechar os contratos de endpoint/poll/download.
 */

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import * as https from 'node:https'
import type { Agent } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import process from 'node:process'

const SIGA_HOST = 'siga.sefaz.ce.gov.br'
const BASE = `https://${SIGA_HOST}`

interface CliOptions {
  json: boolean
  help: boolean
  cnpj: string | null
}

interface Hop {
  host: string
  path: string
  status: number
}

interface ProbeReport {
  at: string
  pfxFile: string
  pfxSha256: string
  loginViaHttp: boolean | null
  hops: Hop[]
  paginas: Array<{ path: string; status: number; contentType: string }>
  conclusao: string
}

function usage(): string {
  return [
    'Sondagem somente leitura do SIGA/SEFAZ-CE (descoberta de endpoints).',
    '',
    'Uso:',
    '  npx tsx scripts/spike/siga-xlsx-probe.ts --cnpj 00000000000000 [--json]',
    '',
    'Variaveis de ambiente (obrigatorias):',
    '  SIGA_PROBE_PFX_PATH       caminho do PFX A1 (empresa de teste)',
    '  SIGA_PROBE_PFX_PASSWORD   senha do PFX',
    '',
    'Nunca solicita download nem baixa arquivo.',
  ].join('\n')
}

function fail(message: string): never {
  console.error(`[erro] ${message}`)
  process.exitCode = 1
  throw new Error(message)
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = { json: false, help: false, cnpj: null }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--cnpj') {
      const value = args[index + 1]
      if (!value) fail('--cnpj exige 14 digitos')
      options.cnpj = value.replace(/\D/g, '')
      index += 1
    } else if (arg?.startsWith('--cnpj=')) {
      options.cnpj = arg.slice('--cnpj='.length).replace(/\D/g, '')
    } else fail(`Opcao desconhecida: ${arg}`)
  }
  return options
}

function mascararCnpj(cnpj: string): string {
  const digits = cnpj.replace(/\D/g, '')
  if (digits.length !== 14) return '***'
  return `${digits.slice(0, 4)}.***.***/****-${digits.slice(12)}`
}

/** Caminho sem valores de query (só a estrutura) — nunca vaza códigos/tokens. */
function pathSeguro(url: URL): string {
  return url.pathname
}

type Jar = Map<string, Map<string, string>>

function guardarCookies(jar: Jar, host: string, setCookie: string[] | string | undefined): void {
  if (!setCookie) return
  const valores = Array.isArray(setCookie) ? setCookie : [setCookie]
  let porHost = jar.get(host)
  if (!porHost) {
    porHost = new Map()
    jar.set(host, porHost)
  }
  for (const item of valores) {
    const par = item.split(';')[0] ?? ''
    const eq = par.indexOf('=')
    if (eq > 0) porHost.set(par.slice(0, eq).trim(), par.slice(eq + 1).trim())
  }
}

function cookieHeader(jar: Jar, host: string): string | null {
  const porHost = jar.get(host)
  if (!porHost || porHost.size === 0) return null
  return [...porHost.entries()].map(([k, v]) => `${k}=${v}`).join('; ')
}

interface RespostaHttp {
  status: number
  contentType: string
  location: string | null
  hops: Hop[]
  corpoTruncado: string
  finalUrl: URL
}

function requisicaoUnica(
  agent: Agent,
  jar: Jar,
  url: URL,
): Promise<{ status: number; headers: IncomingHttpHeaders; corpo: string }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
    }
    const cookie = cookieHeader(jar, url.hostname)
    if (cookie) headers.Cookie = cookie
    const req = https.request(
      {
        agent,
        host: url.hostname,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers,
        timeout: 30_000,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        let total = 0
        res.on('data', (chunk: Buffer) => {
          total += chunk.length
          if (total <= 262_144) chunks.push(chunk)
        })
        res.on('end', () => {
          guardarCookies(jar, url.hostname, res.headers['set-cookie'])
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            corpo: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('timeout de 30s')))
    req.on('error', reject)
    req.end()
  })
}

async function seguirRedirects(
  agent: Agent,
  jar: Jar,
  inicio: string,
  maxHops = 15,
): Promise<RespostaHttp> {
  const hops: Hop[] = []
  let atual = new URL(inicio)
  for (let i = 0; i < maxHops; i += 1) {
    const res = await requisicaoUnica(agent, jar, atual)
    hops.push({ host: atual.hostname, path: pathSeguro(atual), status: res.status })
    const location = res.headers.location
    if (res.status >= 300 && res.status < 400 && typeof location === 'string' && location) {
      atual = new URL(location, atual)
      continue
    }
    return {
      status: res.status,
      contentType: String(res.headers['content-type'] ?? ''),
      location: null,
      hops,
      corpoTruncado: res.corpo.slice(0, 4096),
      finalUrl: atual,
    }
  }
  return {
    status: 0,
    contentType: '',
    location: null,
    hops,
    corpoTruncado: '',
    finalUrl: atual,
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }

  const pfxPath = process.env['SIGA_PROBE_PFX_PATH']
  if (!pfxPath) fail('SIGA_PROBE_PFX_PATH nao definido.')
  let password = process.env['SIGA_PROBE_PFX_PASSWORD']
  if (!password) fail('SIGA_PROBE_PFX_PASSWORD nao definido.')

  let pfx: Buffer
  try {
    pfx = readFileSync(pfxPath)
  } catch {
    fail('Nao foi possivel ler o PFX em SIGA_PROBE_PFX_PATH.')
  }
  const pfxSha256 = createHash('sha256').update(pfx).digest('hex')

  const report: ProbeReport = {
    at: new Date().toISOString(),
    pfxFile: basename(pfxPath),
    pfxSha256,
    loginViaHttp: null,
    hops: [],
    paginas: [],
    conclusao: 'nao concluida',
  }

  const jar: Jar = new Map()
  const agent = new https.Agent({ pfx, passphrase: password, rejectUnauthorized: false })

  try {
    const login = await seguirRedirects(agent, jar, `${BASE}/ui/`)
    report.hops = login.hops
    const pathFinal = pathSeguro(login.finalUrl)
    report.loginViaHttp = /selecao-contribuinte|contribuinte/.test(pathFinal)
    if (!report.loginViaHttp) {
      report.conclusao =
        `Login via HTTP parou em ${login.finalUrl.hostname}${pathFinal} (status ${login.status}). ` +
        'O broker Keycloak provavelmente exige JS/desafio no navegador — use o HAR (DevTools) ' +
        'durante um Baixar Tabela analítico manual para fechar os endpoints, ou a sessão ' +
        'background invisível do app como fonte.'
      console.log(options.json ? JSON.stringify(report, null, 2) : render(report, options))
      return
    }

    const caminhos = [
      '/api/v1',
      '/api/v1/downloads',
      '/api/v1/informacoes-fiscais/nfe',
      '/api/openapi.json',
      '/api/v1/openapi.json',
      '/v3/api-docs',
    ]
    if (options.cnpj) {
      caminhos.push(
        `/ui/contribuinte/${options.cnpj}/informacoes-fiscais/nfe`,
        `/ui/contribuinte/${options.cnpj}/downloads`,
      )
    }
    for (const caminho of caminhos) {
      try {
        const res = await seguirRedirects(agent, jar, `${BASE}${caminho}`, 6)
        report.paginas.push({
          path: caminho,
          status: res.status,
          contentType: res.contentType.split(';')[0] ?? '',
        })
      } catch {
        report.paginas.push({ path: caminho, status: -1, contentType: '' })
      }
    }
    const achouApi = report.paginas.filter((p) => p.status >= 200 && p.status < 300)
    report.conclusao =
      `Login via HTTP OK (seleção de contribuinte alcançada). ` +
      `${achouApi.length} caminho(s) sonda responderam 2xx — ver "paginas". ` +
      'Próximo passo: identificar no HAR/SPA o POST de solicitação do XLSX analítico ' +
      '(NF-e/NFC-e Emissor), o GET de status em Downloads e o GET do arquivo.'
  } catch (error) {
    report.conclusao = `FALHOU: ${error instanceof Error ? error.message : String(error)}`
    process.exitCode = 1
  } finally {
    pfx.fill(0)
    password = undefined
    agent.destroy()
  }

  console.log(options.json ? JSON.stringify(report, null, 2) : render(report, options))
  if (process.exitCode === 1) fail(report.conclusao)
}

function render(report: ProbeReport, options: CliOptions): string {
  const linhas = [
    'SIGA/SEFAZ-CE probe (somente leitura — descoberta de endpoints)',
    `Horario:          ${report.at}`,
    `Arquivo:          ${report.pfxFile} (somente o nome)`,
    `PFX sha256:       ${report.pfxSha256} (correlação local)`,
    `CNPJ (sonda):     ${options.cnpj ? mascararCnpj(options.cnpj) : '-'}`,
    `Login via HTTP:   ${report.loginViaHttp === null ? '-' : report.loginViaHttp ? 'OK' : 'não fechou'}`,
    `Hops:             ${
      report.hops.map((h) => `${h.host}${h.path} [${h.status}]`).join(' -> ') || '-'
    }`,
    `Paginas sondadas: ${report.paginas.map((p) => `${p.path} [${p.status}]`).join(', ') || '-'}`,
    `Conclusão:        ${report.conclusao}`,
  ]
  return linhas.join('\n')
}

main().catch((error: unknown) => {
  if (process.exitCode !== 1) {
    console.error(error instanceof Error ? `[erro] ${error.message}` : String(error))
    process.exitCode = 1
  }
})
