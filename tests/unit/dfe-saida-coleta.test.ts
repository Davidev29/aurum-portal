import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncAllCompanies, syncCompany } from '../../electron/main/dfe/dfe-sync'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as eventRepo from '../../electron/main/dfe/repositories/dfe-events'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

/**
 * Critério de aceite QA — bug "empresa só traz entrada".
 *
 * Wire-fiel: cada `docZip` é gzip + base64 (formato real da distribuição
 * DF-e), decodificado pelo `parseDistribuicaoXml` real via
 * `consultarDistribuicao`. O mock roteia a resposta pelo CNPJ do envelope
 * (`<CNPJ>` do envelope SOAP montado por `buildEnvelope`) e, nos loops
 * multi-lote, pelo `<ultNSU>` enviado.
 *
 * Semântica esperada (pós-correção das frentes):
 * - Direção: destinatário/tomador cliente => ENTRADA; emitente cliente =>
 *   SAIDA (inclusive <dest> com CPF e resumo emitido sem <dest>); ambos os
 *   polos clientes => AMBAS (conta nos dois totals, total distinto = 1).
 * - Coleta: a guarda de atribuição aceita qualquer polo == CNPJ consultado
 *   (emitente OU destinatário/tomador); terceiro total vai para quarentena.
 * - Loop multi-lote: continua enquanto `ultNsu < maxNsu`, não por contagem
 *   de documentos do lote.
 * - Evento de cancelamento 110111 marca a nota interna como CANCELADO.
 */

const ALPHA = '11222333000181'
const BETA = '12345678000195'
const GAMMA = '33445566000186'
const DELTA = '77889900000166'
// Raiz-8 distinta da de qualquer cliente (ALPHA/BETA/GAMMA/DELTA): terceiro puro,
// nunca filial/matriz de um cliente — evita a semântica de raiz compartilhada.
const EXT = '99887766000155'
const TERC = '44555666000177'
const CPF_DEST = '52998224725'

const pad = (n: number) => String(n).padStart(15, '0')

/** Chave de acesso 44d no mesmo formato dos harnesses existentes (cDV fictício). */
function chave55(emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  const chave = chaveComDv(`35` + `2601` + emitenteCnpj + `55` + `001` + nn + `1` + `00000001`)
  expect(chave).toHaveLength(44)
  return chave
}

function resNFeXml(numero: number, emitenteCnpj: string, emitenteNome: string) {
  const chave = chave55(emitenteCnpj, numero)
  const xml =
    `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">` +
    `<chNFe>${chave}</chNFe><CNPJ>${emitenteCnpj}</CNPJ><xNome>${emitenteNome}</xNome>` +
    `<dhEmi>2026-11-20T10:00:00-03:00</dhEmi><vNF>100.00</vNF><cSitNFe>1</cSitNFe></resNFe>`
  return { chave, xml }
}

function procNFeXml(
  numero: number,
  emitenteCnpj: string,
  emitenteNome: string,
  destTipo: 'CNPJ' | 'CPF',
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
    `<dest><${destTipo}>${destDoc}</${destTipo}><xNome>${destNome}</xNome></dest>` +
    `${extraInfNFe}` +
    `<total><ICMSTot><vProd>100.00</vProd><vNF>100.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe versao="4.00"><infProt><chNFe>${chave}</chNFe>` +
    `<dhRecbto>2026-11-20T10:31:00-03:00</dhRecbto><nProt>135260000000001</nProt>` +
    `<cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>` +
    `</nfeProc>`
  // XML completo legítimo é assinado pelo emitente: o ponto único recusa
  // documento completo sem XMLDSig válida.
  return {
    chave,
    xml: assinarElementoDfe(xml, { material: materialAssinatura(emitenteCnpj) }),
  }
}

