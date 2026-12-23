import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncCompany } from '../../electron/main/dfe/dfe-sync'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { dvEsperadoChave } from '../../electron/main/dfe/dfe-chave'

const CNPJ = '11222333000181'
const EMIT = '12345678000199'
const TOTAL = 20_000
const POISON_NSU = 13_777

function chave55(numero: number): string {
  const base =
    `35` + `2601` + EMIT + `55` + `001` + String(numero).padStart(9, '0') + `1` + `00000001`
  return base + String(dvEsperadoChave(base))
}

function resumoXml(nsu: number): string {
  return `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave55(nsu)}</chNFe><CNPJ>${EMIT}</CNPJ><xNome>EMITENTE VOLUME LTDA</xNome><dhEmi>2026-02-10T09:00:00-03:00</dhEmi><vNF>100.00</vNF><cSitNFe>1</cSitNFe></resNFe>`
}

const pad = (n: number) => String(n).padStart(15, '0')

describe('DF-e stress — backfill de 20.000 documentos', () => {
  it('drena 20.000 itens (400 lotes) em uma invocação, com 1 venenado em quarentena', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-volume-20k-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, { name: 'VOLUME 20K LTDA', document: CNPJ, type: 'PJ' })
      let calls = 0
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        calls++
        const body = String(init?.body ?? '')
        const ult = Number(body.match(/<ultNSU>(\d+)<\/ultNSU>/)?.[1] ?? '0')
        if (ult >= TOTAL) {
          return new Response(
            `<cStat>137</cStat><ultNSU>${pad(TOTAL)}</ultNSU><maxNSU>${pad(TOTAL)}</maxNSU>`,
          )
        }
        const end = Math.min(ult + 50, TOTAL)
        const docs: string[] = []
        for (let nsu = ult + 1; nsu <= end; nsu++) {
          if (nsu === POISON_NSU) {
            docs.push(
              `<docZip schema="desconhecido_v1.xsd" NSU="${pad(nsu)}"><foo>bar</foo></docZip>`,
            )
          } else {
            docs.push(
              `<docZip schema="resNFe_v1.01.xsd" NSU="${pad(nsu)}">${resumoXml(nsu)}</docZip>`,
            )
          }
        }
        return new Response(
          `<cStat>138</cStat><ultNSU>${pad(end)}</ultNSU><maxNSU>${pad(TOTAL)}</maxNSU>${docs.join('')}`,
        )
      }) as typeof fetch

      const started = Date.now()
      const res = await syncCompany(db, client.id, CNPJ, 'producao', fetchImpl, dir, {
        sleep: async () => {},
        intervalMs: 0,
        pdfJobsPerSync: 0,
      })
      const elapsedMs = Date.now() - started
      // Evidência operacional (não é asserção): ritmo do pipeline local.
      console.log(
        `[dfe-20k] elapsed=${elapsedMs}ms calls=${calls} docs=${res.qtdDocumentos} quarentena=${res.qtdQuarentena}`,
      )

      expect(res.cStat).toBe('137')
      expect(res.erro).toBeUndefined()
      expect(res.qtdRecebidos).toBe(TOTAL)
      expect(res.qtdDocumentos).toBe(TOTAL - 1)
      expect(res.qtdQuarentena).toBe(1)
      expect(
        (res.qtdDocsNovos ?? 0) +
          (res.qtdDocsUpgrade ?? 0) +
          res.qtdEventos +
          (res.qtdDuplicados ?? 0) +
          (res.qtdQuarentena ?? 0),
      ).toBe(res.qtdRecebidos)
      expect(nsuRepo.get(db, client.id, CNPJ)?.ultNsu).toBe(pad(TOTAL))

      const counts = docRepo.countByModelo(db, client.id)
      expect(counts).toEqual([{ modelo: '55', total: TOTAL - 1 }])

      const inboxCounts = inboxRepo.counts(db, client.id)
      expect(inboxCounts.applied).toBe(TOTAL - 1)
      expect(inboxCounts.quarantined).toBe(1)
      expect(inboxCounts.received).toBe(0)
    } finally {
      close()
    }
  }, 900_000)
})
