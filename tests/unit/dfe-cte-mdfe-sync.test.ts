import { gzipSync } from 'node:zlib'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncServiceCompany } from '../../electron/main/dfe/dfe-sync-servico'
import { processarCiencia } from '../../electron/main/dfe/dfe-manifestacao-job'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import * as serviceNsuRepo from '../../electron/main/dfe/repositories/dfe-service-nsu-control'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const CNPJ_A = '11222333000181' // consultado (tomador/autXML)
const CNPJ_TRANS = '22334455000166' // transportadora
const CNPJ_OUTRO = '12345678000199'

function chave(modelo: string, emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  return chaveComDv(`35` + `2601` + emitenteCnpj + modelo + `001` + nn + `1` + `00000001`)
}

function procCteXml(ch: string, tomador: string): string {
  return `<?xml version="1.0"?><cteProc xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00"><CTe><infCTe Id="CTe${ch}" versao="4.00"><ide><cUF>35</cUF><mod>57</mod><serie>1</serie><nCT>123</nCT><dhEmi>2026-11-20T10:00:00-03:00</dhEmi><tpCTe>1</tpCTe></ide><emit><CNPJ>${CNPJ_TRANS}</CNPJ><xNome>TRANS LTDA</xNome></emit><rem><CNPJ>${CNPJ_OUTRO}</CNPJ><xNome>REMETENTE LTDA</xNome></rem><dest><CNPJ>${CNPJ_OUTRO}</CNPJ><xNome>DESTINATARIO LTDA</xNome></dest><toma4><toma>3</toma><CNPJ>${tomador}</CNPJ><xNome>TOMADOR LTDA</xNome></toma4><infCTeNorm><infModal><vTPrest>850.50</vTPrest></infModal></infCTeNorm></infCTe></CTe><protCTe versao="4.00"><infProt><chCTe>${ch}</chCTe><cStat>100</cStat></infProt></protCTe></cteProc>`
}

function procMdfeXml(ch: string, autXml: string): string {
  return `<?xml version="1.0"?><mdfeProc xmlns="http://www.portalfiscal.inf.br/mdfe" versao="3.00"><MDFe><infMDFe Id="MDFe${ch}" versao="3.00"><ide><mod>58</mod><serie>1</serie><nMDF>77</nMDF><dhEmi>2026-11-20T10:00:00-03:00</dhEmi></ide><emit><CNPJ>${CNPJ_TRANS}</CNPJ><xNome>TRANS MDFE LTDA</xNome></emit><autXML>${autXml}</autXML><tot><vCarga>9000.00</vCarga></tot></infMDFe></MDFe><protMDFe versao="3.00"><infProt><chMDFe>${ch}</chMDFe><cStat>100</cStat></infProt></protMDFe></mdfeProc>`
}

function fetchReturning(xml: string, schema: string, extraDocs = ''): typeof fetch {
  const b64 = gzipSync(Buffer.from(xml, 'utf8')).toString('base64')
  return (async () =>
    new Response(
      `<retDistDFeInt><cStat>138</cStat><ultNSU>000000000000010</ultNSU><maxNSU>000000000000010</maxNSU><loteDistDFeInt><docZip schema="${schema}" NSU="000000000000010">${b64}</docZip>${extraDocs}</loteDistDFeInt></retDistDFeInt>`,
    )) as typeof fetch
}

function fetchCstat(cStat: string): typeof fetch {
  return (async () =>
    new Response(
      `<retDistDFeInt><cStat>${cStat}</cStat><xMotivo>motivo ${cStat}</xMotivo><ultNSU>000000000000000</ultNSU><maxNSU>000000000000000</maxNSU></retDistDFeInt>`,
    )) as typeof fetch
}

const opts = { sleep: async () => {}, intervalMs: 0 }

