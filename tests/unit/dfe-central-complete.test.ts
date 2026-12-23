import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeDocuments } from '../../electron/main/db/schema'
import { parseProcNFe, parseResNFe } from '../../electron/main/dfe/dfe-parser'
import {
  DFE_PDF_LAYOUT_PRODUCER,
  generateDfePdf,
  pdfLayoutIsCurrent,
  reconstructDfeXml,
} from '../../electron/main/dfe/dfe-pdf'
import { syncAllCompanies, type DfeProgressEvent } from '../../electron/main/dfe/dfe-sync'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const CHAVE_NFE_PROC = chaveComDv('3526111234567800019955003000001234100001234')
const CHAVE_CTE_PROC = '35261122334455000166570010000007891000007890'
const CHAVE_NFE_RESUMO = '35261199887766000155550020000000771000000770'

const SAMPLE_NFE_PROC_XML = assinarElementoDfe(
  `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe xmlns="http://www.portalfiscal.inf.br/nfe">
    <infNFe Id="NFe${CHAVE_NFE_PROC}" versao="4.00">
      <ide>
        <cUF>35</cUF>
        <natOp>VENDA DE MERCADORIA ADQUIRIDA</natOp>
        <mod>55</mod>
        <serie>3</serie>
        <nNF>1234</nNF>
        <dhEmi>2026-11-20T10:30:00-03:00</dhEmi>
        <tpNF>1</tpNF>
      </ide>
      <emit>
        <CNPJ>12345678000199</CNPJ>
        <xNome>DISTRIBUIDORA NACIONAL S/A</xNome>
      </emit>
      <dest>
        <CNPJ>11222333000181</CNPJ>
        <xNome>COMERCIO AURUMBIT DESTINATARIO LTDA</xNome>
      </dest>
      <det nItem="1">
        <prod>
          <cProd>PRD-001</cProd>
          <xProd>SERVIDOR RACK ENTERPRISE</xProd>
          <NCM>84715010</NCM>
          <CFOP>5102</CFOP>
          <uCom>UN</uCom>
          <qCom>2.0000</qCom>
          <vUnCom>4500.00</vUnCom>
          <vProd>9000.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vBC>9000.00</vBC>
          <vICMS>1080.00</vICMS>
          <vProd>9000.00</vProd>
          <vNF>9000.00</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt>
      <chNFe>${CHAVE_NFE_PROC}</chNFe>
      <dhRecbto>2026-11-20T10:31:00-03:00</dhRecbto>
      <nProt>135260001234567</nProt>
      <cStat>100</cStat>
      <xMotivo>Autorizado o uso da NF-e</xMotivo>
    </infProt>
  </protNFe>
</nfeProc>`,
  { material: materialAssinatura('12345678000199') },
)

const SAMPLE_CTE_PROC_XML = `<?xml version="1.0" encoding="UTF-8"?>
<cteProc xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00">
  <CTe xmlns="http://www.portalfiscal.inf.br/cte">
    <infCte Id="CTe${CHAVE_CTE_PROC}" versao="4.00">
      <ide>
        <CFOP>5353</CFOP>
        <natOp>PRESTACAO DE SERVICO DE TRANSPORTE</natOp>
        <mod>57</mod>
        <serie>1</serie>
        <nCT>789</nCT>
        <dhEmi>2026-11-25T15:00:00-03:00</dhEmi>
        <toma4>
          <CNPJ>44555666000177</CNPJ>
          <xNome>TOMADOR LOGISTICA INTEGRADA S/A</xNome>
        </toma4>
      </ide>
      <emit>
        <CNPJ>22334455000166</CNPJ>
        <xNome>TRANSPORTES RAPIDOS BRASIL LTDA</xNome>
      </emit>
      <dest>
        <CNPJ>11222333000181</CNPJ>
        <xNome>COMERCIO AURUMBIT DESTINATARIO LTDA</xNome>
      </dest>
      <vPrest>
        <vTPrest>1250.75</vTPrest>
        <vRec>1250.75</vRec>
      </vPrest>
    </infCte>
  </CTe>
  <protCTe versao="4.00">
    <infProt>
      <chCTe>${CHAVE_CTE_PROC}</chCTe>
      <cStat>100</cStat>
    </infProt>
  </protCTe>
</cteProc>`

