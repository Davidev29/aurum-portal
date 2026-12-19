import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { fetchCompleteXmlByChaveDetailed } from '../../electron/main/dfe/dfe-sync'

const ALPHA = '11222333000181'
const EMITENTE = '12345678000199'
const CHAVE = '35261112345678000199550030000012341000012340'
const CHAVE_PROPRIA = `${CHAVE.slice(0, 6)}${ALPHA}${CHAVE.slice(20)}`
const CHAVE_65 = `${CHAVE.slice(0, 20)}65${CHAVE.slice(22)}`

function resposta(docZip?: { xml: string; schema: string }, cStat = '138'): typeof fetch {
  return (async () => {
    const lote = docZip
      ? `<loteDistDFeInt><docZip NSU="1" schema="${docZip.schema}">${gzipSync(
          Buffer.from(docZip.xml, 'utf8'),
        ).toString('base64')}</docZip></loteDistDFeInt>`
      : ''
    return new Response(
      `<retDistDFeInt><cStat>${cStat}</cStat><xMotivo>ok</xMotivo><ultNSU>1</ultNSU><maxNSU>1</maxNSU>${lote}</retDistDFeInt>`,
    )
  }) as unknown as typeof fetch
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-xml-chave-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, {
    type: 'PJ',
    name: 'EMPRESA ALFA LTDA',
    document: ALPHA,
    uf: 'CE',
  })
  return { db, close, client, root }
}

describe('XML por chave (DF-e) — classificação do desfecho', () => {
  it('nota própria: nem consulta a SEFAZ (641 é contratual para o emitente)', async () => {
    const { db, close, client, root } = setup()
    try {
      let chamadas = 0
      const fetchImpl = (async () => {
        chamadas += 1
        return new Response('')
      }) as unknown as typeof fetch
      const res = await fetchCompleteXmlByChaveDetailed(
        db,
        client.id,
        ALPHA,
        CHAVE_PROPRIA,
        'producao',
        fetchImpl,
        root,
      )
      expect(res.outcome).toBe('sem-acesso')
      expect(chamadas).toBe(0)
    } finally {
      close()
    }
  })

  it('NFC-e (modelo 65): não gasta cota em consChNFe (618 garantido)', async () => {
    const { db, close, client, root } = setup()
    try {
      let chamadas = 0
      const fetchImpl = (async () => {
        chamadas += 1
        return new Response('')
      }) as unknown as typeof fetch
      const res = await fetchCompleteXmlByChaveDetailed(
        db,
        client.id,
        ALPHA,
        CHAVE_65,
        'producao',
        fetchImpl,
        root,
      )
      expect(res.outcome).toBe('nao-distribuivel')
      expect(chamadas).toBe(0)
    } finally {
      close()
    }
  })

  it('resNFe: nunca promove a completo, marca resumo', async () => {
    const { db, close, client, root } = setup()
    try {
      const resNFe = `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${CHAVE}</chNFe><CNPJ>${ALPHA}</CNPJ></resNFe>`
      const res = await fetchCompleteXmlByChaveDetailed(
        db,
        client.id,
        ALPHA,
        CHAVE,
        'producao',
        resposta({ xml: resNFe, schema: 'resNFe_v1.01.xsd' }),
        root,
      )
      expect(res.outcome).toBe('resumo')
      expect(res.saved).toBe(false)
      expect(docRepo.getByChave(db, client.id, CHAVE)).toBeNull()
    } finally {
      close()
    }
  })

  it('656: registra backoff compartilhado e devolve consumo indevido', async () => {
    const { db, close, client, root } = setup()
    try {
      const res = await fetchCompleteXmlByChaveDetailed(
        db,
        client.id,
        ALPHA,
        CHAVE,
        'producao',
        resposta(undefined, '656'),
        root,
      )
      expect(res.outcome).toBe('consumo-indevido')
      expect(nsuRepo.emBackoff(db, client.id, ALPHA)).toBeTruthy()
    } finally {
      close()
    }
  })

  it('evento de cancelamento: absorve na trilha em vez de virar "não encontrado"', async () => {
    const { db, close, client, root } = setup()
    try {
      docRepo.upsert(db, {
        companyId: client.id,
        chaveAcesso: CHAVE,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: EMITENTE,
        destinatarioCnpj: ALPHA,
      })
      const evento = `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><evento versao="1.00"><infEvento><chNFe>${CHAVE}</chNFe><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento></infEvento></evento></procEventoNFe>`
      const res = await fetchCompleteXmlByChaveDetailed(
        db,
        client.id,
        ALPHA,
        CHAVE,
        'producao',
        resposta({ xml: evento, schema: 'procEventoNFe_v1.00.xsd' }),
        root,
      )
      expect(res.outcome).toBe('evento')
      expect(docRepo.getByChave(db, client.id, CHAVE)?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })
})
