import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificateClients, certificates } from '../../electron/main/db/schema'
import { syncCompany } from '../../electron/main/dfe/dfe-sync'
import { listDfeCertificateCandidates } from '../../electron/main/dfe/dfe-transport'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

/**
 * Isolamento por empresa: o certificado consulta, mas a nota é da empresa dona
 * de um polo real. autXML e raiz-8 sem vínculo explícito não dão posse.
 */

const ALPHA = '11222333000181'
const BETA = '12345678000195'
const FILIAL_ALPHA = '11222333000262'
const EXT = '99887766000155'
const TERC = '44555666000177'

const pad = (n: number) => String(n).padStart(15, '0')

function chave55(emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  const chave = chaveComDv(`35` + `2601` + emitenteCnpj + `55` + `001` + nn + `1` + `00000001`)
  expect(chave).toHaveLength(44)
  return chave
}

function procNFeXml(
  numero: number,
  emitenteCnpj: string,
  emitenteNome: string,
  destDoc: string,
  destNome: string,
  extraInfNFe = '',
) {
  const chave = chave55(emitenteCnpj, numero)
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe xmlns="http://www.portalfiscal.inf.br/nfe">` +
    `<infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>35</cUF><natOp>VENDA</natOp><mod>55</mod><serie>1</serie><nNF>${numero}</nNF>` +
    `<dhEmi>2026-11-20T10:00:00-03:00</dhEmi><tpNF>1</tpNF></ide>` +
    `<emit><CNPJ>${emitenteCnpj}</CNPJ><xNome>${emitenteNome}</xNome></emit>` +
    `<dest><CNPJ>${destDoc}</CNPJ><xNome>${destNome}</xNome></dest>` +
    `${extraInfNFe}` +
    `<total><ICMSTot><vProd>100.00</vProd><vNF>100.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe versao="4.00"><infProt><chNFe>${chave}</chNFe>` +
    `<dhRecbto>2026-11-20T10:31:00-03:00</dhRecbto><nProt>135260000000001</nProt>` +
    `<cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>` +
    `</nfeProc>`
  return {
    chave,
    xml: assinarElementoDfe(xml, { material: materialAssinatura(emitenteCnpj) }),
  }
}

function singleBatchFetch(xml: string, schema = 'procNFe_v4.00') {
  const docs = `<docZip schema="${schema}" NSU="${pad(1)}">${gzipSync(
    Buffer.from(xml, 'utf8'),
  ).toString('base64')}</docZip>`
  const body = `<cStat>138</cStat><ultNSU>${pad(1)}</ultNSU><maxNSU>${pad(1)}</maxNSU>${docs}`
  return (async () => new Response(body)) as typeof fetch
}

const noSleep = async () => {}

describe('isolamento DF-e por empresa', () => {
  it('nota de BETA recebida pelo certificado de ALPHA (autXML) é arquivada em BETA', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-isol-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      const beta = createClient(db, { name: 'BETA LTDA', document: BETA, type: 'PJ' })
      const nota = procNFeXml(
        601,
        BETA,
        'BETA EMISSORA LTDA',
        EXT,
        'TERCEIRO DESTINATARIO',
        `<autXML><CNPJ>${ALPHA}</CNPJ></autXML>`,
      )
      const res = await syncCompany(
        db,
        alpha.id,
        ALPHA,
        'homologacao',
        singleBatchFetch(nota.xml),
        dir,
        { sleep: noSleep, intervalMs: 0 },
      )
      expect(res.qtdDocumentos).toBe(1)
      expect(docRepo.listAllOrFiltered(db, { companyId: alpha.id })).toHaveLength(0)
      const betaDocs = docRepo.listAllOrFiltered(db, { companyId: beta.id })
      expect(betaDocs).toHaveLength(1)
      expect(betaDocs[0]?.chaveAcesso).toBe(nota.chave)
      // proveniência preservada: foi o certificado da ALPHA que consultou
      expect(betaDocs[0]?.consultaCnpj).toBe(ALPHA)
    } finally {
      close()
    }
  })

  it('autXML não arquiva nota de terceiro não cadastrado em quem consultou (quarentena)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-isol-q-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      const nota = procNFeXml(
        602,
        EXT,
        'EXTERNO EMISSOR',
        TERC,
        'TERCEIRO DESTINATARIO',
        `<autXML><CNPJ>${ALPHA}</CNPJ></autXML>`,
      )
      const res = await syncCompany(
        db,
        alpha.id,
        ALPHA,
        'homologacao',
        singleBatchFetch(nota.xml),
        dir,
        { sleep: noSleep, intervalMs: 0 },
      )
      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(docRepo.listAllOrFiltered(db, {})).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('certificado de filial só é candidato com vínculo explícito; vínculo de outra raiz não vale', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-isol-cert-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      const now = new Date()
      const validFrom = '2025-01-01T00:00:00.000Z'
      const validTo = '2030-01-01T00:00:00.000Z'
      const insertCert = (id: string, cnpj: string, tp: string) => {
        db.insert(certificates)
          .values({
            id,
            label: `CERT ${id}`,
            holderName: `EMPRESA ${cnpj}`,
            document: cnpj,
            documentType: 'CNPJ',
            subjectDn: `CN=EMPRESA ${cnpj}`,
            issuerDn: 'CN=AC TESTE',
            serialHex: id,
            thumbprintSha1: `${id}-sha1`,
            thumbprintSha256: `${id}-sha256`,
            validFrom,
            validTo,
            source: 'windows',
            installed: false,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          })
          .run()
        if (tp) {
          db.insert(certificateClients)
            .values({
              certificateId: id,
              clientId: alpha.id,
              consentAt: now.toISOString(),
              createdAt: now.toISOString(),
            })
            .run()
        }
      }
      insertCert('cert-filial', FILIAL_ALPHA, '')
      insertCert('cert-outra-raiz', '33445566000186', '')
      // Sem vínculo: nem a filial (mesma raiz) nem a outra empresa entram.
      expect(listDfeCertificateCandidates(db, alpha.id).map((c) => c.id)).toEqual([])

      db.insert(certificateClients)
        .values({
          certificateId: 'cert-filial',
          clientId: alpha.id,
          consentAt: now.toISOString(),
          createdAt: now.toISOString(),
        })
        .run()
      db.insert(certificateClients)
        .values({
          certificateId: 'cert-outra-raiz',
          clientId: alpha.id,
          consentAt: now.toISOString(),
          createdAt: now.toISOString(),
        })
        .run()
      // Com vínculo: só a matriz/filial (mesma raiz) é autorizada.
      expect(listDfeCertificateCandidates(db, alpha.id).map((c) => c.id)).toEqual(['cert-filial'])
    } finally {
      close()
    }
  })
})
