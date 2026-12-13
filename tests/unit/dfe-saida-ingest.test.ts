import { existsSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { ingestEmittedBatch } from '../../electron/main/dfe/dfe-saida-ingest'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'

/**
 * Ingestão de NF-e emitidas (SAÍDA): a distribuição nacional nunca entrega a
 * NF-e ao emitente (NT 2014.002) — estes XMLs vêm do portal SEFAZ/DT-e.
 */

const ALPHA = '11222333000181'
const FILIAL_ALPHA = '11222333000262'
const EXTERNO = '99887766000155'
const CLIENTE = '44555666000177'
const CPF_TITULAR = '01035637332'

function chave55(emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  const chave = `35` + `2612` + emitenteCnpj + `55` + `001` + nn + `1` + `00000001` + `0`
  expect(chave).toHaveLength(44)
  return chave
}

function procNFeXml(numero: number, emitenteCnpj: string, emitenteNome: string) {
  const chave = chave55(emitenteCnpj, numero)
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe xmlns="http://www.portalfiscal.inf.br/nfe">` +
    `<infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>35</cUF><cMunFG>3550308</cMunFG><natOp>VENDA</natOp><mod>55</mod><serie>2</serie><nNF>${numero}</nNF>` +
    `<dhEmi>2026-12-01T10:00:00-03:00</dhEmi><tpNF>1</tpNF></ide>` +
    `<emit><CNPJ>${emitenteCnpj}</CNPJ><xNome>${emitenteNome}</xNome></emit>` +
    `<dest><CNPJ>${CLIENTE}</CNPJ><xNome>CLIENTE EXTERNO LTDA</xNome></dest>` +
    `<total><ICMSTot><vProd>100.00</vProd><vNF>100.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe versao="4.00"><infProt><chNFe>${chave}</chNFe>` +
    `<dhRecbto>2026-12-01T10:31:00-03:00</dhRecbto><nProt>135260000000001</nProt>` +
    `<cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>` +
    `</nfeProc>`
  return { chave, xml }
}

function resNFeXml(numero: number, emitenteCnpj: string) {
  const chave = chave55(emitenteCnpj, numero)
  return (
    `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">` +
    `<chNFe>${chave}</chNFe><CNPJ>${emitenteCnpj}</CNPJ><dhEmi>2026-12-01T10:00:00-03:00</dhEmi>` +
    `<vNF>100.00</vNF><cSitNFe>1</cSitNFe></resNFe>`
  )
}

function eventoCancelamentoXml(chave: string, autorCnpj: string): string {
  return (
    `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<evento versao="1.00"><infEvento Id="ID110111${chave}">` +
    `<cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${autorCnpj}</CNPJ>` +
    `<chNFe>${chave}</chNFe><dhEvento>2026-12-02T09:00:00-03:00</dhEvento>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento>` +
    `<nProt>135260000000001</nProt><xJust>Erro de emissao</xJust></detEvento>` +
    `</infEvento></evento>` +
    `<retEvento versao="1.00"><infEvento Id="ID110111${chave}">` +
    `<tpAmb>1</tpAmb><CNPJ>${autorCnpj}</CNPJ><chNFe>${chave}</chNFe>` +
    `<dhEvento>2026-12-02T09:00:00-03:00</dhEvento><tpEvento>110111</tpEvento>` +
    `<cStat>155</cStat><xMotivo>Evento registrado e vinculado</xMotivo>` +
    `</infEvento></retEvento></procEventoNFe>`
  )
}

// ZIP mínimo (método store) para montar o pacote como o portal entrega.
const CRC_TABLE = (() => {
  const table: number[] = []
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table.push(c >>> 0)
  }
  return table
})()
function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (const byte of buf) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function zipStore(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x800, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.data.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    chunks.push(local, nameBuf, entry.data)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0x800, 8)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt32LE(crc, 16)
    cd.writeUInt32LE(entry.data.length, 20)
    cd.writeUInt32LE(entry.data.length, 24)
    cd.writeUInt16LE(nameBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nameBuf)

    offset += local.length + nameBuf.length + entry.data.length
  }
  const cdStart = offset
  const cdSize = central.reduce((acc, b) => acc + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(cdStart, 16)
  return Buffer.concat([...chunks, ...central, eocd])
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-saida-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const rootPath = path.join(dir, 'storage')
  return { dir, db, close, rootPath }
}

