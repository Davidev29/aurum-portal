import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { syncCompany } from '../../electron/main/dfe/dfe-sync'
import { processPdfJobs, derivePdfRelativePath } from '../../electron/main/dfe/dfe-pdf-queue'
import { processarCiencia } from '../../electron/main/dfe/dfe-manifestacao-job'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import * as jobsRepo from '../../electron/main/dfe/repositories/dfe-jobs'
import { chaveComDv } from './dfe-signing-fixtures'

const CNPJ = '11222333000181'
const EMIT = '12345678000199'

function chave55(numero: number): string {
  return chaveComDv(
    `35` + `2601` + EMIT + `55` + `001` + String(numero).padStart(9, '0') + `1` + `00000001`,
  )
}

function resumoXml(nsu: number): string {
  return `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave55(nsu)}</chNFe><CNPJ>${EMIT}</CNPJ><xNome>EMITENTE VOLUME LTDA</xNome><dhEmi>2026-02-10T09:00:00-03:00</dhEmi><vNF>100.00</vNF><cSitNFe>1</cSitNFe></resNFe>`
}

const pad = (n: number) => String(n).padStart(15, '0')

/**
 * SEFAZ simulada: lotes de 50 a partir do ultNSU do envelope, 1 item venenado
 * (NSU 137) e um 656 único quando ultNSU=200 (consumo indevido no meio do stream).
 */
function makeFetch(total: number, state: { calls: number; sentUltNsu: string[] }) {
  let throttleRaised = false
  return (async (_url: unknown, init?: RequestInit) => {
    state.calls++
    const body = String(init?.body ?? '')
    const ult = Number(body.match(/<ultNSU>(\d+)<\/ultNSU>/)?.[1] ?? '0')
    state.sentUltNsu.push(pad(ult))
    if (ult === 200 && !throttleRaised) {
      throttleRaised = true
      return new Response('<cStat>656</cStat><xMotivo>Consumo indevido</xMotivo>')
    }
    if (ult >= total) {
      return new Response(
        `<cStat>137</cStat><ultNSU>${pad(total)}</ultNSU><maxNSU>${pad(total)}</maxNSU>`,
      )
    }
    const end = Math.min(ult + 50, total)
    const docs: string[] = []
    for (let nsu = ult + 1; nsu <= end; nsu++) {
      if (nsu === 137) {
        docs.push(`<docZip schema="desconhecido_v1.xsd" NSU="${pad(nsu)}"><foo>bar</foo></docZip>`)
      } else {
        docs.push(`<docZip schema="resNFe_v1.01.xsd" NSU="${pad(nsu)}">${resumoXml(nsu)}</docZip>`)
      }
    }
    return new Response(
      `<cStat>138</cStat><ultNSU>${pad(end)}</ultNSU><maxNSU>${pad(total)}</maxNSU>${docs.join('')}`,
    )
  }) as typeof fetch
}

