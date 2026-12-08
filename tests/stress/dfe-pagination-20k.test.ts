import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeDocuments } from '../../electron/main/db/schema'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import { normalizeDfeSearchText } from '../../shared/dfe-direcao'

const EMIT = '12345678000199'
function cnpjWithCheckDigits(base8: string): string {
  const base = `${base8}0001`
  const check = (digits: string, fromWeight: number) => {
    let sum = 0
    let weight = fromWeight
    for (const ch of digits) {
      sum += Number(ch) * weight
      weight = weight === 2 ? 9 : weight - 1
    }
    const rem = sum % 11
    return rem < 2 ? 0 : 11 - rem
  }
  const d1 = check(base, 5)
  const d2 = check(`${base}${d1}`, 6)
  return `${base}${d1}${d2}`
}

const COMPANIES = ['11222333', '12345678', '44555666', '22334455'].map(cnpjWithCheckDigits)

function chave(numero: number): string {
  return (
    `35` + `2601` + EMIT + `55` + `001` + String(numero).padStart(9, '0') + `1` + `00000001` + `0`
  )
}

describe('DF-e stress — paginação server-side sobre 20.000 documentos', () => {
  it('primeira página, página profunda e filtro retornam rápido e corretos', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-20k-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const clients = COMPANIES.map((doc, i) =>
        createClient(db, { name: `EMPRESA ${i + 1} LTDA`, document: doc, type: 'PJ' }),
      )
      const baseTs = Date.parse('2026-01-01T00:00:00.000Z')
      const now = '2026-12-01T00:00:00.000Z'
      const rows: Array<typeof dfeDocuments.$inferInsert> = []
      for (let i = 1; i <= 20_000; i++) {
        const company = clients[i % clients.length]!
        const companyDoc = COMPANIES[i % COMPANIES.length]!
        const ts = baseTs + i * 1000
        const iso = new Date(ts).toISOString()
        const ymd = iso.slice(0, 10)
        rows.push({
          id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          companyId: company.id,
          chaveAcesso: chave(i),
          modelo: '55',
          tipo: 'NF-e',
          nsu: String(i),
          status: i % 4 === 0 ? 'COMPLETO' : 'RESUMO',
          emitenteCnpj: EMIT,
          emitenteNome: 'EMITENTE VOLUME LTDA',
          destinatarioCnpj: companyDoc,
          destinatarioNome: company.name,
          tomadorCnpj: companyDoc,
          tomadorNome: company.name,
          cfop: '5102',
          numero: String(i),
          serie: '1',
          valorTotal: '100.00',
          valorCentavos: 10_000,
          searchBlob: normalizeDfeSearchText(
            `${chave(i)} ${i} 1 5102 resumo 100.00 ${EMIT} emitente volume ltda ${companyDoc} ${company.name}`,
          ),
          sortTs: ts,
          emissionYmd: ymd,
          dataEmissao: iso,
          xmlPath: null,
          xmlHash: null,
          pdfStatus: 'pendente',
          consultaCnpj: companyDoc,
          createdAt: now,
          updatedAt: now,
        })
      }
      db.transaction((tx) => {
        for (let i = 0; i < rows.length; i += 1000) {
          tx.insert(dfeDocuments)
            .values(rows.slice(i, i + 1000))
            .run()
        }
      })

      const timeIt = <T>(fn: () => T): { result: T; ms: number } => {
        const t0 = Date.now()
        const result = fn()
        return { result, ms: Date.now() - t0 }
      }

      const first = timeIt(() => docRepo.listPaged(db, { page: 1, pageSize: 15 }))
      console.log(`[dfe-pag-20k] first page=${first.ms}ms`)
      expect(first.result.items).toHaveLength(15)
      expect(first.result.total).toBe(20_000)
      expect(first.ms).toBeLessThan(5_000)

      const deep = timeIt(() => docRepo.listPaged(db, { page: 1334, pageSize: 15 }))
      console.log(`[dfe-pag-20k] deep page=${deep.ms}ms items=${deep.result.items.length}`)
      expect(deep.result.items.length).toBe(20_000 - 1333 * 15)
      expect(deep.ms).toBeLessThan(5_000)

      const filtered = timeIt(() =>
        docRepo.listPaged(db, { search: 'emitente volume', page: 1, pageSize: 15 }),
      )
      console.log(`[dfe-pag-20k] filtered=${filtered.ms}ms total=${filtered.result.total}`)
      expect(filtered.result.total).toBe(20_000)

      const byCompany = docRepo.listPaged(db, {
        companyId: clients[0]!.id,
        page: 1,
        pageSize: 15,
      })
      expect(byCompany.total).toBe(5_000)

      const ids = docRepo.listIdsFiltered(db, { companyId: clients[0]!.id })
      expect(ids).toHaveLength(5_000)
      expect(new Set(ids).size).toBe(5_000)
    } finally {
      close()
    }
  }, 300_000)
})
