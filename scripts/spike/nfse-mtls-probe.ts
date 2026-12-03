/*
 * Spike F0: prova de TLS mútuo contra a SEFIN (produção restrita / homologação).
 *
 * Script descartável (tsx, sem Electron): lê um PFX de TESTE de variáveis de
 * ambiente, abre TLS mútuo contra o portal e imprime o essencial.
 * Qualquer HTTP (200/400/404/...) = handshake mTLS passou.
 * Erro de rede/TLS/timeout = handshake NÃO passou (exit 1).
 *
 * Segurança:
 * - PFX/senha vêm SÓ de env (`NFSE_PROBE_PFX_PATH`, `NFSE_PROBE_PFX_PASSWORD`).
 * - NUNCA commitar PFX, senha, thumbprint ou o caminho do arquivo.
 * - NUNCA usar certificado de produção neste spike.
 *
 * Uso:
 *   $env:NFSE_PROBE_PFX_PATH="C:\caminho\teste.pfx"
 *   $env:NFSE_PROBE_PFX_PASSWORD="senha-do-teste"
 *   npx tsx scripts/spike/nfse-mtls-probe.ts [--json]
 */

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { createMtlsFetch } from '../../electron/main/nfse/infrastructure/mtls-transport'

const PROBE_URL = 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps/DPS_INEXISTENTE'
const PROBE_TIMEOUT_MS = 15_000

interface CliOptions {
  json: boolean
  help: boolean
}

interface ProbeReport {
  url: string
  at: string
  /** Somente o nome do arquivo (nunca o caminho completo: pode conter usuário). */
  pfxFile: string
  pfxSha256: string
  httpStatus: number
  tlsOk: boolean
  conclusion: string
}

function usage(): string {
  return [
    'Probe mTLS da NFS-e (SEFIN homologacao / producao restrita).',
    '',
    'Uso:',
    '  npx tsx scripts/spike/nfse-mtls-probe.ts [--json]',
    '',
    'Variaveis de ambiente (obrigatorias):',
    '  NFSE_PROBE_PFX_PATH      caminho do PFX de TESTE (nunca producao)',
    '  NFSE_PROBE_PFX_PASSWORD  senha do PFX de TESTE',
    '',
    'Qualquer HTTP (200/400/404/...) = TLS mutuo passou.',
  ].join('\n')
}

function fail(message: string): never {
  console.error(`[erro] ${message}`)
  process.exitCode = 1
  throw new Error(message)
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = { json: false, help: false }
  for (const arg of args) {
    if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else fail(`Opcao desconhecida: ${arg}`)
  }
  return options
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }

  const pfxPath = process.env['NFSE_PROBE_PFX_PATH']
  if (!pfxPath) fail('NFSE_PROBE_PFX_PATH nao definido (caminho do PFX de TESTE).')
  let password: string | undefined = process.env['NFSE_PROBE_PFX_PASSWORD']
  if (!password) fail('NFSE_PROBE_PFX_PASSWORD nao definido (senha do PFX de TESTE).')

  let pfx: Buffer
  try {
    pfx = readFileSync(pfxPath)
  } catch {
    fail(`Nao foi possivel ler o PFX em NFSE_PROBE_PFX_PATH (verifique o caminho).`)
  }

  // Correlação local: identifica QUAL credencial foi usada sem expor segredo.
  const pfxSha256 = createHash('sha256').update(pfx).digest('hex')
  const at = new Date().toISOString()

  const fetchImpl = createMtlsFetch({ pfx, passphrase: password, timeoutMs: PROBE_TIMEOUT_MS })
  // Best-effort: descarta a referência assim que o Agent já a recebeu.
  // (Strings em JS são imutáveis — não há zeragem garantida.)
  password = undefined

  let httpStatus: number
  try {
    const res = await fetchImpl(PROBE_URL, { method: 'GET' })
    httpStatus = res.status
    await res.text().catch(() => '')
  } catch (error) {
    // Best-effort: limpa o buffer do PFX antes de sair com falha.
    pfx.fill(0)
    fail(`TLS mutuo FALHOU (sem HTTP): ${error instanceof Error ? error.message : String(error)}`)
  }

  // Best-effort: limpa o buffer do PFX após o uso.
  pfx.fill(0)

  const report: ProbeReport = {
    url: PROBE_URL,
    at,
    pfxFile: basename(pfxPath),
    pfxSha256,
    httpStatus,
    tlsOk: true,
    conclusion:
      'TLS mutuo OK — o portal respondeu HTTP (handshake com certificado de cliente passou).',
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log('NFSe mTLS probe — SEFIN homologacao (producao restrita)')
    console.log(`URL:        ${report.url}`)
    console.log(`Horario:    ${report.at}`)
    console.log(`Arquivo:    ${report.pfxFile} (somente base — caminho completo nunca impresso)`)
    console.log(`PFX sha256: ${report.pfxSha256} (correlacao local, nao segredo do portal)`)
    console.log(`HTTP:       ${report.httpStatus}`)
    console.log(`Conclusao:  ${report.conclusion}`)
  }
}

main().catch((error: unknown) => {
  if (process.exitCode !== 1) {
    console.error(error instanceof Error ? `[erro] ${error.message}` : String(error))
    process.exitCode = 1
  }
})
