/**
 * Medição formal do sweep DF-e (gate G1/G2 do plano de fluidez):
 * executa a MESMA semente (banco + XMLs) em dois modos — inline atual e
 * pool de worker_threads (artefato compilado) — e mede duração e
 * responsividade do event loop durante a ronda com pool.
 *
 * Uso (requer build prévio do worker):
 *   npm run build
 *   npx tsx scripts/measure-sweep-perf.ts [nDocs]
 *
 * Critérios de saída (exit 1 se violar):
 *   - p95 do atraso de timer durante o sweep com pool < 100 ms (G1)
 *   - duração do pool <= 3x a do inline (sanidade; pool deve ser comparável ou melhor)
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createDatabase } from '../electron/main/db/database'
import { createClient } from '../electron/main/db/repositories/clients'
import * as docRepo from '../electron/main/dfe/repositories/dfe-documents'
import {
  runDfeIntegritySweep,
  type DfeIntegrityWorkerDeps,
} from '../electron/main/dfe/dfe-integrity-worker'
import { createDfeVerifyPool } from '../electron/main/dfe/dfe-worker-client'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workerPath = path.join(repoRoot, 'dist-electron', 'dfe-verify-worker.cjs')
const N = Math.max(10, Math.round(Number(process.argv[2] ?? 300) || 300))
const CNPJ_EMPRESA = '11222333000181'

function chaveFor(numero: number): string {
  const numero9 = String(numero).padStart(9, '0')
  const cnf8 = String(10000000 + numero).padStart(8, '0')
  return `352601${CNPJ_EMPRESA}55001${numero9}1${cnf8}0`
}

function resNFeXml(chave: string, numero: number): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<procNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">',
    `<chNFe>${chave}</chNFe>`,
    `<CNPJ>98765432000188</CNPJ>`,
    `<xNome>FORNECEDOR ${numero} LTDA</xNome>`,
    `<dhEmi>2026-01-20T09:15:00-03:00</dhEmi>`,
    `<tpNF>1</tpNF>`,
    `<vNF>890.50</vNF>`,
    `<CFOP>5102</CFOP>`,
    '</procNFe>',
  ].join('')
}

async function seed(label: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `dfe-perf-${label}-`))
  const rootPath = path.join(dir, 'storage')
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, {
    name: 'Empresa Perf LTDA',
    document: CNPJ_EMPRESA,
    type: 'PJ',
  })
  for (let i = 1; i <= N; i += 1) {
    const chave = chaveFor(i)
    const xml = resNFeXml(chave, i)
    const rel = path.join('dfe', client.id, `${chave}.xml`)
    const abs = path.join(rootPath, rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, xml, 'utf8')
    docRepo.upsert(db, {
      id: `perf-${label}-${i}`,
      companyId: client.id,
      chaveAcesso: chave,
      modelo: '55',
      tipo: 'NF-e',
      nsu: String(i).padStart(15, '0'),
      status: 'COMPLETO',
      emitenteCnpj: '98765432000188',
      emitenteNome: `FORNECEDOR ${i} LTDA`,
      destinatarioCnpj: CNPJ_EMPRESA,
      destinatarioNome: 'Empresa Perf LTDA',
      cfop: '5102',
      numero: String(i),
      serie: '1',
      valorTotal: '890.50',
      dataEmissao: '2026-01-20T09:15:00-03:00',
      xmlPath: rel,
      xmlHash: createHash('sha256').update(xml).digest('hex'),
      rawResumoJson: null,
    })
  }
  const deps: DfeIntegrityWorkerDeps = {
    db,
    getSettings: () => ({ dfeModuleEnabled: true }) as never,
    isVaultUnlocked: () => true,
    rootPath,
    enableAutoSync: false,
    enableAutoCiencia: false,
  }
  return { dir, close, deps }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))
  return sorted[idx] ?? 0
}

async function main(): Promise<void> {
  try {
    await fs.stat(workerPath)
  } catch {
    console.error(`[perf] worker nao encontrado em ${workerPath} — rode: npm run build`)
    process.exit(1)
  }

  // Inline (modo atual embutido)
  const inlineSeed = await seed('inline')
  const tInline0 = Date.now()
  const inlineResult = await runDfeIntegritySweep(inlineSeed.deps)
  const inlineMs = Date.now() - tInline0
  inlineSeed.close()
  await fs.rm(inlineSeed.dir, { recursive: true, force: true })

  // Pool (worker_threads real do artefato compilado) + sonda de responsividade
  const poolSeed = await seed('pool')
  const pool = createDfeVerifyPool({ workerPath })
  const drifts: number[] = []
  let sampling = true
  let expectedAt = Date.now() + 5
  const sampler = setInterval(() => {
    if (!sampling) return
    const now = Date.now()
    drifts.push(Math.max(0, now - expectedAt))
    expectedAt = now + 5
  }, 5)
  const tPool0 = Date.now()
  const poolResult = await runDfeIntegritySweep({
    ...poolSeed.deps,
    verifyExecutor: pool,
    verifyWorkerMode: 'on',
  })
  const poolMs = Date.now() - tPool0
  sampling = false
  clearInterval(sampler)
  await pool.stop()
  poolSeed.close()
  await fs.rm(poolSeed.dir, { recursive: true, force: true })

  drifts.sort((a, b) => a - b)
  const p50 = percentile(drifts, 50)
  const p95 = percentile(drifts, 95)
  const max = drifts.length > 0 ? (drifts[drifts.length - 1] ?? 0) : 0

  console.log(`Sweep DF-e — ${N} documentos (seed idêntico nos dois modos)`)
  console.log(
    `  inline : ${inlineMs} ms (checked=${inlineResult.documentsChecked}, verified=${inlineResult.verifiedXmlCount})`,
  )
  console.log(
    `  pool   : ${poolMs} ms (checked=${poolResult.documentsChecked}, verified=${poolResult.verifiedXmlCount})`,
  )
  console.log(`  speedup: ${(inlineMs / Math.max(1, poolMs)).toFixed(2)}x`)
  console.log(
    `  event-loop durante pool: p50=${p50}ms p95=${p95}ms max=${max}ms (amostras=${drifts.length})`,
  )

  let ok = true
  if (p95 >= 100) {
    console.error('[perf] FALHA G1: p95 de atraso do event loop >= 100ms durante o sweep com pool')
    ok = false
  }
  if (poolMs > inlineMs * 3) {
    console.error('[perf] FALHA sanidade: pool mais de 3x mais lento que o inline')
    ok = false
  }
  if (!ok) process.exit(1)
  console.log('[perf] OK')
}

main().catch((err) => {
  console.error('[perf] erro inesperado:', err)
  process.exit(1)
})
