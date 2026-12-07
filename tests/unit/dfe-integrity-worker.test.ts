import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
  getDfeWorkerStatus,
  ORPHAN_LOCK_TTL_MS,
  runDfeIntegritySweep,
  runDfeIntegritySweepNow,
  SEFAZ_MIN_POLL_COOLDOWN_MS,
  startDfeIntegrityWorker,
} from '../../electron/main/dfe/dfe-integrity-worker'

const CHAVE_NFE_1 = '35260112345678000199550010000001231000001230'
const CHAVE_NFE_2 = '35260198765432000188550020000004561000004565'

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

      const expectedFilePath = path.join(dir, 'dfe', client.id, `${CHAVE_NFE_1}.xml`)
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

      const writtenXml = readFileSync(expectedFilePath, 'utf8')
      const expectedSha256 = createHash('sha256').update(writtenXml).digest('hex')
      expect(writtenXml).toContain(`<chNFe>${CHAVE_NFE_1}</chNFe>`)
      expect(writtenXml).toContain('<xNome>FORNECEDOR TESTE S/A</xNome>')

      const updatedRow = db
        .select()
        .from(dfeDocuments)
        .where(eq(dfeDocuments.id, doc.id))
        .get()
      expect(updatedRow?.xmlPath).toBe(path.join('dfe', client.id, `${CHAVE_NFE_1}.xml`))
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

  it('executa backfill automático de destinatarioCnpj/destinatarioNome, cfop, numero e serie a partir do XML e cliente', async () => {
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

      const rawRow = db
        .select()
        .from(dfeDocuments)
        .where(eq(dfeDocuments.id, docId))
        .get()

      expect(rawRow?.cfop).toBe('5102')
      expect(rawRow?.destinatarioCnpj).toBe('11222333000181')
      expect(rawRow?.destinatarioNome).toBe('AURUMBIT CONTABILIDADE LTDA')
      expect(rawRow?.tomadorCnpj).toBe('11222333000181')
      expect(rawRow?.tomadorNome).toBe('AURUMBIT CONTABILIDADE LTDA')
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
      })

      expect(sefazCalls).toBe(1)
      expect(sweep1.companiesSynced).toBe(1)
      expect(sweep1.companiesSkippedCooldown).toBe(0)

      // 2ª ronda (15 minutos depois — dentro da janela de 60 minutos): NÃO pode chamar a SEFAZ!
      clockMs += 15 * 60 * 1000
      const sweep2 = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => clockMs,
        resolveTransport: () => ({ fetchImpl: mockFetch, certificateId: 'cert-1' }),
      })

      expect(sefazCalls).toBe(1)
      expect(sweep2.companiesSynced).toBe(0)
      expect(sweep2.companiesSkippedCooldown).toBe(1)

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
      })

      expect(sefazCalls).toBe(2)
      expect(sweep3.companiesSkippedCooldown).toBe(1)

      const ctrlAfter656 = db
        .select()
        .from(dfeNsuControl)
        .where(
          and(
            eq(dfeNsuControl.companyId, client.id),
            eq(dfeNsuControl.cnpj, '11222333000181'),
          ),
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
      })
      expect(sefazCalls).toBe(2)
      expect(sweep4.companiesSkippedCooldown).toBe(1)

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
})
