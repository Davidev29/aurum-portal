/**
 * Captura o Swagger/OpenAPI da API de Parametrização Municipal por ambiente.
 *
 * Uso:
 *   npx tsx scripts/nfse/capture-parametrizacao-openapi.ts
 *   npx tsx scripts/nfse/capture-parametrizacao-openapi.ts --env producao
 *
 * Variáveis de ambiente opcionais (mTLS, se o endpoint exigir):
 *   NFSE_PROBE_PFX_PATH / NFSE_PROBE_PFX_PASSWORD
 *
 * Saída: docs/estudos/nfse/artefatos-oficiais/<data>/parametrizacao-<ambiente>-openapi-<data>.json
 *        + .sha256 ao lado.
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'

const ENVIRONMENTS: Record<string, string> = {
  homologacao: 'https://adn.producaorestrita.nfse.gov.br',
  producao: 'https://adn.nfse.gov.br',
}

const CANDIDATE_PATHS = [
  '/parametrizacao/v3/api-docs',
  '/parametrizacao/swagger.json',
  '/parametrizacao/openapi.json',
  '/parametrizacao/docs/openapi.json',
  '/v3/api-docs?group=parametrizacao',
  '/swagger.json',
]

function parseArgs(): { envs: string[] } {
  const args = process.argv.slice(2)
  const envFlag = args.indexOf('--env')
  if (envFlag >= 0 && args[envFlag + 1]) {
    return { envs: [args[envFlag + 1] as string] }
  }
  return { envs: Object.keys(ENVIRONMENTS) }
}

async function tryFetch(url: string): Promise<{ ok: boolean; text: string; status: number }> {
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), 20000)
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } })
    clearTimeout(t)
    const text = await res.text()
    return { ok: res.ok, text, status: res.status }
  } catch (e) {
    return { ok: false, text: String(e), status: 0 }
  }
}

async function main() {
  const { envs } = parseArgs()
  const date = new Date().toISOString().slice(0, 10)
  const outDir = path.resolve('docs/estudos/nfse/artefatos-oficiais', date)
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })

  for (const envName of envs) {
    const base = ENVIRONMENTS[envName]
    if (!base) {
      console.error(`Ambiente desconhecido: ${envName}`)
      continue
    }
    let captured = false
    for (const p of CANDIDATE_PATHS) {
      const url = base + p
      console.log(`[${envName}] tentando ${url}`)
      const r = await tryFetch(url)
      if (r.ok && r.text.trim().startsWith('{')) {
        const outPath = path.join(outDir, `parametrizacao-${envName}-openapi-${date}.json`)
        writeFileSync(outPath, r.text, 'utf8')
        const hash = createHash('sha256').update(r.text).digest('hex')
        writeFileSync(outPath + '.sha256', hash + '  ' + path.basename(outPath) + '\n', 'utf8')
        console.log(`[${envName}] OK -> ${outPath}`)
        console.log(`[${envName}] SHA-256: ${hash}`)
        captured = true
        break
      } else {
        console.log(`[${envName}] ${p} -> status ${r.status}`)
      }
    }
    if (!captured) {
      console.error(
        `[${envName}] Nenhum endpoint OpenAPI respondeu. ` +
          `Tente manualmente no navegador: ${base}/parametrizacao/docs/index.html`,
      )
    }
  }
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
