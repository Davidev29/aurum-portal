import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeDocuments } from '../../electron/main/db/schema'
import { saveRawXml } from '../../electron/main/dfe/dfe-storage'
import { pdfLayoutIsCurrent } from '../../electron/main/dfe/dfe-pdf'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import {
  runDfeIntegritySweep,
  startDfeIntegrityWorker,
  type DfeIntegrityWorkerDeps,
} from '../../electron/main/dfe/dfe-integrity-worker'
import {
  renderDfePdfLocally,
  verifyDfeItemLocally,
  type DfeVerifyDocumentSnapshot,
  type DfeVerifyJobItem,
  type DfeVerifyItemResult,
} from '../../electron/main/dfe/dfe-worker-protocol'
import {
  createDfeVerifyPool,
  resolveDfeWorkerPoolSize,
  type DfeVerifyExecutor,
  type DfeWorkerLike,
} from '../../electron/main/dfe/dfe-worker-client'
import {
  buildDfeFileName,
  buildDfeSubDir,
  resolveClientFolder,
} from '../../electron/main/dfe/dfe-sync'
import { enqueuePdfJob, processPdfJobs } from '../../electron/main/dfe/dfe-pdf-queue'
import type { DfeRenderPdfJobItem } from '../../electron/main/dfe/dfe-worker-protocol'

const CHAVE = '35260112345678000199550010000001231000001230'
const CHAVE_2 = '35260198765432000188550020000004561000004565'

const PROC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${CHAVE_2}" versao="4.00">
      <ide><mod>55</mod><serie>2</serie><nNF>456</nNF><dhEmi>2026-02-10T14:30:00-03:00</dhEmi><tpNF>1</tpNF></ide>
      <emit><CNPJ>98765432000188</CNPJ><xNome>FORNECEDOR INDUSTRIAL LTDA</xNome></emit>
      <dest><CNPJ>11222333000181</CNPJ><xNome>CLIENTE DESTINO LTDA</xNome></dest>
      <det nItem="1"><prod><cProd>1</cProd><xProd>ITEM</xProd><CFOP>5102</CFOP><uCom>UN</uCom><qCom>1.0000</qCom><vUnCom>1500.00</vUnCom><vProd>1500.00</vProd></prod></det>
      <total><ICMSTot><vNF>1500.00</vNF></ICMSTot></total>
      <transp><modFrete>0</modFrete></transp>
    </infNFe>
  </NFe>
  <protNFe versao="4.00"><infProt><chNFe>${CHAVE_2}</chNFe><cStat>100</cStat></infProt></protNFe>
