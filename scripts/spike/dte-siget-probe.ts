/*
 * Sondagem SOMENTE LEITURA do DT-e/SIGET (SEFAZ-CE) com um certificado real.
 *
 * Objetivo: provar, em minutos e sem abrir navegador, que o login por nonce e o
 * acesso ao SIGET funcionam com o certificado do escritório, e mostrar a TAXA
 * de uma competência antes de qualquer pedido de XML.
 *
 * O que este script faz:
 *   1. autentica no DT-e (nonce assinado com o PFX);
 *   2. seleciona a empresa (quando o certificado tem mais de uma);
 *   3. abre a aplicação SIGET;
 *   4. lista os pedidos já feitos (sem baixar nada);
 *   5. opcional: consulta quantidade de XMLs e valor da taxa de uma competência.
 *
 * O que ele NUNCA faz:
 *   - inserir pedido, gerar DAE, pagar ou baixar arquivo;
 *   - imprimir PFX, senha, token, chave ou caminho completo do certificado.
 *
 * Segurança:
 *   - PFX/senha vêm SÓ de variáveis de ambiente;
 *   - use um certificado A1 do próprio escritório (com autorização do titular);
 *   - o PFX é zerado (best-effort) ao final.
 *
 * Uso:
 *   $env:DTE_PROBE_PFX_PATH="C:\caminho\e-cnpj.pfx"
 *   $env:DTE_PROBE_PFX_PASSWORD="senha"
 *   npx tsx scripts/spike/dte-siget-probe.ts [--competencia 2026-11] [--json]
 */

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { createHash } from 'node:crypto'
import process from 'node:process'
import {
  competenciaParaIntervaloSiget,
  DteClient,
  DteSigetError,
  SigetClient,
} from '../../electron/main/dfe/dte-siget-client'

interface CliOptions {
  json: boolean
  help: boolean
  competencia: string | null
}

interface ProbeReport {
  at: string
  pfxFile: string
  pfxSha256: string
  nonceDigest: string | null
  empresas: Array<{ codigo: string | number; cnpjMascarado: string }>
  empresaSelecionada: string | number | null
  sigetHost: string | null
  pedidosFeitos: number | null
  pedidosPorSituacao: Record<string, number>
  competencia: string | null
  quantidadeArquivos: number | null
  valorTaxa: number | null
  conclusao: string
}

function usage(): string {
  return [
    'Sondagem somente leitura do DT-e/SIGET (SEFAZ-CE).',
    '',
    'Uso:',
    '  npx tsx scripts/spike/dte-siget-probe.ts [--competencia AAAA-MM] [--json]',
    '',
    'Variaveis de ambiente (obrigatorias):',
    '  DTE_PROBE_PFX_PATH      caminho do PFX A1',
    '  DTE_PROBE_PFX_PASSWORD  senha do PFX',
    '',
    'Nunca insere pedido, gera DAE ou baixa arquivo.',
  ].join('\n')
}

function fail(message: string): never {
  console.error(`[erro] ${message}`)
  process.exitCode = 1
  throw new Error(message)
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = { json: false, help: false, competencia: null }
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--competencia') {
      const value = args[index + 1]
      if (!value) fail('--competencia exige AAAA-MM')
      options.competencia = value
      index += 1
    } else if (arg?.startsWith('--competencia=')) {
      options.competencia = arg.slice('--competencia='.length)
    } else fail(`Opcao desconhecida: ${arg}`)
  }
  if (options.competencia && !/^\d{4}-(0[1-9]|1[0-2])$/.test(options.competencia)) {
    fail('--competencia invalida (use AAAA-MM)')
  }
  return options
}

function mascararCnpj(cnpj: string): string {
  const digits = cnpj.replace(/\D/g, '')
  if (digits.length !== 14) return '***'
  return `${digits.slice(0, 4)}.***.***/****-${digits.slice(12)}`
}