function eventoCancelamentoXml(chave: string, autorCnpj: string): string {
  return (
    `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<evento versao="1.00"><infEvento Id="ID110111${chave}">` +
    `<cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${autorCnpj}</CNPJ>` +
    `<chNFe>${chave}</chNFe><dhEvento>2026-11-21T09:00:00-03:00</dhEvento>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento>` +
    `<nProt>135260000000001</nProt><xJust>Erro de emissao</xJust></detEvento>` +
    `</infEvento></evento>` +
    `<retEvento versao="1.00"><infEvento Id="ID110111${chave}">` +
    `<tpAmb>1</tpAmb><CNPJ>${autorCnpj}</CNPJ><chNFe>${chave}</chNFe>` +
    `<dhEvento>2026-11-21T09:00:00-03:00</dhEvento><tpEvento>110111</tpEvento>` +
    `<cStat>155</cStat><xMotivo>Evento registrado e vinculado</xMotivo>` +
    `</infEvento></retEvento></procEventoNFe>`
  )
}

interface DocZipItem {
  nsu: number
  schema: string
  xml: string
}

function loteXml(docs: DocZipItem[], ultNsu: number, maxNsu: number): string {
  const docZips = docs
    .map(
      (d) =>
        `<docZip schema="${d.schema}" NSU="${pad(d.nsu)}">` +
        `${gzipSync(Buffer.from(d.xml, 'utf8')).toString('base64')}</docZip>`,
    )
    .join('')
  return `<cStat>138</cStat><ultNSU>${pad(ultNsu)}</ultNSU><maxNSU>${pad(maxNsu)}</maxNSU>${docZips}`
}

/** Mock de lote único: sempre devolve o mesmo lote (ult == max) para qualquer ultNSU. */
function singleBatchFetch(docs: DocZipItem[]) {
  const maxNsu = docs.reduce((m, d) => Math.max(m, d.nsu), 0)
  return (async () => new Response(loteXml(docs, maxNsu, maxNsu))) as typeof fetch
}

const fixedNow = () => Date.parse('2026-11-28T14:00:00.000Z')

