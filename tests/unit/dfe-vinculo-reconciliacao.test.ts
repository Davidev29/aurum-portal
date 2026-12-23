import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs } from '../../electron/main/db/schema'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import { reconciliarVinculoXml } from '../../electron/main/dfe/dfe-vinculo-reconciliacao'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const ALPHA = '11222333000181'
const CHAVE = chaveComDv('3526111234567800019955003000001234100001234')
const EMITENTE_CHAVE = CHAVE.slice(6, 20)

const PROC = assinarElementoDfe(
  `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe><infNFe Id="NFe${CHAVE}" versao="4.00"><ide><mod>55</mod><serie>1</serie><nNF>1</nNF><dhEmi>2026-11-20T10:30:00-03:00</dhEmi></ide><emit><CNPJ>${ALPHA}</CNPJ><xNome>ALFA</xNome></emit><dest><CNPJ>11444777000161</CNPJ></dest><total><ICMSTot><vNF>10.00</vNF></ICMSTot></total></infNFe></NFe>
  <protNFe versao="4.00"><infProt><chNFe>${CHAVE}</chNFe><cStat>100</cStat><xMotivo>Autorizado</xMotivo></infProt></protNFe>
</nfeProc>`,
  { material: materialAssinatura(EMITENTE_CHAVE) },
)

const RESUMO = `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${CHAVE}</chNFe></resNFe>`

function setup(conteudo: string, xmlPath = 'cliente/nota.xml') {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-vinculo-'))
  mkdirSync(path.join(root, 'cliente'), { recursive: true })
  const destino = path.join(root, xmlPath)
  if (destino.startsWith(root)) writeFileSync(destino, conteudo)
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA })
  const doc = docRepo.upsert(db, {
    companyId: client.id,
    chaveAcesso: CHAVE,
    modelo: '55',
    tipo: 'NF-e',
    status: 'COLETANDO',
    emitenteCnpj: ALPHA,
    xmlPath,
    xmlHash: 'antigo',
  })
  const now = new Date().toISOString()
  db.insert(dfeChaveJobs)
    .values({
      id: 'job-1',
      companyId: client.id,
      cnpj: ALPHA,
      chaveAcesso: CHAVE,
      status: 'baixado',
      origem: 'teste',
      attempts: 1,
      cstat: 'svrs',
      documentId: doc.id,
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return { db, close, root, docId: doc.id, companyId: client.id }
}

describe('reconciliação de vínculo documento × XML baixado', () => {
  it('promove COLETANDO para COMPLETO quando o arquivo é o nfeProc da chave', async () => {
    const { db, close, root, docId, companyId } = setup(PROC)
    try {
      const res = await reconciliarVinculoXml(db, root)
      expect(res.promovidos).toBe(1)
      const doc = docRepo.getById(db, docId)
      expect(doc?.status).toBe('COMPLETO')
      expect(doc?.xmlHash).not.toBe('antigo')
      expect(docRepo.getByChave(db, companyId, CHAVE)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  it('nunca promove resumo', async () => {
    const { db, close, root, docId } = setup(RESUMO)
    try {
      const res = await reconciliarVinculoXml(db, root)
      expect(res.resumos).toBe(1)
      expect(res.promovidos).toBe(0)
      expect(docRepo.getById(db, docId)?.status).toBe('COLETANDO')
    } finally {
      close()
    }
  })

  it('caminho fora da raiz ou arquivo ausente não é lido', async () => {
    const { db, close, root, docId } = setup(PROC, '../fora.xml')
    try {
      const res = await reconciliarVinculoXml(db, root)
      expect(res.ausentes).toBe(1)
      expect(res.promovidos).toBe(0)
      expect(docRepo.getById(db, docId)?.status).toBe('COLETANDO')
    } finally {
      close()
    }
  })
})
