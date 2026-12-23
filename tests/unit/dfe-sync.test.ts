import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { syncCompany, sanitizeError } from '../../electron/main/dfe/dfe-sync'

describe('DF-e sync — backoff, intervalo e lock', () => {
  it('F1: sanitizeError mascara chave de 44 dígitos como o sanitizador do portal', () => {
    const chave = '35261211222333000181550010000005011000000100'
    const msg = sanitizeError(
      new Error(`falha na chave ${chave} do CNPJ 11222333000181`),
      '11222333000181',
    )
    expect(msg).not.toContain(chave)
    expect(msg).not.toContain('11222333000181')
    expect(msg).toContain('[REDACTED]')
  })
  it('respeita backoff, intervalo e lock por CNPJ', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-'))
    const { db } = createDatabase(path.join(dir, 'test.db'))
    const client = createClient(db, { name: 'Empresa', document: '11222333000181', type: 'PJ' })
    const cnpj = '11222333000181'
    const sleepCalls: number[] = []
    const clock = { t: 1000 }
    const now = () => clock.t
    const sleep = async (ms: number) => {
      sleepCalls.push(ms)
      clock.t += ms
    }

    let calls = 0
    const fetchImpl = (async () => {
      calls++
      if (calls === 1) {
        return new Response(
          `<cStat>138</cStat><ultNSU>000000000000050</ultNSU><maxNSU>000000000000050</maxNSU>${Array.from(
            { length: 50 },
            (_, i) => `<docZip NSU="${i + 1}" schema="resNFe_v1.00"><x></x></docZip>`,
          ).join('')}`,
        )
      }
      return new Response(
        '<cStat>137</cStat><ultNSU>000000000000060</ultNSU><maxNSU>000000000000060</maxNSU>',
      )
    }) as typeof fetch

    const res = await syncCompany(db, client.id, cnpj, 'homologacao', fetchImpl, dir, {
      sleep,
      now,
      intervalMs: 1000,
    })
    expect(['137', '138']).toContain(res.cStat)
    expect(sleepCalls).toContain(1000)

    nsuRepo.upsert(
      db,
      client.id,
      cnpj,
      {
        status: 'backoff',
        backoffUntil: new Date(now() + 60_000).toISOString(),
      },
      'homologacao',
    )
    const res2 = await syncCompany(db, client.id, cnpj, 'homologacao', fetchImpl, dir, {
      sleep,
      now,
    })
    expect(res2.erro).toBe('backoff')

    let release!: () => void
    const blocker = new Promise<void>((r) => {
      release = r
    })
    const slowFetch = (async () => {
      await blocker
      return new Response('<cStat>137</cStat><ultNSU>1</ultNSU><maxNSU>1</maxNSU>')
    }) as typeof fetch
    const p = syncCompany(db, client.id, cnpj, 'homologacao', slowFetch, dir, { sleep, now })
    nsuRepo.upsert(db, client.id, cnpj, { status: 'idle', backoffUntil: null }, 'homologacao')
    const res3 = await syncCompany(db, client.id, cnpj, 'homologacao', fetchImpl, dir, {
      sleep,
      now,
    })
    expect(res3.erro).toBe('sync already running for this cnpj')
    release()
    await p
  })

  it('syncAllCompanies emite progresso em tempo real, salva campos estendidos e gera DANFE PDF', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-all-'))
    const { db } = createDatabase(path.join(dir, 'test.db'))
    const client = createClient(db, {
      name: 'Empresa Destinataria LTDA',
      document: '11222333000181',
      type: 'PJ',
    })
    const { syncAllCompanies } = await import('../../electron/main/dfe/dfe-sync')
    const docRepo = await import('../../electron/main/dfe/repositories/dfe-documents')
    const { generateDfePdf } = await import('../../electron/main/dfe/dfe-pdf')

    const progressEvents: Array<{ phase: string; locatedCount: number; savedCount: number }> = []
    const changedCompanies: string[] = []

    const resumoXml = `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>35260112345678000199550010000000421000000420</chNFe><CNPJ>12345678000199</CNPJ><xNome>EMITENTE PARCEIRO LTDA</xNome><dhEmi>2026-02-10T09:00:00-03:00</dhEmi><vNF>890.50</vNF><cSitNFe>1</cSitNFe></resNFe>`
    const b64 = Buffer.from(resumoXml, 'utf8').toString('base64')

    const fetchImpl = (async () => {
      return new Response(
        `<cStat>138</cStat><ultNSU>000000000000001</ultNSU><maxNSU>000000000000001</maxNSU><docZip schema="resNFe_v1.01.xsd" NSU="000000000000001">${b64}</docZip>`,
      )
    }) as typeof fetch

    const result = await syncAllCompanies(db, null, {
      rootPath: dir,
      fetchImpl,
      intervalMs: 1,
      companyDelayMs: 1,
      onProgress: (ev) => {
        progressEvents.push({
          phase: ev.phase,
          locatedCount: ev.locatedCount,
          savedCount: ev.savedCount,
        })
      },
      onCompanyChanged: (cid) => {
        changedCompanies.push(cid)
      },
    })

    expect(result.totalCompanies).toBe(1)
    expect(result.locatedCount).toBe(1)
    expect(result.savedCount).toBe(1)
    expect(progressEvents.some((e) => e.phase === 'locating')).toBe(true)
    expect(progressEvents.some((e) => e.phase === 'saving' && e.savedCount === 1)).toBe(true)
    expect(progressEvents.some((e) => e.phase === 'completed')).toBe(true)
    expect(changedCompanies).toContain(client.id)

    const allDocs = docRepo.listAllOrFiltered(db, {})
    expect(allDocs).toHaveLength(1)
    const doc = allDocs[0]!
    expect(doc.emitenteCnpj).toBe('12345678000199')
    expect(doc.emitenteNome).toBe('EMITENTE PARCEIRO LTDA')
    expect(doc.destinatarioCnpj).toBe('11222333000181')
    expect(doc.destinatarioNome).toBe('Empresa Destinataria LTDA')
    expect(doc.tomadorCnpj).toBe('11222333000181')
    expect(doc.numero).toBe('42')
    expect(doc.serie).toBe('1')

    const pdfBytes = await generateDfePdf(doc, resumoXml)
    expect(pdfBytes.byteLength).toBeGreaterThan(500)
    expect(Buffer.from(pdfBytes.subarray(0, 5)).toString('utf8')).toBe('%PDF-')
  })
})