describe('DF-e — aceite QA saída/entrada (QA-03/05/07a/10)', () => {
  it('QA-03 (central): lote misto entrada+saída+AMBAS+cancelamento classifica 1-a-1', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-qa03-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      // BETA cadastrado (não consultado): é o polo emitente da nota AMBAS.
      createClient(db, { name: 'BETA S/A', document: BETA, type: 'PJ' })

      const resEntrada = resNFeXml(9101, EXT, 'FORNECEDOR EXT LTDA')
      const procEntrada = procNFeXml(9102, EXT, 'FORNECEDOR EXT LTDA', 'CNPJ', ALPHA, 'ALPHA LTDA')
      const procSaidaCnpj = procNFeXml(9103, ALPHA, 'ALPHA LTDA', 'CNPJ', TERC, 'TERCEIRO LTDA')
      const procSaidaCpf = procNFeXml(9104, ALPHA, 'ALPHA LTDA', 'CPF', CPF_DEST, 'CONSUMIDOR PF')
      const resEmitido = resNFeXml(9105, ALPHA, 'ALPHA LTDA')
      const procAmbas = procNFeXml(9106, BETA, 'BETA S/A', 'CNPJ', ALPHA, 'ALPHA LTDA')
      const evento = assinarElementoDfe(eventoCancelamentoXml(procEntrada.chave, EXT), {
        material: materialAssinatura(EXT),
        elemento: 'infEvento',
      })

      const fetchImpl = singleBatchFetch([
        { nsu: 1, schema: 'resNFe_v1.01.xsd', xml: resEntrada.xml },
        { nsu: 2, schema: 'procNFe_v4.00.xsd', xml: procEntrada.xml },
        { nsu: 3, schema: 'procNFe_v4.00.xsd', xml: procSaidaCnpj.xml },
        { nsu: 4, schema: 'procNFe_v4.00.xsd', xml: procSaidaCpf.xml },
        { nsu: 5, schema: 'resNFe_v1.01.xsd', xml: resEmitido.xml },
        { nsu: 6, schema: 'procNFe_v4.00.xsd', xml: procAmbas.xml },
        { nsu: 7, schema: 'procEventoNFe_v1.00.xsd', xml: evento },
      ])

      const res = await syncCompany(db, alpha.id, ALPHA, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        now: fixedNow,
        intervalMs: 0,
        pdfJobsPerSync: 0,
      })

      expect(res.erro).toBeUndefined()
      expect(res.qtdDocumentos).toBe(6)
      expect(res.qtdEventos).toBe(1)
      expect(res.qtdQuarentena ?? 0).toBe(0)

      const page = docRepo.listPaged(db, { companyId: alpha.id, pageSize: 50 })
      expect(page.total).toBe(6)
      expect(page.entradaCount).toBe(3)
      expect(page.saidaCount).toBe(4)
      expect(page.items.filter((d) => d.direcao === 'INDETERMINADA')).toHaveLength(0)

      // Mapa chave -> direção, 1-a-1 (AMBAS conta nos dois filtros, mas é 1 documento).
      expect(Object.fromEntries(page.items.map((d) => [d.chaveAcesso, d.direcao]))).toEqual({
        [resEntrada.chave]: 'ENTRADA',
        [procEntrada.chave]: 'ENTRADA',
        [procSaidaCnpj.chave]: 'SAIDA',
        [procSaidaCpf.chave]: 'SAIDA',
        [resEmitido.chave]: 'SAIDA',
        [procAmbas.chave]: 'AMBAS',
      })

      // Cancelamento 110111 da 2ª nota: evento registrado E nota marcada CANCELADO.
      const eventos = eventRepo.listByChave(db, procEntrada.chave)
      expect(eventos).toHaveLength(1)
      expect(eventos[0]?.tpEvento).toBe('110111')
      expect(page.items.find((d) => d.chaveAcesso === procEntrada.chave)?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })

  it('QA-05: syncAll — BETA só-emite (saída=2), GAMMA só-recebe (entrada=2), DELTA 137 sem erro', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-qa05-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const beta = createClient(db, { name: 'BETA EMITENTE LTDA', document: BETA, type: 'PJ' })
      const gamma = createClient(db, { name: 'GAMMA RECEPTORA LTDA', document: GAMMA, type: 'PJ' })
      const delta = createClient(db, {
        name: 'DELTA SEM MOVIMENTO LTDA',
        document: DELTA,
        type: 'PJ',
      })

      const betaDocs: DocZipItem[] = [
        {
          nsu: 1,
          schema: 'procNFe_v4.00.xsd',
          xml: procNFeXml(9201, BETA, 'BETA EMITENTE LTDA', 'CNPJ', EXT, 'CLIENTE EXT LTDA').xml,
        },
        {
          nsu: 2,
          schema: 'procNFe_v4.00.xsd',
          xml: procNFeXml(9202, BETA, 'BETA EMITENTE LTDA', 'CPF', CPF_DEST, 'CONSUMIDOR PF').xml,
        },
      ]
      const gammaDocs: DocZipItem[] = [
        {
          nsu: 1,
          schema: 'procNFe_v4.00.xsd',
          xml: procNFeXml(9301, EXT, 'FORNECEDOR EXT LTDA', 'CNPJ', GAMMA, 'GAMMA RECEPTORA LTDA')
            .xml,
        },
        {
          nsu: 2,
          schema: 'procNFe_v4.00.xsd',
          xml: procNFeXml(9302, EXT, 'FORNECEDOR EXT LTDA', 'CNPJ', GAMMA, 'GAMMA RECEPTORA LTDA')
            .xml,
        },
      ]

      // Roteio pelo CNPJ consultado no envelope da requisição.
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        const consultado = body.match(/<CNPJ>(\d{14})<\/CNPJ>/)?.[1]
        if (consultado === BETA) return new Response(loteXml(betaDocs, 2, 2))
        if (consultado === GAMMA) return new Response(loteXml(gammaDocs, 2, 2))
        return new Response(
          `<cStat>137</cStat><ultNSU>${pad(0)}</ultNSU><maxNSU>${pad(0)}</maxNSU>`,
        )
      }) as typeof fetch

      const result = await syncAllCompanies(db, null, {
        rootPath: dir,
        fetchImpl,
        now: fixedNow,
        sleep: async () => {},
        intervalMs: 0,
        companyDelayMs: 0,
        pdfJobsPerSync: 0,
      })

      expect(result.totalCompanies).toBe(3)
      expect(result.processedCompanies).toBe(3)

      const betaPage = docRepo.listPaged(db, { companyId: beta.id, pageSize: 50 })
      expect(betaPage.total).toBe(2)
      expect(betaPage.saidaCount).toBe(2)
      expect(betaPage.entradaCount).toBe(0)

      const gammaPage = docRepo.listPaged(db, { companyId: gamma.id, pageSize: 50 })
      expect(gammaPage.total).toBe(2)
      expect(gammaPage.entradaCount).toBe(2)
      expect(gammaPage.saidaCount).toBe(0)

      const deltaPage = docRepo.listPaged(db, { companyId: delta.id, pageSize: 50 })
      expect(deltaPage.total).toBe(0)
      const deltaResult = result.results.find((r) => r.companyId === delta.id)
      expect(deltaResult?.qtdDocumentos).toBe(0)
      expect(deltaResult?.erro).toBeUndefined()
      expect(deltaResult?.status).toBe('completed')

      expect(docRepo.listAllOrFiltered(db, {})).toHaveLength(4)
    } finally {
      close()
    }
  })

  it('QA-07a: loop multi-lote 50/50/20 com ultNsu<maxNsu nos 2 primeiros drena tudo em 1 invocação (60 entrada/60 saída)', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-qa07a-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      const TOTAL = 120
      const CAP = 50
      const sentUltNsu: string[] = []

      const docForNsu = (nsu: number): DocZipItem => {
        const numero = 10_000 + nsu
        // Alterna entrada/saída: ímpar EXT->ALPHA (entrada), par ALPHA->EXT (saída).
        const xml =
          nsu % 2 === 1
            ? procNFeXml(numero, EXT, 'FORNECEDOR EXT LTDA', 'CNPJ', ALPHA, 'ALPHA LTDA').xml
            : procNFeXml(numero, ALPHA, 'ALPHA LTDA', 'CNPJ', EXT, 'CLIENTE EXT LTDA').xml
        return { nsu, schema: 'procNFe_v4.00.xsd', xml }
      }

      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        const ult = Number(body.match(/<ultNSU>(\d+)<\/ultNSU>/)?.[1] ?? '0')
        sentUltNsu.push(pad(ult))
        if (ult >= TOTAL) {
          return new Response(
            `<cStat>137</cStat><ultNSU>${pad(TOTAL)}</ultNSU><maxNSU>${pad(TOTAL)}</maxNSU>`,
          )
        }
        const end = Math.min(ult + CAP, TOTAL)
        const docs: DocZipItem[] = []
        for (let nsu = ult + 1; nsu <= end; nsu++) docs.push(docForNsu(nsu))
        // ultNSU < maxNSU nos lotes 1 (50<120) e 2 (100<120); lote 3 fecha em 120==120.
        return new Response(loteXml(docs, end, TOTAL))
      }) as typeof fetch

      const res = await syncCompany(db, alpha.id, ALPHA, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        now: fixedNow,
        intervalMs: 0,
        pdfJobsPerSync: 0,
      })

      expect(res.erro).toBeUndefined()
      expect(res.qtdDocumentos).toBe(120)
      // Uma única invocação: consultas distNSU encadeadas pelo ultNSU anterior
      // (0 -> 50 -> 100 enquanto ult<max; tolera 1 consulta extra de
      // confirmação 137 em ult==max, semântica válida da SEFAZ).
      expect(sentUltNsu.slice(0, 3)).toEqual([pad(0), pad(50), pad(100)])
      expect(sentUltNsu[sentUltNsu.length - 1]).toBe(pad(TOTAL))

      const page = docRepo.listPaged(db, { companyId: alpha.id, pageSize: 200 })
      expect(page.total).toBe(120)
      expect(page.entradaCount).toBe(60)
      expect(page.saidaCount).toBe(60)
      expect(page.items.filter((d) => d.direcao === 'INDETERMINADA')).toHaveLength(0)
      expect(nsuRepo.get(db, alpha.id, ALPHA)?.ultNsu).toBe(pad(120))
    } finally {
      close()
    }
  }, 120_000)

  it('QA-07a (critério ult<max): lotes menores que 50 com ultNsu<maxNsu também continuam drenando', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-qa07b-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      const TOTAL = 20
      const CAP = 8 // teto do mock < 50: lotes 8/8/4, ult<max nos dois primeiros
      const sentUltNsu: string[] = []

      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        const ult = Number(body.match(/<ultNSU>(\d+)<\/ultNSU>/)?.[1] ?? '0')
        sentUltNsu.push(pad(ult))
        if (ult >= TOTAL) {
          return new Response(
            `<cStat>137</cStat><ultNSU>${pad(TOTAL)}</ultNSU><maxNSU>${pad(TOTAL)}</maxNSU>`,
          )
        }
        const end = Math.min(ult + CAP, TOTAL)
        const docs: DocZipItem[] = []
        for (let nsu = ult + 1; nsu <= end; nsu++) {
          const numero = 11_000 + nsu
          const xml =
            nsu % 2 === 1
              ? procNFeXml(numero, EXT, 'FORNECEDOR EXT LTDA', 'CNPJ', ALPHA, 'ALPHA LTDA').xml
              : procNFeXml(numero, ALPHA, 'ALPHA LTDA', 'CNPJ', EXT, 'CLIENTE EXT LTDA').xml
          docs.push({ nsu, schema: 'procNFe_v4.00.xsd', xml })
        }
        return new Response(loteXml(docs, end, TOTAL))
      }) as typeof fetch

      const res = await syncCompany(db, alpha.id, ALPHA, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        now: fixedNow,
        intervalMs: 0,
        pdfJobsPerSync: 0,
      })

      expect(res.erro).toBeUndefined()
      // Idem QA-07a: prefixo ult<max encadeado + tolerância à confirmação 137.
      expect(sentUltNsu.slice(0, 3)).toEqual([pad(0), pad(8), pad(16)])
      expect(sentUltNsu[sentUltNsu.length - 1]).toBe(pad(TOTAL))
      expect(res.qtdDocumentos).toBe(20)

      const page = docRepo.listPaged(db, { companyId: alpha.id, pageSize: 50 })
      expect(page.total).toBe(20)
      expect(page.entradaCount).toBe(10)
      expect(page.saidaCount).toBe(10)
    } finally {
      close()
    }
  })

  it('QA-10: procNFe de terceiro total vai para quarentena attribution_mismatch e nada é arquivado', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-qa10-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      // Nem emitente, nem destinatário/tomador, nem autXML é a ALPHA consultada.
      const autXmlTerceiro = `<autXML><CNPJ>${TERC}</CNPJ></autXML>`
      const terceiro = procNFeXml(
        9501,
        EXT,
        'FORNECEDOR EXT LTDA',
        'CNPJ',
        TERC,
        'TERCEIRO LTDA',
        autXmlTerceiro,
      )
      const fetchImpl = singleBatchFetch([
        { nsu: 1, schema: 'procNFe_v4.00.xsd', xml: terceiro.xml },
      ])

      const res = await syncCompany(db, alpha.id, ALPHA, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        now: fixedNow,
        intervalMs: 0,
        pdfJobsPerSync: 0,
      })

      expect(res.qtdDocumentos).toBe(0)
      expect(res.qtdQuarentena).toBe(1)
      expect(docRepo.listAllOrFiltered(db, { companyId: alpha.id })).toHaveLength(0)
      expect(inboxRepo.counts(db, alpha.id).quarantined).toBe(1)

      const quar = inboxRepo.listQuarantined(db, { companyId: alpha.id })
      expect(quar).toHaveLength(1)
      expect(quar[0]?.reasonCode).toBe('attribution_mismatch')
      expect(quar[0]?.chaveAcesso).toBe(terceiro.chave)
      // Cursor avança: o item envenenado não trava a fila dos próximos NSUs.
      expect(nsuRepo.get(db, alpha.id, ALPHA)?.ultNsu).toBe(pad(1))
    } finally {
      close()
    }
  })
})
