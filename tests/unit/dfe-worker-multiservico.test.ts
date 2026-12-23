import { gzipSync } from 'node:zlib'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { saveRawXml } from '../../electron/main/dfe/dfe-storage'
import { runDfeIntegritySweep } from '../../electron/main/dfe/dfe-integrity-worker'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import * as serviceNsuRepo from '../../electron/main/dfe/repositories/dfe-service-nsu-control'
import { DEFAULT_SETTINGS, coerceSettings } from '../../shared/settings'
import { chaveComDv } from './dfe-signing-fixtures'

const CNPJ_A = '11222333000181'
const CNPJ_B = '12345678000195'
const CNPJ_TRANS = '22334455000166'

function chave(modelo: string, emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  return chaveComDv(`35` + `2601` + emitenteCnpj + modelo + `001` + nn + `1` + `00000001`)
}

const RESP_137 =
  '<retDistDFeInt><cStat>137</cStat><xMotivo>nenhum documento</xMotivo><ultNSU>000000000000000</ultNSU><maxNSU>000000000000000</maxNSU></retDistDFeInt>'

function procCteXml(ch: string): string {
  return `<?xml version="1.0"?><cteProc xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00"><CTe><infCTe Id="CTe${ch}" versao="4.00"><ide><mod>57</mod><serie>1</serie><nCT>321</nCT><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_TRANS}</CNPJ><xNome>TRANS LTDA</xNome></emit><dest><CNPJ>${CNPJ_OUTRO_FIX}</CNPJ><xNome>DEST LTDA</xNome></dest><toma4><toma>3</toma><CNPJ>${CNPJ_A}</CNPJ><xNome>ALPHA LTDA</xNome></toma4><infCTeNorm><infModal><vTPrest>500.00</vTPrest></infModal></infCTeNorm></infCTe></CTe></cteProc>`
}
const CNPJ_OUTRO_FIX = '12345678000199'

function procMdfeXml(ch: string): string {
  return `<?xml version="1.0"?><mdfeProc xmlns="http://www.portalfiscal.inf.br/mdfe" versao="3.00"><MDFe><infMDFe Id="MDFe${ch}" versao="3.00"><ide><mod>58</mod><serie>1</serie><nMDF>88</nMDF><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_B}</CNPJ><xNome>BETA TRANSPORTES LTDA</xNome></emit><autXML>${CNPJ_A}</autXML><tot><vCarga>7000.00</vCarga></tot></infMDFe></MDFe></mdfeProc>`
}