function collectFilesRecursively(dirPath: string): string[] {
  const entries = readdirSync(dirPath)
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry)
    const st = statSync(fullPath)
    if (st.isDirectory()) {
      files.push(...collectFilesRecursively(fullPath))
    } else if (/\.(ts|tsx|js|jsx)$/.test(entry)) {
      files.push(fullPath)
    }
  }
  return files
}

describe('Central de Documentos Fiscais (DF-e) — Suite Completa de Ponta a Ponta', () => {
  it('1. extrai destinatarioCnpj, destinatarioNome, tomadorCnpj, tomadorNome, cfop, numero e serie no parser e persiste em dfe_documents (Migration v32)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-central-v32-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'COMERCIO AURUMBIT DESTINATARIO LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      // 1a. NF-e completa (nfeProc)
      const parsedNfe = parseProcNFe(SAMPLE_NFE_PROC_XML)
      expect(parsedNfe).not.toBeNull()
      expect(parsedNfe?.chaveAcesso).toBe(CHAVE_NFE_PROC)
      expect(parsedNfe?.modelo).toBe('55')
      expect(parsedNfe?.emitenteCnpj).toBe('12345678000199')
      expect(parsedNfe?.emitenteNome).toBe('DISTRIBUIDORA NACIONAL S/A')
      expect(parsedNfe?.destinatarioCnpj).toBe('11222333000181')
      expect(parsedNfe?.destinatarioNome).toBe('COMERCIO AURUMBIT DESTINATARIO LTDA')
      expect(parsedNfe?.tomadorCnpj).toBe('11222333000181')
      expect(parsedNfe?.tomadorNome).toBe('COMERCIO AURUMBIT DESTINATARIO LTDA')
      expect(parsedNfe?.cfop).toBe('5102')
      expect(parsedNfe?.numero).toBe('1234')
      expect(parsedNfe?.serie).toBe('3')
      expect(parsedNfe?.status).toBe('COMPLETO')

      // 1b. CT-e completo (cteProc) com <toma4> explícito distinto do destinatário
      const parsedCte = parseProcNFe(SAMPLE_CTE_PROC_XML)
      expect(parsedCte).not.toBeNull()
      expect(parsedCte?.modelo).toBe('57')
      expect(parsedCte?.emitenteCnpj).toBe('22334455000166')
      expect(parsedCte?.destinatarioCnpj).toBe('11222333000181')
      expect(parsedCte?.tomadorCnpj).toBe('44555666000177')
      expect(parsedCte?.tomadorNome).toBe('TOMADOR LOGISTICA INTEGRADA S/A')
      expect(parsedCte?.cfop).toBe('5353')
      expect(parsedCte?.numero).toBe('789')
      expect(parsedCte?.serie).toBe('1')

      // 1c. Persistência na tabela dfe_documents (Migration v32)
      const savedNfe = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: parsedNfe!.chaveAcesso,
        modelo: parsedNfe!.modelo,
        tipo: parsedNfe!.tipo,
        nsu: '000000000000101',
        status: parsedNfe!.status,
        emitenteCnpj: parsedNfe!.emitenteCnpj,
        emitenteNome: parsedNfe!.emitenteNome,
        destinatarioCnpj: parsedNfe!.destinatarioCnpj,
        destinatarioNome: parsedNfe!.destinatarioNome,
        tomadorCnpj: parsedNfe!.tomadorCnpj,
        tomadorNome: parsedNfe!.tomadorNome,
        cfop: parsedNfe!.cfop,
        numero: parsedNfe!.numero,
        serie: parsedNfe!.serie,
        valorTotal: parsedNfe!.valorTotal,
        dataEmissao: parsedNfe!.dataEmissao,
        rawResumoJson: JSON.stringify(parsedNfe!.raw),
      })

      const rawDbRow = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, savedNfe.id)).get()

      expect(rawDbRow).toBeDefined()
      expect(rawDbRow?.destinatarioCnpj).toBe('11222333000181')
      expect(rawDbRow?.destinatarioNome).toBe('COMERCIO AURUMBIT DESTINATARIO LTDA')
      expect(rawDbRow?.tomadorCnpj).toBe('11222333000181')
      expect(rawDbRow?.tomadorNome).toBe('COMERCIO AURUMBIT DESTINATARIO LTDA')
      expect(rawDbRow?.cfop).toBe('5102')
      expect(rawDbRow?.numero).toBe('1234')
      expect(rawDbRow?.serie).toBe('3')
    } finally {
      close()
    }
  })

  it('2. listAllOrFiltered lista todas as empresas (últimos 30 dias) e filtra por CNPJ/Razão Social de Destinatário, Emissor, CFOP e intervalo fromDate/toDate', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-central-list-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const companyA = createClient(db, {
        name: 'ALPHA INDUSTRIA METALURGICA LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const companyB = createClient(db, {
        name: 'BETA VAREJO DIGITAL S/A',
        document: '12345678000195',
        type: 'PJ',
      })

      // Documento 1: Empresa A (recente: 2026-11-20), CFOP 5102
      docRepo.upsert(db, {
        companyId: companyA.id,
        chaveAcesso: CHAVE_NFE_PROC,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000001',
        status: 'COMPLETO',
        emitenteCnpj: '12345678000199',
        emitenteNome: 'DISTRIBUIDORA NACIONAL S/A',
        destinatarioCnpj: '11222333000181',
        destinatarioNome: 'ALPHA INDUSTRIA METALURGICA LTDA',
        cfop: '5102',
        numero: '1234',
        serie: '3',
        valorTotal: '9000.00',
        dataEmissao: '2026-11-20T10:30:00-03:00',
      })

      // Documento 2: Empresa B (recente: 2026-11-25), CFOP 5353
      docRepo.upsert(db, {
        companyId: companyB.id,
        chaveAcesso: CHAVE_CTE_PROC,
        modelo: '57',
        tipo: 'CT-e',
        nsu: '000000000000002',
        status: 'COMPLETO',
        emitenteCnpj: '22334455000166',
        emitenteNome: 'TRANSPORTES RAPIDOS BRASIL LTDA',
        destinatarioCnpj: '12345678000195',
        destinatarioNome: 'BETA VAREJO DIGITAL S/A',
        cfop: '5353',
        numero: '789',
        serie: '1',
        valorTotal: '1250.75',
        dataEmissao: '2026-11-25T15:00:00-03:00',
      })

      // Documento 3: Empresa A (antigo fora da janela de 30 dias: 2026-09-10), CFOP 6102
      docRepo.upsert(db, {
        companyId: companyA.id,
        chaveAcesso: CHAVE_NFE_RESUMO,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000003',
        status: 'RESUMO',
        emitenteCnpj: '99887766000155',
        emitenteNome: 'FORNECEDOR ANTIGO SUL LTDA',
        destinatarioCnpj: '11222333000181',
        destinatarioNome: 'ALPHA INDUSTRIA METALURGICA LTDA',
        cfop: '6102',
        numero: '77',
        serie: '2',
        valorTotal: '420.00',
        dataEmissao: '2026-09-10T08:00:00-03:00',
      })

      // 2a. Listagem unificada sem filtro de empresa (todas as empresas)
      const allDocs = docRepo.listAllOrFiltered(db, { companyId: 'all' })
      expect(allDocs).toHaveLength(3)

      // 2b. Janela dos últimos 30 dias (2026-11-01 a 2026-11-30)
      const last30Days = docRepo.listAllOrFiltered(db, {
        companyId: 'all',
        fromDate: '2026-11-01',
        toDate: '2026-11-30',
      })
      expect(last30Days).toHaveLength(2)
      expect(last30Days.map((d) => d.chaveAcesso)).toEqual([CHAVE_CTE_PROC, CHAVE_NFE_PROC])

      // 2c. Filtro por Razão Social do Destinatário
      const byDestName = docRepo.listAllOrFiltered(db, {
        search: 'BETA VAREJO DIGITAL',
      })
      expect(byDestName).toHaveLength(1)
      expect(byDestName[0]?.destinatarioCnpj).toBe('12345678000195')

      // 2d. Filtro por CNPJ do Destinatário
      const byDestCnpj = docRepo.listAllOrFiltered(db, {
        search: '11222333000181',
      })
      expect(byDestCnpj).toHaveLength(2)

      // 2e. Filtro por Emissor (Razão Social e CNPJ)
      const byEmitName = docRepo.listAllOrFiltered(db, {
        search: 'TRANSPORTES RAPIDOS',
      })
      expect(byEmitName).toHaveLength(1)
      expect(byEmitName[0]?.chaveAcesso).toBe(CHAVE_CTE_PROC)

      const byEmitCnpj = docRepo.listAllOrFiltered(db, {
        search: '12345678000199',
      })
      expect(byEmitCnpj).toHaveLength(1)
      expect(byEmitCnpj[0]?.chaveAcesso).toBe(CHAVE_NFE_PROC)

      // 2f. Filtro exato por CFOP
      const byCfop = docRepo.listAllOrFiltered(db, {
        cfop: '5102',
      })
      expect(byCfop).toHaveLength(1)
      expect(byCfop[0]?.chaveAcesso).toBe(CHAVE_NFE_PROC)
    } finally {
      close()
    }
  })

  it('3. gera PDF DANFE real (generateDfePdf) com header %PDF-1. válido e reconstrói XML válido (reconstructDfeXml)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-central-pdf-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'ALPHA INDUSTRIA METALURGICA LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      const resumoParsed = parseResNFe(
        `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${CHAVE_NFE_RESUMO}</chNFe><CNPJ>99887766000155</CNPJ><xNome>FORNECEDOR RESUMO LTDA</xNome><dhEmi>2026-11-18T11:20:00-03:00</dhEmi><vNF>1580.90</vNF><cSitNFe>1</cSitNFe></resNFe>`,
      )
      expect(resumoParsed).not.toBeNull()

      const savedResumo = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: resumoParsed!.chaveAcesso,
        modelo: resumoParsed!.modelo,
        tipo: resumoParsed!.tipo,
        status: 'RESUMO',
        emitenteCnpj: resumoParsed!.emitenteCnpj,
        emitenteNome: resumoParsed!.emitenteNome,
        valorTotal: resumoParsed!.valorTotal,
        dataEmissao: resumoParsed!.dataEmissao,
        rawResumoJson: JSON.stringify(resumoParsed!.raw),
      })

      // 3a. Reconstrução de XML para status RESUMO
      const reconstructedResumoXml = reconstructDfeXml(savedResumo)
      expect(reconstructedResumoXml).toContain('<?xml version="1.0" encoding="UTF-8"?>')
      expect(reconstructedResumoXml).toContain('<resNFe')
      expect(reconstructedResumoXml).toContain(`<chNFe>${CHAVE_NFE_RESUMO}</chNFe>`)
      expect(reconstructedResumoXml).toContain('<xNome>FORNECEDOR RESUMO LTDA</xNome>')

      // 3b. Reconstrução para status COMPLETO: NUNCA fabrica um procNFe (isso
      // mascarava resumo/sintético como completo e bloqueava o XML real da
      // SEFAZ). A reconstrução em memória é sempre o resumo honesto; o XML
      // completo real vem do disco/coleta (ciência+recoleta ou por chave).
      const savedCompleto = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_PROC,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '12345678000199',
        emitenteNome: 'DISTRIBUIDORA NACIONAL S/A',
        destinatarioCnpj: '11222333000181',
        destinatarioNome: 'ALPHA INDUSTRIA METALURGICA LTDA',
        cfop: '5102',
        numero: '1234',
        serie: '3',
        valorTotal: '9000.00',
        dataEmissao: '2026-11-20T10:30:00-03:00',
      })
      const reconstructedCompletoXml = reconstructDfeXml(savedCompleto)
      expect(reconstructedCompletoXml).toContain('<resNFe')
      expect(reconstructedCompletoXml).not.toContain('<nfeProc')
      expect(reconstructedCompletoXml).toContain(`<chNFe>${CHAVE_NFE_PROC}</chNFe>`)
      expect(reconstructedCompletoXml).toContain('<xNome>DISTRIBUIDORA NACIONAL S/A</xNome>')
      expect(reconstructedCompletoXml).toContain('<vNF>9000.00</vNF>')

      // 3c. Geração de PDF DANFE real com header %PDF-1. válido (tanto via XML completo quanto via reconstrução)
      const pdfFromFullXml = await generateDfePdf(savedCompleto, SAMPLE_NFE_PROC_XML)
      const headerFull = Buffer.from(pdfFromFullXml.subarray(0, 7)).toString('utf8')
      expect(headerFull).toBe('%PDF-1.')
      expect(pdfFromFullXml.byteLength).toBeGreaterThan(1500)

      const pdfFromReconstructed = await generateDfePdf(savedResumo, null)
      const headerResumo = Buffer.from(pdfFromReconstructed.subarray(0, 7)).toString('utf8')
      expect(headerResumo).toBe('%PDF-1.')
      expect(pdfFromReconstructed.byteLength).toBeGreaterThan(1500)

      // 3d. Marcador de versão do layout (NT 2026.010): PDFs novos nascem com
      // o Producer atual — é ele que o worker usa para regerar os arquivados.
      expect(DFE_PDF_LAYOUT_PRODUCER).toContain('NT 2026.010')
      expect(await pdfLayoutIsCurrent(pdfFromFullXml)).toBe(true)
      expect(await pdfLayoutIsCurrent(pdfFromReconstructed)).toBe(true)
      expect(await pdfLayoutIsCurrent(new TextEncoder().encode('%PDF-1.4 nao-e-pdf'))).toBe(false)
    } finally {
      close()
    }
  })

  it('4. syncAllCompanies emite eventos locating, saving, completed e respeita estritamente o backoff anti-656 da SEFAZ', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-central-batch-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const companyActive = createClient(db, {
        name: 'EMPRESA ATIVA SINCRONIZADA LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const companyCooldown = createClient(db, {
        name: 'EMPRESA EM COOLDOWN 656 S/A',
        document: '12345678000195',
        type: 'PJ',
      })

      const fixedNow = Date.parse('2026-11-28T14:00:00.000Z')
      // Coloca companyCooldown em backoff ativo (expira em +45 minutos)
      nsuRepo.upsert(db, companyCooldown.id, '12345678000195', {
        status: 'backoff',
        lastError: '656 consumo indevido',
        backoffUntil: new Date(fixedNow + 45 * 60_000).toISOString(),
      })

      const b64Doc = Buffer.from(SAMPLE_NFE_PROC_XML, 'utf8').toString('base64')
      const requestedCnpjs: string[] = []

      const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
        const bodyStr = String(init?.body ?? '')
        const m = bodyStr.match(/<CNPJ>(\d{14})<\/CNPJ>/)
        if (m?.[1]) requestedCnpjs.push(m[1])

        return new Response(
          `<cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><docZip schema="procNFe_v4.00.xsd" NSU="000000000000010">${b64Doc}</docZip>`,
        )
      }) as typeof fetch

      const progressEvents: DfeProgressEvent[] = []
      const result = await syncAllCompanies(db, null, {
        rootPath: dir,
        fetchImpl,
        now: () => fixedNow,
        sleep: async () => {},
        intervalMs: 0,
        companyDelayMs: 0,
        onProgress: (ev) => {
          progressEvents.push(ev)
        },
      })

      // Verifica totalizadores do lote
      expect(result.totalCompanies).toBe(2)
      expect(result.processedCompanies).toBe(2)
      expect(result.locatedCount).toBe(1)
      expect(result.savedCount).toBe(1)
      expect(result.throttledCount).toBe(1)

      // Garante que a empresa em backoff cStat 656 NÃO sofreu chamada HTTP na SEFAZ
      expect(requestedCnpjs).toContain('11222333000181')
      expect(requestedCnpjs).not.toContain('12345678000195')

      // Verifica fases de progresso emitidas: locating -> saving -> throttled -> completed
      const phases = progressEvents.map((e) => e.phase)
      expect(phases).toContain('locating')
      expect(phases).toContain('saving')
      expect(phases).toContain('throttled')
      expect(phases[phases.length - 1]).toBe('completed')

      const completedItem = result.results.find((r) => r.companyId === companyActive.id)
      const throttledItem = result.results.find((r) => r.companyId === companyCooldown.id)
      expect(completedItem?.status).toBe('completed')
      expect(completedItem?.qtdDocumentos).toBe(1)
      expect(throttledItem?.status).toBe('throttled')
      // Backoff é pulo LOCAL: não houve resposta da SEFAZ para este CNPJ.
      // O desfecho é classificado, em vez de falsificar cStat 656.
      expect(throttledItem?.outcome).toBe('backoff-local')
      expect(throttledItem?.cStat).toBe('')
      expect(throttledItem?.retry).toBe('proxima-janela')
    } finally {
      close()
    }
  })

  it('5. garante isolamento da UI DF-e e uso SOMENTE LEITURA de NFS-e na Central de notas', () => {
    const repoRoot = process.cwd()
    const dfeUiDir = path.join(repoRoot, 'src', 'components', 'dfe')
    const centralDir = path.join(repoRoot, 'src', 'app', 'central-notas-fiscais')

    // (a) src/components/dfe/** continua proibida de mencionar NFS-e.
    const dfeUiFiles = collectFilesRecursively(dfeUiDir)
    expect(dfeUiFiles.length).toBeGreaterThan(0)
    const dfeViolations: Array<{ file: string; line: string }> = []
    for (const filePath of dfeUiFiles) {
      const lines = readFileSync(filePath, 'utf8').split(/\r?\n/)
      for (const line of lines) {
        if (/nfse-/i.test(line) || /from\s+['"][^'"]*nfse/i.test(line)) {
          dfeViolations.push({ file: path.relative(repoRoot, filePath), line: line.trim() })
        }
      }
    }
    expect(dfeViolations).toEqual([])

    // (b) A Central pode exibir NFS-e, mas apenas via adaptador de leitura:
    // nunca importar hooks de escrita nem o host de gestão do módulo NFS-e.
    const centralFiles = collectFilesRecursively(centralDir)
    expect(centralFiles.length).toBeGreaterThan(0)
    const escritaNfse = [
      /useNfseColetas(Buscar|Import|Remove)/,
      /regenerarPdf/,
      /coletas\.(buscar|import|remove|regenerarPdf)/,
      /from\s+['"][^'"]*components\/nfse\//,
    ]
    const centralViolations: Array<{ file: string; line: string }> = []
    for (const filePath of centralFiles) {
      const lines = readFileSync(filePath, 'utf8').split(/\r?\n/)
      for (const line of lines) {
        if (escritaNfse.some((pattern) => pattern.test(line))) {
          centralViolations.push({ file: path.relative(repoRoot, filePath), line: line.trim() })
        }
      }
    }
    expect(centralViolations).toEqual([])
  })
})
