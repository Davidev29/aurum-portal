import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncAllCompanies, syncCompany } from '../../electron/main/dfe/dfe-sync'
import { runDfeIntegritySweep } from '../../electron/main/dfe/dfe-integrity-worker'
import { saveRawXml } from '../../electron/main/dfe/dfe-storage'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const CNPJ_A = '11222333000181'
const CNPJ_B = '12345678000195'
const CNPJ_X = '12345678000199'

function chave(modelo: string, emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  return chaveComDv(`35` + `2601` + emitenteCnpj + modelo + `001` + nn + `1` + `00000001`)
}

describe('DF-e — modelos, multi-empresa e filtros', () => {
  it('lista por modelo (inclusive alias e modelo gravado vazio) e filtra por CNPJ mascarado', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-modelos-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const b = createClient(db, { name: 'BETA S/A', document: CNPJ_B, type: 'PJ' })

      const k55 = chave('55', CNPJ_X, 101)
      const k65 = chave('65', CNPJ_A, 102)
      const k57 = chave('57', '22334455000166', 103)
      const k67 = chave('67', '22334455000166', 104)
      const k58 = chave('58', CNPJ_B, 105)

      const base = { status: 'COMPLETO', dataEmissao: '2026-11-20T10:00:00-03:00' }
      docRepo.upsert(db, {
        ...base,
        companyId: a.id,
        chaveAcesso: k55,
        modelo: '55',
        tipo: 'NF-e',
        emitenteCnpj: CNPJ_X,
        emitenteNome: 'FORNECEDOR X',
        destinatarioCnpj: CNPJ_A,
        destinatarioNome: 'ALPHA LTDA',
        numero: '101',
      })
      docRepo.upsert(db, {
        ...base,
        companyId: a.id,
        chaveAcesso: k65,
        modelo: '65',
        tipo: 'NFC-e',
        emitenteCnpj: CNPJ_A,
        emitenteNome: 'ALPHA LTDA',
        destinatarioCnpj: '44555666000177',
        destinatarioNome: 'CONSUMIDOR FINAL',
        numero: '102',
      })
      docRepo.upsert(db, {
        ...base,
        companyId: b.id,
        chaveAcesso: k57,
        modelo: '57',
        tipo: 'CT-e',
        emitenteCnpj: '22334455000166',
        emitenteNome: 'TRANSPORTADORA',
        destinatarioCnpj: CNPJ_B,
        destinatarioNome: 'BETA S/A',
        numero: '103',
      })
      // Modelo gravado vazio: a aba 67 deve encontrar pela chave (derivação)
      docRepo.upsert(db, {
        ...base,
        companyId: b.id,
        chaveAcesso: k67,
        modelo: '',
        tipo: 'CT-e OS',
        emitenteCnpj: '22334455000166',
        emitenteNome: 'TRANSPORTADORA',
        destinatarioCnpj: CNPJ_B,
        destinatarioNome: 'BETA S/A',
        numero: '104',
      })
      docRepo.upsert(db, {
        ...base,
        companyId: b.id,
        chaveAcesso: k58,
        modelo: '58',
        tipo: 'MDF-e',
        emitenteCnpj: CNPJ_B,
        emitenteNome: 'BETA S/A',
        destinatarioCnpj: '44555666000177',
        destinatarioNome: 'DESTINO MDFE',
        numero: '105',
      })

      expect(docRepo.listAllOrFiltered(db, {})).toHaveLength(5)
      expect(docRepo.listAllOrFiltered(db, { modelo: '55' }).map((d) => d.chaveAcesso)).toEqual([
        k55,
      ])
      expect(docRepo.listAllOrFiltered(db, { modelo: 'nfe' })).toHaveLength(1)
      expect(docRepo.listAllOrFiltered(db, { modelo: 'NF-e' })).toHaveLength(1)
      expect(docRepo.listAllOrFiltered(db, { modelo: '65' })).toHaveLength(1)
      expect(docRepo.listAllOrFiltered(db, { modelo: '67' }).map((d) => d.chaveAcesso)).toEqual([
        k67,
      ])
      expect(docRepo.listAllOrFiltered(db, { modelo: '58' })).toHaveLength(1)
      expect(docRepo.listByCompanyAndModelo(db, b.id, 'cte')).toHaveLength(1)
      expect(docRepo.listByCompanyAndModelo(db, b.id, '67')).toHaveLength(1)

      // CNPJ mascarado do cliente A: casa como destinatário (55), emitente (65) e empresa consultada
      const byMasked = docRepo.listAllOrFiltered(db, { search: '11.222.333/0001-81' })
      expect(new Set(byMasked.map((d) => d.chaveAcesso))).toEqual(new Set([k55, k65]))

      const byCompanyName = docRepo.listAllOrFiltered(db, { search: 'BETA' })
      expect(byCompanyName).toHaveLength(3)
    } finally {
      close()
    }
  })

  it('syncAllCompanies coleta nas DUAS empresas e lista por modelo', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-multi2-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const b = createClient(db, { name: 'BETA S/A', document: CNPJ_B, type: 'PJ' })
      const ch = chave('55', CNPJ_X, 201)
      const xml = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${ch}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>201</nNF><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_X}</CNPJ><xNome>FORN X</xNome></emit></infNFe></NFe></nfeProc>`
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        const consulted = body.match(/<CNPJ>(\d{14})<\/CNPJ>/)?.[1] ?? CNPJ_X
        const xmlDyn = xml.replace('<CNPJ>12345678000199</CNPJ>', `<CNPJ>${consulted}</CNPJ>`)
        const assinado = assinarElementoDfe(xmlDyn, { material: materialAssinatura(CNPJ_X) })
        const b64 = Buffer.from(assinado, 'utf8').toString('base64')
        return new Response(
          `<cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><docZip schema="procNFe_v4.00.xsd" NSU="000000000000010">${b64}</docZip>`,
        )
      }) as typeof fetch

      const result = await syncAllCompanies(db, null, {
        rootPath: dir,
        fetchImpl,
        now: () => Date.parse('2026-11-28T14:00:00.000Z'),
        sleep: async () => {},
        intervalMs: 0,
        companyDelayMs: 0,
      })
      expect(result.totalCompanies).toBe(2)
      expect(result.processedCompanies).toBe(2)
      const all = docRepo.listAllOrFiltered(db, {})
      expect(all).toHaveLength(2)
      expect(new Set(all.map((d) => d.companyId))).toEqual(new Set([a.id, b.id]))
      expect(docRepo.listAllOrFiltered(db, { modelo: '55' })).toHaveLength(2)
      expect(docRepo.listByCompanyAndModelo(db, a.id, '55')).toHaveLength(1)
      expect(docRepo.listByCompanyAndModelo(db, b.id, '55')).toHaveLength(1)

      // Arquivamento automático nas pastas do cliente: XML (xmlPath real) + PDF irmão
      for (const d of all) {
        expect(d.xmlPath).toBeTruthy()
        expect(existsSync(path.join(dir, d.xmlPath!))).toBe(true)
        const pdfPath = path.join(
          path.dirname(path.dirname(path.join(dir, d.xmlPath!))),
          'PDF',
          path.basename(d.xmlPath!).replace(/\.xml$/i, '.pdf'),
        )
        expect(existsSync(pdfPath)).toBe(true)
        expect(d.xmlPath).toContain('DEPARTAMENTOS')
        expect(d.xmlPath).toContain('FISCAL')
      }
    } finally {
      close()
    }
  })

  it('captura resumo CT-e OS (67) com schema resCTeOS', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-cteos-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('67', '22334455000166', 301)
      const xml = `<?xml version="1.0"?><resCTeOS xmlns="http://www.portalfiscal.inf.br/cte" versao="1.00"><chCTeOS>${ch}</chCTeOS><CNPJ>22334455000166</CNPJ><xNome>TRANSPORTADORA OS</xNome><dhEmi>2026-11-21T09:00:00-03:00</dhEmi><vTPrest>500.00</vTPrest><cSitCTeOS>1</cSitCTeOS></resCTeOS>`
      const b64 = Buffer.from(xml, 'utf8').toString('base64')
      const fetchImpl = (async () =>
        new Response(
          `<cStat>138</cStat><ultNSU>000000000000020</ultNSU><maxNSU>000000000000020</maxNSU><docZip schema="resCTeOS_v1.00.xsd" NSU="000000000000020">${b64}</docZip>`,
        )) as typeof fetch

      const res = await syncCompany(db, a.id, CNPJ_A, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        intervalMs: 0,
      })
      expect(res.qtdDocumentos).toBe(1)
      const docs67 = docRepo.listAllOrFiltered(db, { modelo: '67' })
      expect(docs67).toHaveLength(1)
      expect(docs67[0]?.chaveAcesso).toBe(ch)
      expect(docs67[0]?.modelo).toBe('67')
    } finally {
      close()
    }
  })

  it('cStat de rejeição (472) é erro: não avança NSU e não conta como sucesso', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-472-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const fetchImpl = (async () =>
        new Response(
          '<cStat>472</cStat><xMotivo>Rejeicao: certificado divergente do CNPJ consultado</xMotivo>',
        )) as typeof fetch
      const res = await syncCompany(db, a.id, CNPJ_A, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        intervalMs: 0,
      })
      expect(res.cStat).toBe('472')
      expect(res.erro).toContain('472')
      expect(res.qtdDocumentos).toBe(0)
      const docs = docRepo.listAllOrFiltered(db, { companyId: a.id })
      expect(docs).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('guarda de atribuição: documento completo de outro CNPJ não é arquivado na empresa consultada', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-guard-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('55', CNPJ_B, 401)
      const xml = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${ch}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>401</nNF><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_B}</CNPJ><xNome>RR TESTE LTDA</xNome></emit><dest><CNPJ>12345678000199</CNPJ><xNome>TERCEIRO LTDA</xNome></dest></infNFe></NFe></nfeProc>`
      const b64 = Buffer.from(xml, 'utf8').toString('base64')
      const fetchImpl = (async () =>
        new Response(
          `<cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><docZip schema="procNFe_v4.00.xsd" NSU="000000000000010">${b64}</docZip>`,
        )) as typeof fetch
      const res = await syncCompany(db, a.id, CNPJ_A, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        intervalMs: 0,
      })
      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(docRepo.listAllOrFiltered(db, { companyId: a.id })).toHaveLength(0)
      // Quarentena com raw preservado: o NSU avança sem arquivar o documento alheio.
      expect(nsuRepo.get(db, a.id, CNPJ_A)?.ultNsu).toBe('000000000000010')
    } finally {
      close()
    }
  })

  it('worker reconcilia propriedade: documento da RR arquivado na SIGMA vai para a RR e NSU da SIGMA é resetado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-owner-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const sigma = createClient(db, { name: 'SIGMA TESTE LTDA', document: CNPJ_A, type: 'PJ' })
      const rr = createClient(db, { name: 'RR TESTE LTDA', document: CNPJ_B, type: 'PJ' })
      const ch = chave('55', CNPJ_B, 402)
      const xml = `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe${ch}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>402</nNF><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_B}</CNPJ><xNome>RR TESTE LTDA</xNome></emit><dest><CNPJ>12345678000199</CNPJ><xNome>TERCEIRO LTDA</xNome></dest></infNFe></NFe></nfeProc>`
      const stored = await saveRawXml(dir, sigma.id, ch, xml)
      const doc = docRepo.upsert(db, {
        companyId: sigma.id,
        chaveAcesso: ch,
        modelo: '55',
        tipo: 'NF-e',
        nsu: '000000000000010',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_B,
        emitenteNome: 'RR TESTE LTDA',
        destinatarioCnpj: '12345678000199',
        destinatarioNome: 'TERCEIRO LTDA',
        numero: '402',
        serie: '1',
        valorTotal: '100.00',
        dataEmissao: '2026-11-20T10:00:00-03:00',
        xmlPath: stored.relativePath,
        xmlHash: stored.hash,
      })
      nsuRepo.upsert(db, sigma.id, CNPJ_A, { ultNsu: '000000000001479', status: 'idle' })

      const sweep = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        enableAutoSync: false,
        enableAutoCiencia: false,
        sefazPacingMs: 0,
      })
      expect(sweep.ownershipRepaired).toBeGreaterThanOrEqual(1)
      expect(docRepo.listAllOrFiltered(db, { companyId: sigma.id })).toHaveLength(0)
      const rrDocs = docRepo.listAllOrFiltered(db, { companyId: rr.id })
      expect(rrDocs).toHaveLength(1)
      expect(rrDocs[0]?.chaveAcesso).toBe(ch)
      expect(rrDocs[0]?.xmlPath).toContain('RR TESTE LTDA')
      expect(existsSync(path.join(dir, rrDocs[0]!.xmlPath!))).toBe(true)
      // Arquivo legado na pasta errada foi removido
      expect(existsSync(path.join(dir, 'dfe', sigma.id, `${ch}.xml`))).toBe(false)
      // NSU da SIGMA resetado (ficou sem documentos)
      expect(nsuRepo.get(db, sigma.id, CNPJ_A)?.ultNsu).toBe('000000000000000')
      void doc
    } finally {
      close()
    }
  })
})