describe('DF-e Worker — multi-serviço CT-e/MDF-e', () => {
  it('nativo por padrão: defaults ligados e settings legado (sem as chaves) herdam ligado', () => {
    expect(DEFAULT_SETTINGS.dfeCteEnabled).toBe(true)
    expect(DEFAULT_SETTINGS.dfeMdfeEnabled).toBe(true)
    const legacy = coerceSettings({ dfeModuleEnabled: true })
    expect(legacy.dfeCteEnabled).toBe(true)
    expect(legacy.dfeMdfeEnabled).toBe(true)
    // kill-switch explícito continua respeitado
    const off = coerceSettings({ dfeModuleEnabled: true, dfeCteEnabled: false })
    expect(off.dfeCteEnabled).toBe(false)
    expect(off.dfeMdfeEnabled).toBe(true)
  })
  it('flags desligadas: sweep chama SOMENTE o serviço NF-e (zero CT-e/MDF-e)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-wk-off-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const urls: string[] = []
      const fetchImpl = (async (url: unknown) => {
        urls.push(String(url))
        return new Response(RESP_137)
      }) as typeof fetch
      const res = await runDfeIntegritySweep({
        db,
        getSettings: () =>
          ({ dfeModuleEnabled: true, dfeCteEnabled: false, dfeMdfeEnabled: false }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        sefazPacingMs: 0,
        resolveTransport: () => ({ fetchImpl }),
      })
      expect(res.ok).toBe(true)
      expect(urls.length).toBeGreaterThan(0)
      expect(urls.every((u) => u.includes('nfe.fazenda.gov.br'))).toBe(true)
      expect(urls.some((u) => u.includes('cte.fazenda') || u.includes('mdfe.svrs'))).toBe(false)
      expect(serviceNsuRepo.listAll(db)).toHaveLength(0)
      void a
    } finally {
      close()
    }
  }, 60_000)

  it('flag CT-e ligada: sweep coleta procCTe (57) e avança só o NSU do CT-e', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-wk-cte-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('57', CNPJ_TRANS, 321)
      const b64 = gzipSync(Buffer.from(procCteXml(ch), 'utf8')).toString('base64')
      const fetchImpl = (async (url: unknown) => {
        if (String(url).includes('CTeDistribuicaoDFe')) {
          return new Response(
            `<retDistDFeInt><cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><loteDistDFeInt><docZip schema="procCTe_v4.00.xsd" NSU="000000000000010">${b64}</docZip></loteDistDFeInt></retDistDFeInt>`,
          )
        }
        return new Response(RESP_137)
      }) as typeof fetch
      const res = await runDfeIntegritySweep({
        db,
        getSettings: () =>
          ({ dfeModuleEnabled: true, dfeCteEnabled: true, dfeMdfeEnabled: false }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        sefazPacingMs: 0,
        resolveTransport: () => ({ fetchImpl }),
      })
      expect(res.documentsCollectedCte).toBe(1)
      expect(docRepo.listAllOrFiltered(db, { modelo: '57' })).toHaveLength(1)
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'cte', 'producao')?.ultNsu).toBe(
        '000000000000010',
      )
      // NF-e: respondeu 137 com ult 0 — cursor próprio, sem contaminação do CT-e
      expect(nsuRepo.get(db, a.id, CNPJ_A)?.ultNsu ?? '000000000000000').toBe('000000000000000')
    } finally {
      close()
    }
  }, 60_000)

  it('ownership: MDF-e com consulta_cnpj da empresa é movido para o emitente cadastrado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-wk-own-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const b = createClient(db, { name: 'BETA TRANSPORTES LTDA', document: CNPJ_B, type: 'PJ' })
      const ch = chave('58', CNPJ_B, 88)
      const xml = procMdfeXml(ch)
      const stored = await saveRawXml(dir, a.id, ch, xml)
      docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: ch,
        modelo: '58',
        tipo: 'MDF-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_B,
        emitenteNome: 'BETA TRANSPORTES LTDA',
        consultaCnpj: CNPJ_A,
        numero: '88',
        serie: '1',
        valorTotal: '7000.00',
        dataEmissao: '2026-11-20T10:00:00-03:00',
        xmlPath: stored.relativePath,
        xmlHash: stored.hash,
      })
      await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
        sefazPacingMs: 0,
      })
      expect(docRepo.listAllOrFiltered(db, { companyId: a.id, modelo: '58' })).toHaveLength(0)
      expect(docRepo.listAllOrFiltered(db, { companyId: b.id, modelo: '58' })).toHaveLength(1)
    } finally {
      close()
    }
  }, 60_000)

  it('migration v33: reabrir o banco preserva doc 55 e NSU NF-e (idempotente)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-mig33-'))
    const dbPath = path.join(dir, 'test.db')
    const ch55 = chave('55', CNPJ_TRANS, 101)
    {
      const { db, close } = createDatabase(dbPath)
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      nsuRepo.upsert(db, a.id, CNPJ_A, { ultNsu: '000000000000050', status: 'idle' })
      docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: ch55,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_TRANS,
        destinatarioCnpj: CNPJ_A,
        numero: '101',
      })
      close()
    }
    for (let i = 0; i < 2; i++) {
      const { db, close } = createDatabase(dbPath)
      try {
        const all = docRepo.listAllOrFiltered(db, {})
        expect(all).toHaveLength(1)
        expect(all[0]?.modelo).toBe('55')
        expect(all[0]?.chaveAcesso).toBe(ch55)
        expect(serviceNsuRepo.listAll(db)).toHaveLength(0)
        const aId = all[0]!.companyId
        expect(nsuRepo.get(db, aId, CNPJ_A)?.ultNsu).toBe('000000000000050')
      } finally {
        close()
      }
    }
  })
})