function situacao(chave: unknown): string {
  const value = String(chave ?? '')
  if (value === '1') return 'disponivel'
  if (value === '2') return 'aguardando-pagamento'
  if (value === '0') return 'processando'
  return value || 'desconhecida'
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }

  const pfxPath = process.env['DTE_PROBE_PFX_PATH']
  if (!pfxPath) fail('DTE_PROBE_PFX_PATH nao definido.')
  let password = process.env['DTE_PROBE_PFX_PASSWORD']
  if (!password) fail('DTE_PROBE_PFX_PASSWORD nao definido.')

  let pfx: Buffer
  try {
    pfx = readFileSync(pfxPath)
  } catch {
    fail('Nao foi possivel ler o PFX em DTE_PROBE_PFX_PATH.')
  }
  const pfxSha256 = createHash('sha256').update(pfx).digest('hex')

  const report: ProbeReport = {
    at: new Date().toISOString(),
    pfxFile: basename(pfxPath),
    pfxSha256,
    nonceDigest: null,
    empresas: [],
    empresaSelecionada: null,
    sigetHost: null,
    pedidosFeitos: null,
    pedidosPorSituacao: {},
    competencia: options.competencia,
    quantidadeArquivos: null,
    valorTaxa: null,
    conclusao: 'nao concluida',
  }

  try {
    const dte = new DteClient()
    const nonce = await dte.obterNonce()
    report.nonceDigest = nonce.digestAlgorithm

    let session = await dte.autenticar({ pfx, passphrase: password })
    report.empresas = session.empresas.map((empresa) => ({
      codigo: empresa.codigo,
      cnpjMascarado: mascararCnpj(empresa.cnpj),
    }))

    if (session.empresas.length > 0) {
      // A empresa do certificado é a primeira (o probe não escolhe por CNPJ:
      // não imprime nem compara documento completo).
      const codigoEmpresa = session.empresas[0]!.codigo
      session = await dte.autenticar({ pfx, passphrase: password }, { codigoEmpresa })
      report.empresaSelecionada = codigoEmpresa
    }

    const sigetSession = await dte.abrirSiget(session.token)
    report.sigetHost = new URL(sigetSession.url).host

    const siget = new SigetClient({ token: sigetSession.token })
    const pedidos = await siget.pedidosFeitos<{
      nfeRecibos?: Array<Record<string, unknown>>
    }>()
    const recibos = Array.isArray(pedidos)
      ? (pedidos as Array<Record<string, unknown>>)
      : (pedidos?.nfeRecibos ?? [])
    report.pedidosFeitos = recibos.length
    for (const recibo of recibos) {
      const chave = situacao(recibo.icAtendido)
      report.pedidosPorSituacao[chave] = (report.pedidosPorSituacao[chave] ?? 0) + 1
    }

    if (options.competencia) {
      const intervalo = competenciaParaIntervaloSiget(options.competencia)
      report.quantidadeArquivos = await siget.quantidadeArquivos(intervalo)
      report.valorTaxa = await siget.valorTaxa(report.quantidadeArquivos)
    }

    report.conclusao =
      'Login por nonce OK, SIGET acessivel por HTTP.' +
      (report.valorTaxa === null
        ? ''
        : report.valorTaxa > 0
          ? ` ATENCAO: a competencia ${options.competencia} custa R$ ${report.valorTaxa.toFixed(2)} (DAE).`
          : ` Competencia ${options.competencia}: taxa ZERO (${report.quantidadeArquivos} XMLs).`)
  } catch (error) {
    if (error instanceof DteSigetError) {
      report.conclusao = `FALHOU na etapa ${error.stage}: ${error.message}`
      if (error.retryAfterMs) {
        report.conclusao += ` (Retry-After ${Math.ceil(error.retryAfterMs / 1000)}s)`
      }
    } else {
      report.conclusao = `FALHOU: ${error instanceof Error ? error.message : String(error)}`
    }
    process.exitCode = 1
  } finally {
    pfx.fill(0)
    password = undefined
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log('DT-e/SIGET probe (somente leitura)')
    console.log(`Horario:          ${report.at}`)
    console.log(`Arquivo:          ${report.pfxFile} (somente o nome)`)
    console.log(`PFX sha256:       ${report.pfxSha256} (correlacao local)`)
    console.log(`Digest do nonce:  ${report.nonceDigest ?? '-'}`)
    console.log(
      `Empresas:         ${report.empresas.map((e) => `${e.codigo} (${e.cnpjMascarado})`).join(', ') || '-'}`,
    )
    console.log(`Empresa usada:    ${report.empresaSelecionada ?? '-'}`)
    console.log(`Host do SIGET:    ${report.sigetHost ?? '-'}`)
    console.log(`Pedidos feitos:   ${report.pedidosFeitos ?? '-'}`)
    if (Object.keys(report.pedidosPorSituacao).length > 0) {
      console.log(
        `Por situacao:     ${Object.entries(report.pedidosPorSituacao)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ')}`,
      )
    }
    if (report.competencia) {
      console.log(`Competencia:      ${report.competencia}`)
      console.log(`XMLs disponiveis: ${report.quantidadeArquivos ?? '-'}`)
      console.log(
        `Taxa:             ${report.valorTaxa === null ? '-' : `R$ ${report.valorTaxa.toFixed(2)}`}`,
      )
    }
    console.log(`Conclusao:        ${report.conclusao}`)
  }

  if (process.exitCode === 1) fail(report.conclusao)
}

main().catch((error: unknown) => {
  if (process.exitCode !== 1) {
    console.error(error instanceof Error ? `[erro] ${error.message}` : String(error))
    process.exitCode = 1
  }
})