describe('DF-e volume — backfill fatiado, 656 no meio, venenado em quarentena', () => {
  it('drena 600 itens em fatias com contabilidade fechada e retomada após 656', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-volume-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, { name: 'VOLUME LTDA', document: CNPJ, type: 'PJ' })
      const state = { calls: 0, sentUltNsu: [] as string[] }
      const fetchImpl = makeFetch(600, state)
      let clock = Date.parse('2026-12-01T10:00:00.000Z')
      const now = () => clock
      const sleep = async (ms: number) => {
        clock += ms
      }
      const baseOpts = {
        sleep,
        now,
        intervalMs: 1000,
        maxBatches: 2,
        pdfJobsPerSync: 0,
      }

      const totals = {
        recebidos: 0,
        novos: 0,
        upgrades: 0,
        duplicados: 0,
        quarentena: 0,
        docs: 0,
        eventos: 0,
      }
      let saw656 = false
      for (let guard = 0; guard < 40; guard++) {
        const res = await syncCompany(db, client.id, CNPJ, 'producao', fetchImpl, dir, baseOpts)
        totals.recebidos += res.qtdRecebidos ?? 0
        totals.novos += res.qtdDocsNovos ?? 0
        totals.upgrades += res.qtdDocsUpgrade ?? 0
        totals.duplicados += res.qtdDuplicados ?? 0
        totals.quarentena += res.qtdQuarentena ?? 0
        totals.docs += res.qtdDocumentos
        totals.eventos += res.qtdEventos
        if (res.erro?.startsWith('656')) {
          saw656 = true
          const ctrl = nsuRepo.get(db, client.id, CNPJ)
          expect(ctrl?.status).toBe('backoff')
          expect(ctrl?.ultNsu).toBe(pad(200))
          clock += 61 * 60_000 // expira o backoff de 1h
          continue
        }
        expect(res.erro).toBeUndefined()
        if (res.cStat === '137') break
        expect(res.hasMoreBatches).toBe(true)
      }

      expect(saw656).toBe(true)
      // Contabilidade fecha: recebidos = novos + upgrades + eventos + duplicados + quarentena
      expect(totals.recebidos).toBe(600)
      expect(
        totals.novos + totals.upgrades + totals.eventos + totals.duplicados + totals.quarentena,
      ).toBe(totals.recebidos)
      expect(totals.quarentena).toBe(1)
      expect(totals.docs).toBe(599)

      const allDocs = docRepo.listAllOrFiltered(db, { companyId: client.id })
      expect(allDocs).toHaveLength(599)
      expect(allDocs.every((d) => d.consultaCnpj === CNPJ)).toBe(true)
      expect(nsuRepo.get(db, client.id, CNPJ)?.ultNsu).toBe(pad(600))

      const inboxCounts = inboxRepo.counts(db, client.id)
      expect(inboxCounts.applied).toBe(599)
      expect(inboxCounts.quarantined).toBe(1)
      expect(inboxCounts.received).toBe(0)
      const quar = inboxRepo.listQuarantined(db, { companyId: client.id })
      expect(quar).toHaveLength(1)
      expect(quar[0]?.reasonCode).toBe('unclassified_document')
      expect(quar[0]?.nsu).toBe(pad(137))
      expect(existsSync(path.join(dir, quar[0]!.xmlPath))).toBe(true)

      // Fila de PDF: tudo pendente (sync com pdfJobsPerSync=0), drena em fatia.
      expect(jobsRepo.counts(db, client.id).pdfPending).toBe(599)
      const pdfRun = await processPdfJobs(db, dir, { companyId: client.id, limit: 3 })
      expect(pdfRun.completed).toBe(3)
      const oneOk = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .find((d) => d.pdfStatus === 'ok')
      expect(oneOk).toBeTruthy()
      expect(existsSync(path.join(dir, derivePdfRelativePath(oneOk!.xmlPath!)))).toBe(true)

      // Reentrega do primeiro lote (cursor resetado): tudo duplicado, nada novo.
      nsuRepo.upsert(db, client.id, CNPJ, { ultNsu: '000000000000000', status: 'idle' })
      const again = await syncCompany(db, client.id, CNPJ, 'producao', fetchImpl, dir, {
        ...baseOpts,
        maxBatches: 1,
      })
      expect(again.qtdDocumentos).toBe(0)
      expect(again.qtdDuplicados).toBe(50)
      expect(docRepo.listAllOrFiltered(db, { companyId: client.id })).toHaveLength(599)
    } finally {
      close()
    }
    // Runner do CI/máquina sob carga: 600 documentos com SQLite real passam
    // de 120 s; o teto maior evita falso vermelho sem esconder o resultado.
  }, 300_000)

  it('ciência: teto por invocação, ordem por janela de 10 dias, resto deferido', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-ciencia-limite-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const client = createClient(db, { name: 'CIENCIA LTDA', document: CNPJ, type: 'PJ' })
      for (let i = 1; i <= 12; i++) {
        docRepo.upsert(db, {
          companyId: client.id,
          chaveAcesso: chave55(1000 + i),
          modelo: '55',
          tipo: 'NF-e',
          status: 'RESUMO',
          emitenteCnpj: EMIT,
          emitenteNome: 'EMITENTE',
          destinatarioCnpj: CNPJ,
          numero: String(1000 + i),
          serie: '1',
          valorTotal: '100.00',
          // 6 recentes (dentro de 10 dias do relógio fake) + 6 antigas
          dataEmissao:
            i <= 6
              ? `2026-11-${String(20 + i).padStart(2, '0')}T09:00:00-03:00`
              : `2026-09-${String(i).padStart(2, '0')}T09:00:00-03:00`,
        })
      }
      const sent: Array<{ tpEvento: string; chave: string }> = []
      const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
        const body = String(init?.body ?? '')
        sent.push({
          tpEvento: body.match(/<tpEvento>(\d+)<\/tpEvento>/)?.[1] ?? '',
          chave: body.match(/<chNFe>(\d+)<\/chNFe>/)?.[1] ?? '',
        })
        return new Response('<cStat>135</cStat><xMotivo>Evento registrado</xMotivo>')
      }) as typeof fetch

      const fixedNow = Date.parse('2026-11-28T12:00:00.000Z')
      const count = await processarCiencia(
        db,
        client.id,
        CNPJ,
        'producao',
        { fetchImpl },
        {
          limit: 5,
          now: () => fixedNow,
        },
      )
      expect(count).toBe(5)
      expect(sent).toHaveLength(5)
      // Todas as 5 são da banda recente e tpEvento 210210 (sem 596)
      expect(sent.every((s) => s.tpEvento === '210210')).toBe(true)
      const recentChaves = new Set(Array.from({ length: 6 }, (_, i) => chave55(1001 + i)))
      expect(sent.every((s) => recentChaves.has(s.chave))).toBe(true)

      const remaining = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .filter((d) => d.status === 'RESUMO')
      expect(remaining).toHaveLength(7)

      // Segunda invocação drena o restante da banda recente (honrando o teto).
      const count2 = await processarCiencia(
        db,
        client.id,
        CNPJ,
        'producao',
        { fetchImpl },
        {
          limit: 1,
          now: () => fixedNow,
        },
      )
      expect(count2).toBe(1)
      expect(sent).toHaveLength(6)
    } finally {
      close()
    }
  })
})
