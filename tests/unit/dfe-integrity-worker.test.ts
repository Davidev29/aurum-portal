import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { PDFDocument } from 'pdf-lib'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq, and } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeDocuments, dfeNsuControl } from '../../electron/main/db/schema'
import { saveRawXml } from '../../electron/main/dfe/dfe-storage'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import {
  aplicarPatchDocumentoComCas,
  getDfeWorkerStatus,
  ORPHAN_LOCK_TTL_MS,
  runDfeIntegritySweep,
  runDfeIntegritySweepNow,
  SEFAZ_MIN_POLL_COOLDOWN_MS,
  startDfeIntegrityWorker,
} from '../../electron/main/dfe/dfe-integrity-worker'
import { pdfLayoutIsCurrent } from '../../electron/main/dfe/dfe-pdf'
import {
  buildDfeFileName,
  buildDfeSubDir,
  resolveClientFolder,
} from '../../electron/main/dfe/dfe-sync'

import forge from 'node-forge'
import { assinarElementoDfe, materialAssinatura } from './dfe-signing-fixtures'

const CHAVE_NFE_1 = '35260112345678000199550010000001231000001230'
const CHAVE_NFE_2 = '35260198765432000188550020000004561000004561'

function makeTestPfx(cnpj: string): { pfx: Buffer; password: string } {
  const keys = forge.pki.rsa.generateKeyPair(2048)
  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000)
  const attrs = [{ name: 'commonName', value: `EMPRESA TESTE:${cnpj}` }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(keys.privateKey, forge.md.sha256.create())
  const password = 'test-password'
  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password)
  const p12Der = forge.asn1.toDer(p12Asn1).getBytes()
  return { pfx: Buffer.from(p12Der, 'binary'), password }
}

const PROC_NFE_WITH_CFOP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe>
    <infNFe Id="NFe${CHAVE_NFE_2}" versao="4.00">
      <ide>
        <mod>55</mod>
        <serie>2</serie>
        <nNF>456</nNF>
        <dhEmi>2026-02-10T14:30:00-03:00</dhEmi>
        <natOp>VENDA DE MERCADORIA</natOp>
      </ide>
      <emit>
        <CNPJ>98765432000188</CNPJ>
        <xNome>FORNECEDOR INDUSTRIAL LTDA</xNome>
      </emit>
      <det nItem="1">
        <prod>
          <CFOP>5102</CFOP>
          <vProd>1500.00</vProd>
        </prod>
      </det>
      <total>
        <ICMSTot>
          <vNF>1500.00</vNF>
        </ICMSTot>
      </total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt>
      <chNFe>${CHAVE_NFE_2}</chNFe>
      <cStat>100</cStat>
    </infProt>
  </protNFe>