</nfeProc>`

function snapshot(overrides: Partial<DfeVerifyDocumentSnapshot> = {}): DfeVerifyDocumentSnapshot {
  return {
    id: 'doc-1',
    companyId: 'comp-1',
    chaveAcesso: CHAVE_2,
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000001',
    status: 'COMPLETO',
    emitenteCnpj: '98765432000188',
    emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
    destinatarioCnpj: '11222333000181',
    destinatarioNome: 'CLIENTE DESTINO LTDA',
    tomadorCnpj: null,
    tomadorNome: null,
    cfop: '5102',
    numero: '456',
    serie: '2',
    valorTotal: '1500.00',
    dataEmissao: '2026-02-10T14:30:00-03:00',
    xmlPath: null,
    xmlHash: null,
    rawResumoJson: null,
    ...overrides,
  }
}

function jobItem(root: string, overrides: Partial<DfeVerifyJobItem> = {}): DfeVerifyJobItem {
  const xmlRel = path.join('CLIENTE', 'XML', 'NF N°456.xml')
  const pdfRel = path.join('CLIENTE', 'PDF', 'NF N°456.pdf')
  return {
    id: 'doc-1',
    rootPath: root,
    chaveAcesso: CHAVE_2,
    xmlPathAbsoluto: path.join(root, xmlRel),
    fallbackAbsoluto: path.join(root, 'dfe', 'comp-1', `${CHAVE_2}.xml`),
    canonicalRelPath: path.join('dfe', 'comp-1', `${CHAVE_2}.xml`),
    xmlHashEsperado: createHash('sha256').update(PROC_XML).digest('hex'),
    modelo: '55',
    currentXmlPath: xmlRel,
    desiredXmlAbsoluto: path.join(root, xmlRel),
    desiredXmlRelPath: xmlRel,
    desiredPdfAbsoluto: path.join(root, pdfRel),
    ownerFolderRel: 'CLIENTE',
    repairSubDirRelPath: path.join('CLIENTE', 'XML'),
    repairFileName: 'NF N°456.xml',
    storageCompanyId: 'comp-1',
    ownershipChanged: false,
    document: snapshot({ xmlPath: xmlRel }),
    canonicalDoc: { chaveAcesso: CHAVE_2, status: 'COMPLETO', rawResumoJson: null },
    ...overrides,
  }
}

function processorExecutor() {
  const calls = { verify: 0, render: 0, stop: 0 }
  const executor: DfeVerifyExecutor = {
    verifyBatch: async (items) => {
      calls.verify++
      const results: DfeVerifyItemResult[] = []
      for (const item of items) {
        results.push(await verifyDfeItemLocally(item, { writes: item.writes ?? true }))
      }
      return results
    },
    renderPdfs: async (items) => {
      calls.render++
      const results = []
      for (const item of items) results.push(await renderDfePdfLocally(item))
      return results
    },
    stop: async () => {
      calls.stop++
    },
  }
  return { executor, calls }
}

describe('verifyDfeItemLocally / renderDfePdfLocally', () => {
  it('confere hash/parse de XML íntegro e estado do PDF, e renderiza no lote B', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-verify-local-'))
    const item = jobItem(root)
    mkdirSync(path.dirname(item.xmlPathAbsoluto), { recursive: true })
    writeFileSync(item.xmlPathAbsoluto, PROC_XML, 'utf8')

    const result = await verifyDfeItemLocally(item)
    expect(result.intacto).toBe(true)
    expect(result.parseable).toBe(true)
    expect(result.verified).toBe(true)
    expect(result.diskHash).toBe(item.xmlHashEsperado)
    expect(result.parsed?.emitenteNome).toBe('FORNECEDOR INDUSTRIAL LTDA')
    expect(result.parsed?.cfop).toBe('5102')
    expect(result.parsed?.numero).toBe('456')
    expect(result.pdf.state).toBe('ausente')
    expect(result.archived).toBe(false)

    const rendered = await renderDfePdfLocally({
      id: item.id,
      rootPath: root,
      chaveAcesso: CHAVE_2,
      modelo: '55',
      xmlPathAbsoluto: item.xmlPathAbsoluto,
      pdfPathAbsoluto: item.desiredPdfAbsoluto ?? '',
      document: item.document,
    })
    expect(rendered.generated).toBe(true)
    expect(rendered.pdf.state).toBe('gerado')
    expect(existsSync(item.desiredPdfAbsoluto ?? '')).toBe(true)
    expect(await pdfLayoutIsCurrent(readFileSync(item.desiredPdfAbsoluto ?? ''))).toBe(true)

    const after = await verifyDfeItemLocally(item)
    expect(after.pdf.state).toBe('atual')
  })

  it('repara XML ausente de NF-e e nunca fabrica resumo para CT-e ausente', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-verify-repair-'))
    const missing = jobItem(root, {
      xmlPathAbsoluto: path.join(root, 'nowhere.xml'),
      xmlHashEsperado: null,
      currentXmlPath: null,
      document: snapshot({
        chaveAcesso: CHAVE,
        numero: '123',
        rawResumoJson: JSON.stringify({
          chNFe: CHAVE,
          cnpj: '12345678000199',
          xNome: 'FORNECEDOR TESTE S/A',
          dhEmi: '2026-01-20T09:15:00-03:00',
          vNF: '890.50',
          cSit: '1',
        }),
      }),
      canonicalDoc: {
        chaveAcesso: CHAVE,
        status: 'RESUMO',
        rawResumoJson: JSON.stringify({
          chNFe: CHAVE,
          cnpj: '12345678000199',
          xNome: 'FORNECEDOR TESTE S/A',
          dhEmi: '2026-01-20T09:15:00-03:00',
          vNF: '890.50',
          cSit: '1',
        }),
      },
    })
    const repaired = await verifyDfeItemLocally(missing)
    expect(repaired.wouldRepair).toBe(true)
    expect(repaired.repaired).toBe(true)
    expect(repaired.verified).toBe(true)
    expect(existsSync(missing.desiredXmlAbsoluto ?? '')).toBe(true)

    const cte = jobItem(root, {
      modelo: '57',
      xmlPathAbsoluto: path.join(root, 'cte-missing.xml'),
      xmlHashEsperado: null,
      currentXmlPath: null,
    })
    const servico = await verifyDfeItemLocally(cte)
    expect(servico.missingServico).toBe(true)
    expect(servico.repaired).toBe(false)
    expect(existsSync(cte.xmlPathAbsoluto)).toBe(false)
  })

  it('dry-run (shadow) não escreve nada, mas simula reparo/arquivamento', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-verify-dry-'))
    const item = jobItem(root, {
      xmlPathAbsoluto: path.join(root, 'missing.xml'),
      xmlHashEsperado: null,
      currentXmlPath: null,
    })
    const result = await verifyDfeItemLocally(item, { writes: false })
    expect(result.wouldRepair).toBe(true)
    expect(result.repaired).toBe(false)
    expect(existsSync(item.desiredXmlAbsoluto ?? '')).toBe(false)
  })
})

class FakePoolWorker extends EventEmitter {
  constructor(private readonly behavior: 'ok' | 'crash' | 'silent') {
    super()
  }

  postMessage(value: unknown): void {
    const msg = value as { type?: string; batchId?: string; mode?: string; items?: unknown[] }
    if (msg?.type === 'shutdown') {
      queueMicrotask(() => this.emit('exit', 0))
      return
    }
    if (msg?.type !== 'batch') return
    if (this.behavior === 'crash') {
      queueMicrotask(() => this.emit('exit', 1))
      return
    }
    if (this.behavior === 'silent') return
    void (async () => {
      const items = (msg.items ?? []) as never[]
      const results =
        msg.mode === 'render-pdf'
          ? await Promise.all(items.map((i) => renderDfePdfLocally(i as never)))
          : await Promise.all(items.map((i) => verifyDfeItemLocally(i as never)))
      this.emit('message', { type: 'result', batchId: msg.batchId, mode: msg.mode, results })
    })()
  }

  async terminate(): Promise<number> {
    this.emit('exit', 0)
    return 0
  }
}

describe('pool de workers DF-e (fake determinístico)', () => {
  it('resolve o tamanho por env com clamp e respeita 0=desligado', () => {
    expect(resolveDfeWorkerPoolSize({ AURUMBIT_DFE_WORKERS: '0' })).toBe(0)
    expect(resolveDfeWorkerPoolSize({ AURUMBIT_DFE_WORKERS: '9' })).toBe(4)
    expect(resolveDfeWorkerPoolSize({ AURUMBIT_DFE_WORKERS: '2' })).toBe(2)
    const fromCpus = resolveDfeWorkerPoolSize({})
    expect(fromCpus).toBeGreaterThanOrEqual(1)
    expect(fromCpus).toBeLessThanOrEqual(4)
  })

  it('crash na primeira tentativa → respawn e lote reenfileirado com sucesso', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-pool-crash-'))
    const item = jobItem(root)
    mkdirSync(path.dirname(item.xmlPathAbsoluto), { recursive: true })
    writeFileSync(item.xmlPathAbsoluto, PROC_XML, 'utf8')
    let spawns = 0
    const pool = createDfeVerifyPool({
      size: 1,
      timeoutMs: 1_000,
      workerFactory: () => {
        spawns++
        return new FakePoolWorker(spawns === 1 ? 'crash' : 'ok') as unknown as DfeWorkerLike
      },
    })
    try {
      const results = await pool.verifyBatch([item], { isStopped: () => false })
      expect(spawns).toBe(2)
      expect(results).toHaveLength(1)
      expect(results[0]?.intacto).toBe(true)
    } finally {
      await pool.stop()
    }
  })

  it('timeout → terminate+respawn e sucesso na segunda tentativa', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-pool-timeout-'))
    const item = jobItem(root)
    mkdirSync(path.dirname(item.xmlPathAbsoluto), { recursive: true })
    writeFileSync(item.xmlPathAbsoluto, PROC_XML, 'utf8')
    let spawns = 0
    const pool = createDfeVerifyPool({
      size: 1,
      // O timeout vale para cada tentativa e a 2ª faz verificação real em disco;
      // 50 ms estourava com a suíte completa paralela (229 arquivos) e derrubava
      // o teste de forma intermitente. A folga não mata o cenário: o 1º worker
      // é silencioso e sempre esgota o prazo.
      timeoutMs: 750,
      workerFactory: () => {
        spawns++
        return new FakePoolWorker(spawns === 1 ? 'silent' : 'ok') as unknown as DfeWorkerLike
      },
    })
    try {
      const results = await pool.verifyBatch([item], { isStopped: () => false })
      expect(spawns).toBe(2)
      expect(results[0]?.parseable).toBe(true)
    } finally {
      await pool.stop()
    }
  })

  it('segunda falha seguida lança para o chamador (fallback)', async () => {
    const pool = createDfeVerifyPool({
      size: 1,
      timeoutMs: 100,
      workerFactory: () => new FakePoolWorker('crash') as unknown as DfeWorkerLike,
    })
    try {
      await expect(
        pool.verifyBatch([jobItem(mkdtempSync(path.join(tmpdir(), 'dfe-pool-fail-')))], {
          isStopped: () => false,
        }),
      ).rejects.toThrow()
    } finally {
      await pool.stop()
    }
  })

  it('pool desabilitado (size 0) rejeita verifyBatch', async () => {
    const pool = createDfeVerifyPool({ size: 0 })
    await expect(pool.verifyBatch([], { isStopped: () => false })).rejects.toThrow(/desabilitado/i)
    await pool.stop()
  })
})

function sweepDeps(
  db: DfeIntegrityWorkerDeps['db'],
  root: string,
  extra: Partial<DfeIntegrityWorkerDeps> = {},
): DfeIntegrityWorkerDeps {
  return {
    db,
    getSettings: () => ({ dfeModuleEnabled: true }) as never,
    isVaultUnlocked: () => true,
    rootPath: root,
    enableAutoSync: false,
    enableAutoCiencia: false,
    ...extra,
  }
}

function setupMissingDoc() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-verify-sweep-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, {
    name: 'Comercio Destinatario LTDA',
    document: '11222333000181',
    type: 'PJ',
  })
  const doc = docRepo.upsert(db, {
    companyId: client.id,
    chaveAcesso: CHAVE,
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000001',
    status: 'RESUMO',
    emitenteCnpj: '12345678000199',
    emitenteNome: 'FORNECEDOR TESTE S/A',
    valorTotal: '890.50',
    dataEmissao: '2026-01-20T09:15:00-03:00',
    xmlPath: null,
    xmlHash: null,
    rawResumoJson: JSON.stringify({
      chNFe: CHAVE,
      cnpj: '12345678000199',
      xNome: 'FORNECEDOR TESTE S/A',
      dhEmi: '2026-01-20T09:15:00-03:00',
      vNF: '890.50',
      cSit: '1',
    }),
  })
  return { dir, db, close, client, doc }
}

describe('sweep DF-e com executor injetado (on/shadow/fallback)', () => {
  it('modo on: executor do pool repara, renderiza o PDF e mantém contadores', async () => {
    const { dir, db, close, client, doc } = setupMissingDoc()
    try {
      const { executor, calls } = processorExecutor()
      const res = await runDfeIntegritySweep(
        sweepDeps(db, dir, { verifyExecutor: executor, verifyWorkerMode: 'on' }),
      )
      expect(res.xmlRepaired).toBe(1)
      expect(res.verifiedXmlCount).toBe(1)
      expect(res.errors).toEqual([])
      expect(calls.verify).toBeGreaterThanOrEqual(1)
      expect(calls.render).toBeGreaterThanOrEqual(1)
      expect(calls.stop).toBe(0)

      const numero = String(parseInt(CHAVE.slice(25, 34), 10))
      const folder = resolveClientFolder(db, client.id)
      const xmlPath = path.join(
        dir,
        buildDfeSubDir(folder, '55', '2026-01-20T09:15:00-03:00', numero, 'XML', 'ENTRADA'),
        buildDfeFileName(numero, 'xml', '55'),
      )
      const pdfPath = path.join(
        dir,
        buildDfeSubDir(folder, '55', '2026-01-20T09:15:00-03:00', numero, 'PDF', 'ENTRADA'),
        buildDfeFileName(numero, 'pdf', '55'),
      )
      expect(existsSync(xmlPath)).toBe(true)
      expect(existsSync(pdfPath)).toBe(true)
      const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, doc.id)).get()
      expect(row?.xmlHash).toBe(
        createHash('sha256').update(readFileSync(xmlPath, 'utf8')).digest('hex'),
      )
    } finally {
      close()
    }
  })

  it('executor defeituoso no modo on cai para o inline no mesmo chunk', async () => {
    const { dir, db, close, doc } = setupMissingDoc()
    try {
      const faulty: DfeVerifyExecutor = {
        verifyBatch: async () => {
          throw new Error('worker boom')
        },
        renderPdfs: async () => {
          throw new Error('render boom')
        },
        stop: async () => undefined,
      }
      const res = await runDfeIntegritySweep(
        sweepDeps(db, dir, { verifyExecutor: faulty, verifyWorkerMode: 'on' }),
      )
      expect(res.xmlRepaired).toBe(1)
      expect(res.verifiedXmlCount).toBe(1)
      expect(res.errors.some((e) => e.includes('worker boom'))).toBe(false)
      const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, doc.id)).get()
      expect(row?.xmlPath).toBeTruthy()
    } finally {
      close()
    }
  })

  it('shadow: divergência do worker é ignorada e o inline é quem aplica', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-verify-shadow-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Comercio Destinatario LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const doc = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_2,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000002',
        status: 'COMPLETO',
        emitenteCnpj: null,
        emitenteNome: null,
        valorTotal: null,
        dataEmissao: '2026-02-10T14:30:00-03:00',
        xmlPath: null,
        xmlHash: null,
        rawResumoJson: null,
      })
      const stored = await saveRawXml(dir, client.id, CHAVE_2, PROC_XML, {
        subDir: buildDfeSubDir(
          resolveClientFolder(db, client.id),
          '55',
          '2026-02-10T14:30:00-03:00',
          '456',
          'XML',
          'ENTRADA',
        ),
        fileName: buildDfeFileName('456', 'xml', '55'),
      })
      db.update(dfeDocuments)
        .set({ xmlPath: stored.relativePath, xmlHash: stored.hash })
        .where(eq(dfeDocuments.id, doc.id))
        .run()

      let renderCalls = 0
      const tampered: DfeVerifyExecutor = {
        verifyBatch: async (items) => {
          const results: DfeVerifyItemResult[] = []
          for (const item of items) {
            const r = await verifyDfeItemLocally(item, { writes: false })
            results.push({
              ...r,
              diskHash: 'tampered',
              parsed: r.parsed ? { ...r.parsed, emitenteNome: 'NOME ERRADO' } : r.parsed,
            })
          }
          return results
        },
        renderPdfs: async () => {
          renderCalls++
          throw new Error('shadow nao deve renderizar via worker')
        },
        stop: async () => undefined,
      }

      const res = await runDfeIntegritySweep(
        sweepDeps(db, dir, { verifyExecutor: tampered, verifyWorkerMode: 'shadow' }),
      )
      expect(res.verifiedXmlCount).toBe(1)
      expect(renderCalls).toBe(0)
      const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, doc.id)).get()
      // Valeu o inline: nome real do XML, não o adulterado do worker.
      expect(row?.emitenteNome).toBe('FORNECEDOR INDUSTRIAL LTDA')
      expect(row?.cfop).toBe('5102')
    } finally {
      close()
    }
  })

  it('stop() do startDfeIntegrityWorker encerra o executor injetado', async () => {
    const { dir, db, close } = setupMissingDoc()
    try {
      const { executor, calls } = processorExecutor()
      const stop = startDfeIntegrityWorker(
        sweepDeps(db, dir, {
          verifyExecutor: executor,
          verifyWorkerMode: 'on',
          bootDelayMs: 60_000,
          enableAutoSync: false,
        }),
      )
      stop()
      expect(calls.stop).toBe(1)
    } finally {
      close()
    }
  })
})

describe('processPdfJobs com executor (binding do método)', () => {
  it('renderPdfs é invocado como método do executor, sem perder o this', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pdfqueue-binding-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Comercio Destinatario LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const doc = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_2,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000002',
        status: 'COMPLETO',
        emitenteCnpj: '98765432000188',
        emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
        valorTotal: '1500.00',
        dataEmissao: '2026-02-10T14:30:00-03:00',
        xmlPath: null,
        xmlHash: null,
        rawResumoJson: null,
      })
      const stored = await saveRawXml(dir, client.id, CHAVE_2, PROC_XML, {
        subDir: buildDfeSubDir(
          resolveClientFolder(db, client.id),
          '55',
          '2026-02-10T14:30:00-03:00',
          '456',
          'XML',
          'ENTRADA',
        ),
        fileName: buildDfeFileName('456', 'xml', '55'),
      })
      db.update(dfeDocuments)
        .set({ xmlPath: stored.relativePath, xmlHash: stored.hash })
        .where(eq(dfeDocuments.id, doc.id))
        .run()
      enqueuePdfJob(db, { id: doc.id, companyId: client.id, chaveAcesso: CHAVE_2 })

      // Executor cujo render DEPENDE de `this` (como o pool real): se a fila
      // extrair a função (`const fn = executor.renderPdfs`), o this se perde
      // e o teste falha — o caminho tem que chamar como método.
      const executor = {
        calls: 0,
        async verifyBatch(): Promise<never> {
          throw new Error('verifyBatch nao usado aqui')
        },
        async renderPdfs(items: DfeRenderPdfJobItem[]) {
          this.calls += 1
          return items.map((item) => ({
            id: item.id,
            generated: true,
            pdf: { state: 'gerado' as const, producer: 'fake', bytesLength: 1 },
          }))
        },
        async stop(): Promise<void> {},
      } satisfies DfeVerifyExecutor & { calls: number }

      const res = await processPdfJobs(db, dir, {
        companyId: client.id,
        verifyExecutor: executor,
      })
      expect(res.completed).toBe(1)
      expect(executor.calls).toBe(1)
      const row = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, doc.id)).get()
      expect(row?.pdfStatus).toBe('ok')
    } finally {
      close()
    }
  })
})