describe('DF-e SAÍDA — ingestão de notas emitidas do portal', () => {
  it('importa NF-e emitida pela própria empresa como COMPLETO/SAÍDA arquivada', async () => {
    const { db, close, rootPath } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA EMISSORA LTDA', document: ALPHA, type: 'PJ' })
      const própria = procNFeXml(501, ALPHA, 'ALPHA EMISSORA LTDA')
      const res = await ingestEmittedBatch(db, rootPath, client.id, [
        { name: `${própria.chave}-nfe.xml`, data: Buffer.from(própria.xml, 'utf8') },
      ])
      expect(res.importados).toBe(1)
      expect(res.saidas).toBe(1)
      expect(res.rejeitados).toHaveLength(0)

      const docs = docRepo.listAllOrFiltered(db, { companyId: client.id, direcao: 'SAIDA' })
      expect(docs).toHaveLength(1)
      expect(docs[0]?.status).toBe('COMPLETO')
      expect(docs[0]?.consultaCnpj).toBe(ALPHA)
      expect(docs[0]?.xmlPath).toBeTruthy()
      expect(existsSync(path.join(rootPath, docs[0]!.xmlPath!))).toBe(true)

      // Reimportação do mesmo XML: duplicado, sem novo documento.
      const again = await ingestEmittedBatch(db, rootPath, client.id, [
        { name: 'de-novo.xml', data: Buffer.from(própria.xml, 'utf8') },
      ])
      expect(again.importados).toBe(0)
      expect(again.duplicados).toBe(1)
      expect(docRepo.listAllOrFiltered(db, { companyId: client.id })).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('rejeita filial de mesma raiz sem vínculo explícito e PF sem e-CNPJ vinculado', async () => {
    const { db, close, rootPath } = setup()
    try {
      const filial = procNFeXml(502, FILIAL_ALPHA, 'ALPHA FILIAL LTDA')
      const pj = createClient(db, { name: 'ALPHA MATRIZ LTDA', document: ALPHA, type: 'PJ' })
      const resFilial = await ingestEmittedBatch(db, rootPath, pj.id, [
        { name: 'filial.xml', data: Buffer.from(filial.xml, 'utf8') },
      ])
      // Raiz-8 sem vínculo explícito não autoriza a filial.
      expect(resFilial.importados).toBe(0)
      expect(resFilial.rejeitados.some((r) => r.reason === 'emitente_divergente')).toBe(true)

      const pf = createClient(db, {
        name: 'ANTONIO MARCOS MORAES DOS SANTOS',
        document: CPF_TITULAR,
        type: 'PF',
      })
      const própriaPf = procNFeXml(503, ALPHA, 'ALPHA EMISSORA LTDA')
      const resPf = await ingestEmittedBatch(
        db,
        rootPath,
        pf.id,
        [{ name: 'pf.xml', data: Buffer.from(própriaPf.xml, 'utf8') }],
        { consultaCnpj: ALPHA },
      )
      // Âncora de certificado só vale quando o CNPJ tem vínculo explícito com a empresa.
      expect(resPf.importados).toBe(0)
      expect(resPf.rejeitados.some((r) => r.reason === 'empresa_sem_cnpj_vinculado')).toBe(true)
    } finally {
      close()
    }
  })

  it('rejeita terceiro total e resumo sem XML completo, sem arquivar', async () => {
    const { db, close, rootPath } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA EMISSORA LTDA', document: ALPHA, type: 'PJ' })
      const terceiro = procNFeXml(504, EXTERNO, 'FORNECEDOR EXTERNO LTDA')
      const res = await ingestEmittedBatch(db, rootPath, client.id, [
        { name: 'terceiro.xml', data: Buffer.from(terceiro.xml, 'utf8') },
        { name: 'resumo.xml', data: Buffer.from(resNFeXml(505, ALPHA), 'utf8') },
      ])
      expect(res.importados).toBe(0)
      expect(res.rejeitados.map((r) => r.reason).sort()).toEqual([
        'emitente_divergente',
        'xml_incompleto_ou_resumo',
      ])
      expect(docRepo.listAllOrFiltered(db, { companyId: client.id })).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('processa ZIP do portal (2 emitidas + 1 terceiro + txt) e evento de cancelamento', async () => {
    const { db, close, rootPath } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA EMISSORA LTDA', document: ALPHA, type: 'PJ' })
      const n1 = procNFeXml(506, ALPHA, 'ALPHA EMISSORA LTDA')
      const n2 = procNFeXml(507, ALPHA, 'ALPHA EMISSORA LTDA')
      const terceiro = procNFeXml(508, EXTERNO, 'FORNECEDOR EXTERNO LTDA')
      const zip = zipStore([
        { name: `${n1.chave}-nfe.xml`, data: Buffer.from(n1.xml, 'utf8') },
        { name: `${n2.chave}-nfe.xml`, data: Buffer.from(n2.xml, 'utf8') },
        { name: `${terceiro.chave}-nfe.xml`, data: Buffer.from(terceiro.xml, 'utf8') },
        { name: 'leiame.txt', data: Buffer.from('instrucoes', 'utf8') },
      ])
      const res = await ingestEmittedBatch(db, rootPath, client.id, [
        { name: 'emitidas-2026-12.zip', data: zip },
      ])
      expect(res.importados).toBe(2)
      expect(res.rejeitados).toHaveLength(1)
      expect(res.ignorados).toBe(1)

      const ev = await ingestEmittedBatch(db, rootPath, client.id, [
        {
          name: 'cancelamento.xml',
          data: Buffer.from(eventoCancelamentoXml(n1.chave, ALPHA), 'utf8'),
        },
      ])
      expect(ev.eventos).toBe(1)
      expect(ev.cancelamentos).toBe(1)
      const cancelled = docRepo.getByChave(db, client.id, n1.chave)
      expect(cancelled?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })
})
