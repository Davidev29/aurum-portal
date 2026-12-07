/**
 * Teste de fluxo real DF-e contra a SEFAZ (homologação por padrão).
 * Nunca grava certificado, senha ou XML real no repositório.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { gzipSync } from 'node:zlib'
import { createDatabase } from '../electron/main/db/database'
import { createClient } from '../electron/main/db/repositories/clients'
import { createMtlsFetch } from '../electron/main/nfse/infrastructure/mtls-transport'
import { syncCompany } from '../electron/main/dfe/dfe-sync'
import * as nsuRepo from '../electron/main/dfe/repositories/dfe-nsu-control'
import * as docRepo from '../electron/main/dfe/repositories/dfe-documents'

const certPath = process.env.DFE_CERT_PATH
const passphrase = process.env.DFE_CERT_PASS
const cnpj = process.env.DFE_CNPJ ?? '20426311000124'
const simulado = process.env.DFE_SIMULADO === '1'
const ambiente = process.env.DFE_AMBIENTE === 'producao' ? 'producao' : 'homologacao'
const evidencePath =
  process.env.DFE_EVIDENCE_PATH ??
  (simulado ? 'docs/evidencias/dfe/fluxo-simulado.json' : 'docs/evidencias/dfe/fluxo-real.json')

if (!simulado && (!certPath || !passphrase)) {
  console.error('DFE_CERT_PATH e DFE_CERT_PASS são obrigatórios')
  process.exit(2)
}

function maskChave(chave: string): string {
  return `${chave.slice(0, 6)}...${chave.slice(-6)}`
}

function soapSimulado(): string {
  const chave = '35200112345678000199550010000000011000000019'
  const resNFe = `<?xml version="1.0"?><resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave}</chNFe><CNPJ>12345678000199</CNPJ><xNome>EMITENTE EXEMPLO</xNome><dhEmi>2026-01-15T10:00:00-03:00</dhEmi><vNF>123.45</vNF><cSitNFe>1</cSitNFe></resNFe>`
  const b64 = gzipSync(Buffer.from(resNFe)).toString('base64')
  return `<?xml version="1.0"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>1</tpAmb><cStat>138</cStat><xMotivo>Documento(s) localizado(s)</xMotivo><ultNSU>000000000000001</ultNSU><maxNSU>000000000000001</maxNSU><loteDistDFeInt><docZip NSU="000000000000001" schema="resNFe_v1.01.xsd">${b64}</docZip></loteDistDFeInt></retDistDFeInt></soap12:Body></soap12:Envelope>`
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfe-flow-'))
  const { db, sqlite, close } = createDatabase(path.join(dir, 'flow.db'))
  const existing = sqlite.prepare('select id from clients where document = ?').get(cnpj) as
    { id: string } | undefined
  const companyId =
    existing?.id ?? createClient(db, { name: 'EMPRESA TESTE DFE', document: cnpj, type: 'PJ' }).id

  const fetchImpl = simulado
    ? ((async () => new Response(soapSimulado(), { status: 200 })) as typeof fetch)
    : createMtlsFetch({
        pfx: fs.readFileSync(certPath as string),
        passphrase: passphrase as string,
      })
  const rootPath = path.join(dir, 'storage')
  const rawPath = path.join(dir, 'response.soap.xml')

  const before = nsuRepo.get(db, companyId, cnpj)
  const first = await syncCompany(db, companyId, cnpj, ambiente, fetchImpl, rootPath)
  if (first.raw) fs.writeFileSync(rawPath, first.raw)
  const afterFirst = nsuRepo.get(db, companyId, cnpj)
  const docsAfterFirst = docRepo.listByCompanyAndModelo(db, companyId)

  // Idempotência: voltar ao NSU inicial e reprocessar o MESMO lote sem nova chamada à SEFAZ.
  nsuRepo.upsert(db, companyId, cnpj, { ultNsu: '000000000000000', status: 'idle' })
  const raw = fs.existsSync(rawPath) ? fs.readFileSync(rawPath, 'utf8') : ''
  // Manter apenas um docZip para evitar loop infinito no mock.
  const docRegex = /<docZip[^>]*>[\s\S]*?<\/docZip>/g
  const rawDocs = raw.match(docRegex) ?? []
  let reducedRaw = raw
  for (const doc of rawDocs.slice(1)) reducedRaw = reducedRaw.replace(doc, '')
  const mockFetch = (async () => new Response(reducedRaw, { status: 200 })) as typeof fetch
  const second = await syncCompany(db, companyId, cnpj, ambiente, mockFetch, rootPath)
  const docsAfterSecond = docRepo.listByCompanyAndModelo(db, companyId)

  const sample = docsAfterFirst[0]
  const xmlExists = sample?.xmlPath ? fs.existsSync(path.join(rootPath, sample.xmlPath)) : false
  const xmlHashOk = sample?.xmlPath
    ? (await import('node:crypto'))
        .createHash('sha256')
        .update(fs.readFileSync(path.join(rootPath, sample.xmlPath)))
        .digest('hex') === sample.xmlHash
    : false

  const evidence = {
    executedAt: new Date().toISOString(),
    ambiente,
    simulado,
    cnpj: cnpj.replace(/^(\d{2})\d{4}(\d{4})\d{4}(\d{2})$/, '$1****$2****$3'),
    fluxo: {
      primeiraConsulta: {
        cStat: first.cStat,
        qtdDocumentos: first.qtdDocumentos,
        qtdEventos: first.qtdEventos,
        erro: first.erro ?? null,
      },
      segundaConsultaMesmoLote: {
        cStat: second.cStat,
        qtdDocumentos: second.qtdDocumentos,
        qtdEventos: second.qtdEventos,
        erro: second.erro ?? null,
      },
    },
    nsu: {
      ultNsuInicial: before?.ultNsu ?? '000000000000000',
      ultNsuAposPrimeira: afterFirst?.ultNsu ?? null,
      ultNsuAposSegunda: nsuRepo.get(db, companyId, cnpj)?.ultNsu ?? null,
    },
    persistencia: {
      documentosAposPrimeira: docsAfterFirst.length,
      documentosAposSegunda: docsAfterSecond.length,
      duplicatas: docsAfterFirst.length - new Set(docsAfterFirst.map((d) => d.chaveAcesso)).size,
      status: [...new Set(docsAfterFirst.map((d) => d.status))],
      modelos: [...new Set(docsAfterFirst.map((d) => d.modelo))],
    },
    storage: {
      xmlGravado: xmlExists,
      hashConfere: xmlHashOk,
    },
    amostra: sample
      ? {
          chave: maskChave(sample.chaveAcesso),
          modelo: sample.modelo,
          tipo: sample.tipo,
          status: sample.status,
          emitente: sample.emitenteNome,
          valor: sample.valorTotal,
          dataEmissao: sample.dataEmissao,
        }
      : null,
  }

  fs.mkdirSync(path.dirname(evidencePath), { recursive: true })
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence, null, 2))
  close()
}

void main()