</nfeProc>`

describe('DF-e Worker Bot de Coleta e Integridade', () => {
  it('D2: CAS no status nunca regrava o status antigo sobre terminal escrito entre a leitura e a gravação', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-cas-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'EMPRESA CAS',
        document: '11222333000181',
        type: 'PJ',
      })
      const doc = docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: CHAVE_NFE_1,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      // Leitura antiga do worker (antes de outra lane gravar o terminal).
      const leituraAntiga = { id: doc.id, status: 'COMPLETO' }
      docRepo.updateStatus(db, doc.id, 'CANCELADO')
      // Worker tenta gravar o patch calculado sobre a leitura velha.
      const res = aplicarPatchDocumentoComCas(db, leituraAntiga, { numero: '999' }, 'RESUMO')
      expect(res.casAplicado).toBe(false)
      expect(res.status).toBe('CANCELADO')
      expect(docRepo.getById(db, doc.id)?.status).toBe('CANCELADO')
      // O restante do patch (metadados) é aplicado.
      expect(docRepo.getById(db, doc.id)?.numero).toBe('999')

      // Caminho sem corrida: CAS aplica o status desejado.
      const doc2 = docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: CHAVE_NFE_2,
          modelo: '55',
          tipo: 'NF-e',
          status: 'RESUMO',
        },
        { fast: true },
      )
      const ok = aplicarPatchDocumentoComCas(
        db,
        { id: doc2.id, status: 'RESUMO' },
        { numero: '123' },
        'COMPLETO',
      )
      expect(ok.casAplicado).toBe(true)
      expect(docRepo.getById(db, doc2.id)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  it('destrava status running órfão (> 10 min) e limpa backoff expirado em dfe_nsu_control', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-lock-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client1 = createClient(db, {
        name: 'Empresa Orfa LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const client2 = createClient(db, {
        name: 'Empresa Backoff Expirado S/A',
        document: '12345678000195',
        type: 'PJ',
      })

      const baseNow = Date.parse('2026-06-15T12:00:00.000Z')
      const staleIso = new Date(baseNow - ORPHAN_LOCK_TTL_MS - 60_000).toISOString()
      const expiredBackoffIso = new Date(baseNow - 5_000).toISOString()

      // Lock órfão há 11 minutos
      db.insert(dfeNsuControl)
        .values({
          companyId: client1.id,
          cnpj: '11222333000181',
          ultNsu: '000000000000010',
          maxNsu: '000000000000010',
          lastSyncAt: staleIso,
          lastError: null,
          status: 'running',
          backoffUntil: null,
          createdAt: staleIso,
          updatedAt: staleIso,
        })
        .run()

      // Backoff já expirado
      db.insert(dfeNsuControl)
        .values({
          companyId: client2.id,
          cnpj: '12345678000195',
          ultNsu: '000000000000020',
          maxNsu: '000000000000020',
          lastSyncAt: staleIso,
          lastError: '656 consumo indevido',
          status: 'backoff',
          backoffUntil: expiredBackoffIso,
          createdAt: staleIso,
          updatedAt: staleIso,
        })
        .run()

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => baseNow,
        enableAutoSync: false,
      })

      expect(res.orphanLocksHealed).toBe(1)
      expect(res.expiredBackoffsCleared).toBe(1)

      const ctrl1 = nsuRepo.get(db, client1.id, '11222333000181')
      expect(ctrl1?.status).toBe('idle')

      const ctrl2 = nsuRepo.get(db, client2.id, '12345678000195')
      expect(ctrl2?.status).toBe('idle')
      expect(ctrl2?.backoffUntil).toBeNull()
    } finally {
      close()
    }
  })

  it('autorrepara XML ausente ou corrompido no disco a partir de rawResumoJson e valida hash SHA-256', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-xml-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Comercio Destinatario LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      // Insere registro em dfe_documents sem arquivo XML no disco, mas com rawResumoJson
      const doc = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_1,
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
          chNFe: CHAVE_NFE_1,
          cnpj: '12345678000199',
          xNome: 'FORNECEDOR TESTE S/A',
          dhEmi: '2026-01-20T09:15:00-03:00',
          vNF: '890.50',
          cSit: '1',
        }),
      })

      const numeroEsperado = String(parseInt(CHAVE_NFE_1.slice(25, 34), 10))
      const expectedRelPath = path.join(
        'Comercio Destinatario LTDA',
        'DEPARTAMENTOS',
        'DEPARTAMENTO FISCAL',
        'NOTAS FISCAIS',
        'NF 55',
        'ENTRADA',
        'XML',
        `NF N°${numeroEsperado}.xml`,
      )
      const expectedFilePath = path.join(dir, expectedRelPath)
      const expectedPdfPath = expectedFilePath
        .replace(`${path.sep}XML${path.sep}`, `${path.sep}PDF${path.sep}`)
        .replace(/\.xml$/, '.pdf')
      expect(existsSync(expectedFilePath)).toBe(false)

      const sweep1 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })

      expect(sweep1.xmlRepaired).toBe(1)
      expect(sweep1.verifiedXmlCount).toBe(1)
      expect(existsSync(expectedFilePath)).toBe(true)
      expect(existsSync(expectedPdfPath)).toBe(true)

      const writtenXml = readFileSync(expectedFilePath, 'utf8')
      const expectedSha256 = createHash('sha256').update(writtenXml).digest('hex')
      expect(writtenXml).toContain(`<chNFe>${CHAVE_NFE_1}</chNFe>`)
      expect(writtenXml).toContain('<xNome>FORNECEDOR TESTE S/A</xNome>')

      const updatedRow = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, doc.id)).get()
      expect(updatedRow?.xmlPath).toBe(expectedRelPath)
      expect(updatedRow?.xmlHash).toBe(expectedSha256)

      // Corrompe o arquivo no disco e verifica se a próxima ronda detecta divergência de SHA-256 e autorrepara
      writeFileSync(expectedFilePath, '<xml-corrompido', 'utf8')

      const sweep2 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })

      expect(sweep2.xmlRepaired).toBe(1)
      const healedXml = readFileSync(expectedFilePath, 'utf8')
      const healedSha256 = createHash('sha256').update(healedXml).digest('hex')
      expect(healedSha256).toBe(expectedSha256)
    } finally {
      close()
    }
  })

  it('realoca XML e PDF já salvos no layout legado (sem direção) para ENTRADA/XML e ENTRADA/PDF', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-migra-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Comercio Destinatario LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const folder = resolveClientFolder(db, client.id)
      const dataEmissao = '2026-02-10T14:30:00-03:00'
      // Layout antigo: competência/XML direto, sem segmento de direção.
      const legacySubDir = path.join(
        folder,
        'DEPARTAMENTOS',
        'DEPARTAMENTO FISCAL',
        'NOTAS FISCAIS',
        'NF 55',
        'XML',
      )
      const legacyXmlPath = path.join(dir, legacySubDir, buildDfeFileName('456', 'xml', '55'))
      const legacyPdfPath = path.join(
        dir,
        legacySubDir.replace(/[\\/]XML$/, `${path.sep}PDF`),
        buildDfeFileName('456', 'pdf', '55'),
      )
      const stored = await saveRawXml(dir, client.id, CHAVE_NFE_2, PROC_NFE_WITH_CFOP_XML, {
        subDir: legacySubDir,
        fileName: buildDfeFileName('456', 'xml', '55'),
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '98765432000188',
        destinatarioCnpj: '11222333000181',
        numero: '456',
        dataEmissao,
        xmlPath: stored.relativePath,
        xmlHash: stored.hash,
      })
      const legacyPdf = await PDFDocument.create()
      legacyPdf.addPage()
      mkdirSync(path.dirname(legacyPdfPath), { recursive: true })
      writeFileSync(legacyPdfPath, Buffer.from(await legacyPdf.save()))

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })
      expect(res.errors).toEqual([])
      expect(res.clientFoldersArchived).toBeGreaterThanOrEqual(1)

      const expectedXmlRel = path.join(
        buildDfeSubDir(folder, '55', dataEmissao, '456', 'XML', 'ENTRADA'),
        buildDfeFileName('456', 'xml', '55'),
      )
      const expectedPdfRel = path.join(
        buildDfeSubDir(folder, '55', dataEmissao, '456', 'PDF', 'ENTRADA'),
        buildDfeFileName('456', 'pdf', '55'),
      )
      expect(existsSync(path.join(dir, expectedXmlRel))).toBe(true)
      expect(existsSync(legacyXmlPath)).toBe(false)
      expect(existsSync(path.join(dir, expectedPdfRel))).toBe(true)
      expect(existsSync(legacyPdfPath)).toBe(false)
      const row = db
        .select()
        .from(dfeDocuments)
        .where(eq(dfeDocuments.chaveAcesso, CHAVE_NFE_2))
        .get()
      expect(row?.xmlPath).toBe(expectedXmlRel)
    } finally {
      close()
    }
  })

  it('realoca para SAIDA o XML de nota emitida pela empresa', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-migra-saida-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Fornecedor Industrial LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const folder = resolveClientFolder(db, client.id)
      const xmlSaida = PROC_NFE_WITH_CFOP_XML.replace(
        '<CNPJ>98765432000188</CNPJ>',
        '<CNPJ>11222333000181</CNPJ>',
      ).replace('</emit>', '</emit><dest><CNPJ>11444777000161</CNPJ></dest>')
      const legacySubDir = path.join(
        folder,
        'DEPARTAMENTOS',
        'DEPARTAMENTO FISCAL',
        'NOTAS FISCAIS',
        'NF 55',
        'XML',
      )
      const stored = await saveRawXml(dir, client.id, CHAVE_NFE_2, xmlSaida, {
        subDir: legacySubDir,
        fileName: buildDfeFileName('456', 'xml', '55'),
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '11222333000181',
        destinatarioCnpj: '11444777000161',
        numero: '456',
        dataEmissao: '2026-02-10T14:30:00-03:00',
        xmlPath: stored.relativePath,
        xmlHash: stored.hash,
      })

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })
      expect(res.errors).toEqual([])

      const expectedXmlRel = path.join(
        buildDfeSubDir(folder, '55', '2026-02-10T14:30:00-03:00', '456', 'XML', 'SAIDA'),
        buildDfeFileName('456', 'xml', '55'),
      )
      expect(existsSync(path.join(dir, expectedXmlRel))).toBe(true)
      const row = db
        .select()
        .from(dfeDocuments)
        .where(eq(dfeDocuments.chaveAcesso, CHAVE_NFE_2))
        .get()
      expect(row?.xmlPath).toBe(expectedXmlRel)
    } finally {
      close()
    }
  })

  it('encontra XML no layout legado mesmo com xmlPath nulo e o realoca para ENTRADA/XML', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-migra-nulo-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Comercio Destinatario LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      const folder = resolveClientFolder(db, client.id)
      const legacySubDir = path.join(
        folder,
        'DEPARTAMENTOS',
        'DEPARTAMENTO FISCAL',
        'NOTAS FISCAIS',
        'NF 55',
        'XML',
      )
      const legacyXmlPath = path.join(dir, legacySubDir, buildDfeFileName('456', 'xml', '55'))
      await saveRawXml(dir, client.id, CHAVE_NFE_2, PROC_NFE_WITH_CFOP_XML, {
        subDir: legacySubDir,
        fileName: buildDfeFileName('456', 'xml', '55'),
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '98765432000188',
        destinatarioCnpj: '11222333000181',
        numero: '456',
        dataEmissao: '2026-02-10T14:30:00-03:00',
        xmlPath: null,
        xmlHash: null,
      })

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })
      expect(res.errors).toEqual([])

      const expectedXmlRel = path.join(
        buildDfeSubDir(folder, '55', '2026-02-10T14:30:00-03:00', '456', 'XML', 'ENTRADA'),
        buildDfeFileName('456', 'xml', '55'),
      )
      expect(existsSync(path.join(dir, expectedXmlRel))).toBe(true)
      expect(existsSync(legacyXmlPath)).toBe(false)
      const row = db
        .select()
        .from(dfeDocuments)
        .where(eq(dfeDocuments.chaveAcesso, CHAVE_NFE_2))
        .get()
      expect(row?.xmlPath).toBe(expectedXmlRel)
    } finally {
      close()
    }
  })

  it('executa backfill de cfop, numero e serie a partir do XML; sem <dest> não fabrica destinatário/tomador', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-backfill-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'AURUMBIT CONTABILIDADE LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      // Grava XML completo no disco com CFOP 5102, mas sem bloco <dest>
      const stored = await saveRawXml(dir, client.id, CHAVE_NFE_2, PROC_NFE_WITH_CFOP_XML)

      // Insere linha crua no banco com campos novos (cfop, destinatario_cnpj, destinatario_nome, numero, serie) vazios/null
      const nowIso = new Date().toISOString()
      const docId = 'doc-backfill-1'
      db.insert(dfeDocuments)
        .values({
          id: docId,
          companyId: client.id,
          chaveAcesso: CHAVE_NFE_2,
          modelo: '55',
          tipo: 'NF-e',
          nsu: '000000000000002',
          status: 'COMPLETO',
          emitenteCnpj: '98765432000188',
          emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
          destinatarioCnpj: null,
          destinatarioNome: null,
          tomadorCnpj: null,
          tomadorNome: null,
          cfop: null,
          numero: null,
          serie: null,
          valorTotal: '1500.00',
          dataEmissao: '2026-02-10T14:30:00-03:00',
          xmlPath: stored.relativePath,
          xmlHash: stored.hash,
          rawResumoJson: null,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run()

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })

      expect(res.metadataBackfilled).toBe(1)

      const rawRow = db.select().from(dfeDocuments).where(eq(dfeDocuments.id, docId)).get()

      expect(rawRow?.cfop).toBe('5102')
      // XML sem <dest>: o backfill não fabrica destinatário/tomador — a
      // leitura pode exibir entrada inferida, mas a linha crua fica nula.
      expect(rawRow?.destinatarioCnpj).toBeNull()
      expect(rawRow?.destinatarioNome).toBeNull()
      expect(rawRow?.tomadorCnpj).toBeNull()
      expect(rawRow?.tomadorNome).toBeNull()
      expect(rawRow?.numero).toBe('456')
      expect(rawRow?.serie).toBe('2')
    } finally {
      close()
    }
  })

  it('respeita rigorosamente o cooldown/backoff de 60 minutos da SEFAZ para evitar cStat 656 e para limpamente no shutdown', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-cooldown-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Empresa Monitorada SEFAZ LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      let clockMs = Date.parse('2026-07-01T10:00:00.000Z')
      let sefazCalls = 0

      const mockFetch = vi.fn(async (url: string | URL | Request) => {
        const u = String(url)
        if (u.includes('NFeDistribuicaoDFe')) {
          sefazCalls += 1
          if (sefazCalls === 1) {
            return new Response(
              '<cStat>137</cStat><xMotivo>Nenhum documento localizado</xMotivo><ultNSU>000000000000050</ultNSU><maxNSU>000000000000050</maxNSU>',
            )
          }
          return new Response(
            '<cStat>656</cStat><xMotivo>Rejeicao: Consumo Indevido</xMotivo><ultNSU>000000000000050</ultNSU><maxNSU>000000000000050</maxNSU>',
          )
        }
        return new Response('<cStat>135</cStat><xMotivo>Evento registrado</xMotivo>')
      }) as unknown as typeof fetch

      // 1ª ronda: nunca sincronizou -> consulta SEFAZ e recebe cStat 137
      const sweep1 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => clockMs,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
        sefazPacingMs: 0,
      })

      expect(sefazCalls).toBe(1)
      expect(sweep1.companiesSynced).toBe(1)
      expect(sweep1.companiesSkippedCooldown).toBe(0)
      expect(sweep1.perCnpj).toHaveLength(1)
      expect(sweep1.perCnpj?.[0]).toMatchObject({
        cnpj: '11222333000181',
        outcome: 'sem-documentos',
        severity: 'info',
        cStat: '137',
        consultouSefaz: true,
        documentos: 0,
      })
      const firstSyncAt = db.select().from(dfeNsuControl).get()?.lastSyncAt

      // 2ª ronda (15 minutos depois — dentro da janela de 60 minutos): NÃO pode chamar a SEFAZ!
      clockMs += 15 * 60 * 1000
      const sweep2 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => clockMs,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
        sefazPacingMs: 0,
      })

      expect(sefazCalls).toBe(1)
      expect(sweep2.companiesSynced).toBe(0)
      expect(sweep2.companiesSkippedCooldown).toBe(1)
      expect(sweep2.perCnpj?.[0]).toMatchObject({
        outcome: 'cooldown-local',
        severity: 'info',
        cStat: null,
        consultouSefaz: false,
        retry: 'proxima-janela',
      })
      // Pulo local não é erro: não polui a trilha de falhas da SEFAZ.
      expect(sweep2.errors).toHaveLength(0)

      // 3ª ronda (61 minutos depois da 1ª consulta — cooldown de 60 min expirou):
      // Consulta SEFAZ; SEFAZ devolve 656 -> worker aplica backoff de 60 minutos!
      clockMs += 46 * 60 * 1000
      const sweep3 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => clockMs,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
        sefazPacingMs: 0,
      })

      expect(sefazCalls).toBe(2)
      expect(sweep3.companiesSkippedCooldown).toBe(1)
      expect(sweep3.perCnpj?.[0]).toMatchObject({
        outcome: 'consumo-indevido-656',
        severity: 'erro',
        cStat: '656',
        consultouSefaz: true,
      })
      expect(sweep3.errors[0]).toContain('[consumo-indevido-656]')
      // 656 não é sincronização concluída: lastSyncAt permanece o da 137.
      expect(db.select().from(dfeNsuControl).get()?.lastSyncAt).toBe(firstSyncAt)

      const ctrlAfter656 = db
        .select()
        .from(dfeNsuControl)
        .where(
          and(eq(dfeNsuControl.companyId, client.id), eq(dfeNsuControl.cnpj, '11222333000181')),
        )
        .get()
      expect(ctrlAfter656?.status).toBe('backoff')
      expect(Date.parse(ctrlAfter656?.backoffUntil ?? '')).toBe(
        clockMs + SEFAZ_MIN_POLL_COOLDOWN_MS,
      )

      // 4ª ronda (10 minutos após o 656 — mesmo após os 60s do sync básico):
      // O worker mantém o bloqueio de 60 minutos e não chama a SEFAZ!
      clockMs += 10 * 60 * 1000
      const sweep4 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => clockMs,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
        sefazPacingMs: 0,
      })
      expect(sefazCalls).toBe(2)
      expect(sweep4.companiesSkippedCooldown).toBe(1)
      expect(sweep4.perCnpj?.[0]).toMatchObject({
        outcome: 'backoff-local',
        severity: 'atencao',
        cStat: null,
        consultouSefaz: false,
      })

      // Testa ciclo de vida startDfeIntegrityWorker / getDfeWorkerStatus / stop antes de fechar banco
      const stop = startDfeIntegrityWorker({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        intervalMs: 60_000,
        now: () => clockMs,
        enableAutoSync: false,
      })

      const statusActive = getDfeWorkerStatus(db)
      expect(statusActive.active).toBe(true)
      expect(statusActive.anti656Protected).toBe(true)
      expect(statusActive.summaryText).toContain('Bot Ativo')

      const manualSweep = await runDfeIntegritySweepNow()
      expect(manualSweep.ok).toBe(true)

      stop()
      const statusStopped = getDfeWorkerStatus(db)
      expect(statusStopped.active).toBe(false)
    } finally {
      close()
    }
  })

  it('regenera o PDF arquivado quando o layout está desatualizado e não regera quando está atual', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-pdf-layout-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Empresa Layout PDF LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      const doc = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000002',
        status: 'COMPLETO',
        emitenteCnpj: '98765432000188',
        emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
        destinatarioCnpj: '11222333000181',
        destinatarioNome: 'Empresa Layout PDF LTDA',
        cfop: '5102',
        numero: '456',
        serie: '2',
        valorTotal: '1500.00',
        dataEmissao: '2026-02-10T14:30:00-03:00',
      })

      const folder = resolveClientFolder(db, client.id)
      const stored = await saveRawXml(dir, client.id, CHAVE_NFE_2, PROC_NFE_WITH_CFOP_XML, {
        subDir: buildDfeSubDir(folder, '55', doc.dataEmissao, '456', 'XML', 'ENTRADA'),
        fileName: buildDfeFileName('456', 'xml'),
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        xmlPath: stored.relativePath,
        xmlHash: stored.hash,
      })

      const pdfPath = path.join(
        dir,
        buildDfeSubDir(folder, '55', doc.dataEmissao, '456', 'PDF', 'ENTRADA'),
        buildDfeFileName('456', 'pdf'),
      )
      mkdirSync(path.dirname(pdfPath), { recursive: true })

      // PDF arquivado com o layout ANTIGO (Producer v1)
      const outdatedDoc = await PDFDocument.create()
      outdatedDoc.setProducer('AurumBit DANFE Layout v1')
      outdatedDoc.addPage([200, 200])
      writeFileSync(pdfPath, await outdatedDoc.save())
      expect(await pdfLayoutIsCurrent(readFileSync(pdfPath))).toBe(false)

      const sweepDeps = {
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
      }

      const sweep1 = await runDfeIntegritySweep(sweepDeps)
      expect(sweep1.pdfsRegenerated).toBe(1)
      expect(await pdfLayoutIsCurrent(readFileSync(pdfPath))).toBe(true)
      const afterFirst = readFileSync(pdfPath)

      // Segunda ronda: layout já atual — NÃO regera (arquivo intacto)
      const sweep2 = await runDfeIntegritySweep(sweepDeps)
      expect(sweep2.pdfsRegenerated).toBe(0)
      expect(readFileSync(pdfPath).equals(afterFirst)).toBe(true)
    } finally {
      close()
    }
  })

  it('listagem pública inclui resumos sinalizados; somenteCompletos segue opt-in e contadores refletem a listagem', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-somente-completos-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Empresa Completude LTDA',
        document: '11222333000181',
        type: 'PJ',
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_1,
        modelo: '55',
        tipo: 'NF-e',
        status: 'RESUMO',
        emitenteCnpj: '12345678000199',
        emitenteNome: 'FORNECEDOR TESTE S/A',
        valorTotal: '890.50',
        dataEmissao: '2026-01-20T09:15:00-03:00',
        consultaCnpj: '11222333000181',
      })
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '98765432000188',
        emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
        valorTotal: '1500.00',
        dataEmissao: '2026-02-10T14:30:00-03:00',
      })

      // Listagem padrão (handler público): inclui o resumo recém-coletado —
      // escondê-lo fazia notas de hoje sumirem da Central até a completude.
      expect(docRepo.listAllOrFiltered(db, { companyId: client.id })).toHaveLength(2)
      // Opt-in somenteCompletos continua disponível para chamadores internos.
      const publicList = docRepo.listAllOrFiltered(db, {
        companyId: client.id,
        somenteCompletos: true,
      })
      expect(publicList).toHaveLength(1)
      expect(publicList[0]?.chaveAcesso).toBe(CHAVE_NFE_2)
      // Contadores por modelo espelham a listagem exibida (resumo incluso).
      expect(docRepo.countByModelo(db, client.id)).toEqual([{ modelo: '55', total: 2 }])

      // Verificar assinatura real de evento (buildEventoXml + signEventoEnveloped + wrapEventoSoapEnvelope)
      // e garantir que o XMLDSig permanece válido mesmo após extrair <evento> de dentro do SOAP!
      const { pfx, password } = makeTestPfx('11222333000181')
      const { buildEventoXml, signEventoEnveloped, wrapEventoSoapEnvelope } =
        await import('../../electron/main/dfe/dfe-manifestacao-client')
      const eventoXml = buildEventoXml({
        cnpj: '11222333000181',
        chaveAcesso: CHAVE_NFE_2,
        tpEvento: '210210',
        tpAmb: '1',
      })
      const signedEvento = signEventoEnveloped(eventoXml, { pfx, passphrase: password })
      const soapBody = wrapEventoSoapEnvelope(signedEvento)
      const extractedEvento = soapBody.match(/<evento\b[\s\S]*?<\/evento>/)?.[0] ?? ''
      expect(extractedEvento).toContain('<Signature')
      const { pfxToPem } = await import('../../electron/main/nfse/infrastructure/xml-dsig')
      const { SignedXml } = await import('xml-crypto')
      const { DOMParser } = await import('@xmldom/xmldom')
      const pem = pfxToPem(pfx, password)
      const dom = new DOMParser().parseFromString(extractedEvento, 'text/xml')
      const sigEl = dom.getElementsByTagName('Signature').item(0)!
      const verifier = new SignedXml({ publicCert: pem.certPem })
      // xml-crypto declara o DOM do navegador; em runtime recebe o nó do xmldom.
      verifier.loadSignature(sigEl as unknown as Node)
      expect(verifier.checkSignature(extractedEvento)).toBe(true)

      // Teste fallback cStat 596 (ciência fora do prazo de 10 dias -> confirmação 210200):
      const { processarCiencia } = await import('../../electron/main/dfe/dfe-manifestacao-job')
      const eventsSent: string[] = []
      const fetch596 = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        const tp = body.match(/<tpEvento>(\d{6})<\/tpEvento>/)?.[1] ?? ''
        eventsSent.push(tp)
        if (tp === '210210') {
          return new Response(
            '<retEnvEvento><cStat>128</cStat><xMotivo>Lote processado</xMotivo><retEvento><infEvento><cStat>596</cStat><xMotivo>Rejeicao: Evento apresentado apos o prazo permitido para o evento: [10 dias]</xMotivo></infEvento></retEvento></retEnvEvento>',
          )
        }
        return new Response(
          '<retEnvEvento><cStat>128</cStat><xMotivo>Lote processado</xMotivo><retEvento><infEvento><cStat>135</cStat><xMotivo>Evento registrado e vinculado a NF-e</xMotivo></infEvento></retEvento></retEnvEvento>',
        )
      }) as typeof fetch
      const count596 = await processarCiencia(db, client.id, '11222333000181', 'producao', {
        fetchImpl: fetch596,
        pfx,
        passphrase: password,
      })
      expect(count596).toBe(1)
      expect(eventsSent).toEqual(['210210', '210200'])
      expect(docRepo.getByChave(db, client.id, CHAVE_NFE_1)?.status).toBe('AGUARDANDO_CIENCIA')
    } finally {
      close()
    }
  })

  it('completa notas em RESUMO e AGUARDANDO_CIENCIA via consChNFe e continua drenando empresas com ultNsu < maxNsu sem travar no cooldown de 1h', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-worker-completude-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, {
        name: 'Empresa Completude Por Chave LTDA',
        document: '11222333000181',
        type: 'PJ',
      })

      // 1) Documento em AGUARDANDO_CIENCIA (ciência já manifestada anteriormente)
      const docAguardando = docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE_NFE_2,
        modelo: '55',
        tipo: 'NF-e',
        status: 'AGUARDANDO_CIENCIA',
        emitenteCnpj: '98765432000188',
        emitenteNome: 'FORNECEDOR INDUSTRIAL LTDA',
        destinatarioCnpj: '11222333000181',
        destinatarioNome: 'Empresa Completude Por Chave LTDA',
        valorTotal: '1500.00',
        dataEmissao: '2026-02-10T14:30:00-03:00',
      })

      const baseNow = Date.parse('2026-07-01T10:00:00.000Z')
      // 2) Empresa com lotes pendentes (ultNsu 050 < maxNsu 200) e lastSyncAt há 5 min:
      //    NÃO deve ser bloqueada pelo cooldown de 1h porque ainda está drenando lotes!
      nsuRepo.upsert(db, client.id, '11222333000181', {
        ultNsu: '000000000000050',
        maxNsu: '000000000000200',
        lastSyncAt: new Date(baseNow - 5 * 60_000).toISOString(),
        status: 'idle',
      })

      const procXmlWithDest = assinarElementoDfe(
        PROC_NFE_WITH_CFOP_XML.replace(
          '</emit>',
          '</emit><dest><CNPJ>11222333000181</CNPJ><xNome>Empresa Completude Por Chave LTDA</xNome></dest>',
        ),
        { material: materialAssinatura('98765432000188') },
      )
      const b64Proc = Buffer.from(procXmlWithDest, 'utf8').toString('base64')
      let consChNfeCalls = 0
      let distNsuCalls = 0

      const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        if (body.includes('<consChNFe>')) {
          consChNfeCalls += 1
          return new Response(
            `<cStat>138</cStat><ultNSU>000000000000200</ultNSU><maxNSU>000000000000200</maxNSU><docZip schema="procNFe_v4.00.xsd" NSU="000000000000002">${b64Proc}</docZip>`,
          )
        }
        if (body.includes('<distNSU>')) {
          distNsuCalls += 1
          return new Response(
            '<cStat>137</cStat><ultNSU>000000000000200</ultNSU><maxNSU>000000000000200</maxNSU>',
          )
        }
        return new Response('<cStat>135</cStat><xMotivo>Evento registrado</xMotivo>')
      }) as unknown as typeof fetch

      const sweep = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => baseNow,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
        sefazPacingMs: 0,
      })

      // Drenou os lotes pendentes (ultNsu < maxNsu) mesmo dentro de 5 min
      expect(distNsuCalls).toBeGreaterThanOrEqual(1)
      expect(sweep.companiesSynced).toBe(1)
      // Completou a nota que estava em AGUARDANDO_CIENCIA via consChNFe
      expect(consChNfeCalls).toBe(1)
      expect(sweep.completosPorChave).toBe(1)
      expect(sweep.pendingCienciaCount).toBe(0)

      const updated = docRepo.getById(db, docAguardando.id)
      expect(updated?.status).toBe('COMPLETO')
      expect(updated?.cfop).toBe('5102')
      expect(updated?.xmlPath).toBeTruthy()
      const diskXml = readFileSync(path.join(dir, updated!.xmlPath!), 'utf8')
      expect(diskXml).toContain('<nfeProc')
      expect(diskXml).toContain('<CFOP>5102</CFOP>')
    } finally {
      close()
    }
  })
})