describe('DF-e serviços — sync CT-e/MDF-e', () => {
  it('procCTe com tomador=consultado: salva COMPLETO 57, NSU cte avança, NSF/NF-e intacto', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-cte-sync-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      nsuRepo.upsert(db, a.id, CNPJ_A, { ultNsu: '000000000000050', status: 'idle' })
      const ch = chave('57', CNPJ_TRANS, 123)
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'cte',
        'producao',
        fetchReturning(procCteXml(ch, CNPJ_A), 'procCTe_v4.00.xsd'),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(1)
      expect(res.erro).toBeUndefined()
      const docs = docRepo.listAllOrFiltered(db, { modelo: '57' })
      expect(docs).toHaveLength(1)
      expect(docs[0]?.status).toBe('COMPLETO')
      expect(docs[0]?.tomadorCnpj).toBe(CNPJ_A)
      expect(docs[0]?.remetenteCnpj).toBe(CNPJ_OUTRO)
      expect(docs[0]?.consultaCnpj).toBe(CNPJ_A)
      expect(docs[0]?.valorTotal).toBe('850.50')
      expect(docs[0]?.xmlPath).toContain('CT-e 57')
      expect(existsSync(path.join(dir, docs[0]!.xmlPath!))).toBe(true)
      // PDF DACTE irmão
      const pdfPath = path.join(
        path.dirname(path.dirname(path.join(dir, docs[0]!.xmlPath!))),
        'PDF',
        path.basename(docs[0]!.xmlPath!).replace(/\.xml$/i, '.pdf'),
      )
      expect(existsSync(pdfPath)).toBe(true)
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'cte', 'producao')?.ultNsu).toBe(
        '000000000000010',
      )
      // cursor da NF-e intocado
      expect(nsuRepo.get(db, a.id, CNPJ_A)?.ultNsu).toBe('000000000000050')
    } finally {
      close()
    }
  })

  it('procMDFe com autXML=consultado: autXML não dá posse ⇒ quarentena, nada arquivado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-mdfe-sync-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('58', CNPJ_TRANS, 77)
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'mdfe',
        'producao',
        fetchReturning(procMdfeXml(ch, CNPJ_A), 'procMDFe_v3.00.xsd'),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(res.erro).toBeUndefined()
      expect(docRepo.listAllOrFiltered(db, { modelo: '58' })).toHaveLength(0)
      const quar = inboxRepo.listQuarantined(db, {})
      expect(quar).toHaveLength(1)
      expect(quar[0]?.reasonCode).toBe('attribution_mismatch')
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'mdfe', 'producao')?.ultNsu).toBe(
        '000000000000010',
      )
    } finally {
      close()
    }
  })

  it('MDF-e de terceiro sem autXML: quarantine preserva raw, NSU avança, nada vira documento', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-mdfe-deny-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('58', CNPJ_TRANS, 78)
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'mdfe',
        'producao',
        fetchReturning(procMdfeXml(ch, CNPJ_OUTRO), 'procMDFe_v3.00.xsd'),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(res.erro).toBeUndefined()
      expect(docRepo.listAllOrFiltered(db, {})).toHaveLength(0)
      const quar = inboxRepo.listQuarantined(db, {})
      expect(quar).toHaveLength(1)
      expect(quar[0]?.reasonCode).toBe('attribution_mismatch')
      const ctrl = serviceNsuRepo.get(db, a.id, CNPJ_A, 'mdfe', 'producao')
      expect(ctrl?.ultNsu).toBe('000000000000010')
      expect(ctrl?.status).toBe('idle')
    } finally {
      close()
    }
  })

  it('CT-e 656 e MDF-e 678: backoff só no serviço; NF-e e outro serviço intactos', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-svc-656-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      nsuRepo.upsert(db, a.id, CNPJ_A, { ultNsu: '000000000000050', status: 'idle' })
      const r1 = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'cte',
        'producao',
        fetchCstat('656'),
        dir,
        opts,
      )
      expect(r1.cStat).toBe('656')
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'cte', 'producao')?.status).toBe('backoff')
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'mdfe', 'producao')?.status ?? 'idle').toBe(
        'idle',
      )

      const r2 = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'mdfe',
        'producao',
        fetchCstat('678'),
        dir,
        opts,
      )
      expect(r2.cStat).toBe('678')
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'mdfe', 'producao')?.status).toBe('backoff')

      const nfe = nsuRepo.get(db, a.id, CNPJ_A)
      expect(nfe?.ultNsu).toBe('000000000000050')
      expect(nfe?.status).toBe('idle')
    } finally {
      close()
    }
  })

  it('schema desconhecido no lote: quarentena preserva raw e NSU avança', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-svc-unk-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'cte',
        'producao',
        fetchReturning('<foo/>', 'procXyz_v1.00.xsd'),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(res.erro).toBeUndefined()
      expect(inboxRepo.listQuarantined(db, {})).toHaveLength(1)
      expect(serviceNsuRepo.get(db, a.id, CNPJ_A, 'cte', 'producao')?.ultNsu).toBe(
        '000000000000010',
      )
    } finally {
      close()
    }
  })

  it('evento de cancelamento CT-e (110111) assinado marca o documento CANCELADO e conta como evento', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-cte-ev-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('57', CNPJ_TRANS, 124)
      const evXml = `<?xml version="1.0"?><procEventoCTe xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00"><eventoCTe versao="4.00"><infEvento Id="ID110111${ch}01"><cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${CNPJ_TRANS}</CNPJ><chCTe>${ch}</chCTe><dhEvento>2026-11-21T10:00:00-03:00</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>4.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento></detEvento></infEvento></eventoCTe><retEventoCTe versao="4.00"><infEvento Id="ID110111${ch}01"><tpAmb>1</tpAmb><chCTe>${ch}</chCTe><tpEvento>110111</tpEvento><cStat>155</cStat><xMotivo>Cancelamento homologado</xMotivo></infEvento></retEventoCTe></procEventoCTe>`
      const evAssinado = assinarElementoDfe(evXml, {
        material: materialAssinatura(CNPJ_TRANS),
        elemento: 'infEvento',
      })
      const evB64 = gzipSync(Buffer.from(evAssinado, 'utf8')).toString('base64')
      const extra = `<docZip schema="procEventoCTe_v4.00.xsd" NSU="000000000000010">${evB64}</docZip>`
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'cte',
        'producao',
        fetchReturning(procCteXml(ch, CNPJ_A), 'procCTe_v4.00.xsd', extra),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(1)
      expect(res.qtdEventos).toBe(1)
      const docs = docRepo.listAllOrFiltered(db, { modelo: '57' })
      expect(docs[0]?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })

  it('evento CT-e SEM assinatura vai para quarentena (nunca aplica cancelamento)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-cte-ev-sem-assinatura-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const ch = chave('57', CNPJ_TRANS, 125)
      const evXml = `<?xml version="1.0"?><procEventoCTe xmlns="http://www.portalfiscal.inf.br/cte" versao="4.00"><eventoCTe versao="4.00"><infEvento Id="ID110111${ch}01"><cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${CNPJ_TRANS}</CNPJ><chCTe>${ch}</chCTe><dhEvento>2026-11-21T10:00:00-03:00</dhEvento><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>4.00</verEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento></detEvento></infEvento></eventoCTe></procEventoCTe>`
      const evB64 = gzipSync(Buffer.from(evXml, 'utf8')).toString('base64')
      const extra = `<docZip schema="procEventoCTe_v4.00.xsd" NSU="000000000000010">${evB64}</docZip>`
      const res = await syncServiceCompany(
        db,
        a.id,
        CNPJ_A,
        'cte',
        'producao',
        fetchReturning(procCteXml(ch, CNPJ_A), 'procCTe_v4.00.xsd', extra),
        dir,
        opts,
      )
      expect(res.qtdDocumentos).toBe(1)
      expect(res.qtdEventos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      const docs = docRepo.listAllOrFiltered(db, { modelo: '57' })
      expect(docs[0]?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  it('ciência automática: só NF-e 55 é manifestada (57/67/58 RESUMO ignorados)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-ciencia-filtro-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const base = { status: 'RESUMO', companyId: a.id }
      docRepo.upsert(db, {
        ...base,
        chaveAcesso: chave('55', CNPJ_TRANS, 201),
        modelo: '55',
        tipo: 'NF-e',
        destinatarioCnpj: CNPJ_A,
      })
      docRepo.upsert(db, {
        ...base,
        chaveAcesso: chave('57', CNPJ_TRANS, 202),
        modelo: '57',
        tipo: 'CT-e',
        tomadorCnpj: CNPJ_A,
      })
      docRepo.upsert(db, {
        ...base,
        chaveAcesso: chave('58', CNPJ_TRANS, 203),
        modelo: '58',
        tipo: 'MDF-e',
        emitenteCnpj: CNPJ_TRANS,
      })

      let calls = 0
      const fetchImpl = (async () => {
        calls++
        return new Response(
          '<retEvento><cStat>128</cStat><infEvento><cStat>135</cStat><xMotivo>registrado</xMotivo></infEvento></retEvento>',
        )
      }) as typeof fetch

      const count = await processarCiencia(db, a.id, CNPJ_A, 'producao', { fetchImpl })
      expect(count).toBe(1)
      expect(calls).toBe(1)
      const docs57 = docRepo.listAllOrFiltered(db, { modelo: '57' })
      expect(docs57[0]?.status).toBe('RESUMO')
    } finally {
      close()
    }
  })
})
