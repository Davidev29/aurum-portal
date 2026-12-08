import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import { matchesDfeDirecao } from '../../electron/main/dfe/dfe-direcao'

const CNPJ_A = '11222333000181'
const CNPJ_B = '12345678000195'
const EMIT_X = '12345678000199'
const DEST_Y = '44555666000177'

function chave(modelo: string, emitente: string, numero: number): string {
  return (
    `35` +
    `2601` +
    emitente +
    modelo +
    `001` +
    String(numero).padStart(9, '0') +
    `1` +
    `00000001` +
    `0`
  )
}

function seed(db: ReturnType<typeof createDatabase>['db']) {
  const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
  const b = createClient(db, { name: 'BETA S/A', document: CNPJ_B, type: 'PJ' })

  // 12 entradas (emit X -> dest A), 6 saídas (emit A -> dest Y), 4 ambas (emit B -> dest A)
  for (let i = 1; i <= 12; i++) {
    docRepo.upsert(db, {
      companyId: a.id,
      chaveAcesso: chave('55', EMIT_X, 100 + i),
      modelo: '55',
      tipo: 'NF-e',
      status: i % 3 === 0 ? 'COMPLETO' : 'RESUMO',
      emitenteCnpj: EMIT_X,
      emitenteNome: i === 1 ? 'FORNECEDOR AÇO LTDA' : 'FORNECEDOR X LTDA',
      destinatarioCnpj: CNPJ_A,
      destinatarioNome: 'ALPHA LTDA',
      numero: String(100 + i),
      serie: '1',
      valorTotal: '100.00',
      dataEmissao: i <= 6 ? '2026-11-20T10:00:00-03:00' : '2026-09-15T10:00:00-03:00',
    })
  }
  for (let i = 1; i <= 6; i++) {
    docRepo.upsert(db, {
      companyId: a.id,
      chaveAcesso: chave('55', CNPJ_A, 200 + i),
      modelo: '55',
      tipo: 'NF-e',
      status: 'COMPLETO',
      emitenteCnpj: CNPJ_A,
      emitenteNome: 'ALPHA LTDA',
      destinatarioCnpj: DEST_Y,
      destinatarioNome: 'CLIENTE Y LTDA',
      numero: String(200 + i),
      serie: '1',
      valorTotal: '250.50',
      cfop: '5102',
      dataEmissao: '2026-11-21T10:00:00-03:00',
    })
  }
  for (let i = 1; i <= 4; i++) {
    docRepo.upsert(db, {
      companyId: a.id,
      chaveAcesso: chave('55', CNPJ_B, 300 + i),
      modelo: '55',
      tipo: 'NF-e',
      status: 'RESUMO',
      emitenteCnpj: CNPJ_B,
      emitenteNome: 'BETA S/A',
      destinatarioCnpj: CNPJ_A,
      destinatarioNome: 'ALPHA LTDA',
      numero: String(300 + i),
      serie: '1',
      valorTotal: '75.25',
      dataEmissao: '2026-11-22T10:00:00-03:00',
    })
  }
  // NFC-e de saída + mesma chave arquivada também na empresa B (dedupe todas-empresas)
  docRepo.upsert(db, {
    companyId: a.id,
    chaveAcesso: chave('65', CNPJ_A, 400),
    modelo: '65',
    tipo: 'NFC-e',
    status: 'COMPLETO',
    emitenteCnpj: CNPJ_A,
    emitenteNome: 'ALPHA LTDA',
    destinatarioCnpj: DEST_Y,
    destinatarioNome: 'CONSUMIDOR FINAL',
    numero: '400',
    serie: '1',
    valorTotal: '50.00',
    dataEmissao: '2026-11-23T10:00:00-03:00',
  })
  const dupChave = chave('55', EMIT_X, 999)
  docRepo.upsert(db, {
    companyId: a.id,
    chaveAcesso: dupChave,
    modelo: '55',
    tipo: 'NF-e',
    status: 'RESUMO',
    emitenteCnpj: EMIT_X,
    emitenteNome: 'FORNECEDOR X LTDA',
    destinatarioCnpj: CNPJ_A,
    numero: '999',
    serie: '1',
    valorTotal: '10.00',
    dataEmissao: '2026-11-24T10:00:00-03:00',
  })
  const dupB = docRepo.upsert(db, {
    companyId: b.id,
    chaveAcesso: dupChave,
    modelo: '55',
    tipo: 'NF-e',
    status: 'COMPLETO',
    emitenteCnpj: EMIT_X,
    emitenteNome: 'FORNECEDOR X LTDA',
    destinatarioCnpj: CNPJ_A,
    numero: '999',
    serie: '1',
    valorTotal: '10.00',
    xmlPath: `dfe/${b.id}/${dupChave}.xml`,
    xmlHash: 'abc123',
    dataEmissao: '2026-11-24T10:00:00-03:00',
  })
  return { a, b, dupB }
}

function concatPages(
  db: ReturnType<typeof createDatabase>['db'],
  filter: docRepo.DfeDocumentsPageFilter,
  pageSize = 7,
) {
  const first = docRepo.listPaged(db, { ...filter, page: 1, pageSize })
  const ids = first.items.map((d) => d.id)
  for (let page = 2; page <= first.totalPages; page++) {
    const p = docRepo.listPaged(db, { ...filter, page, pageSize })
    expect(p.total).toBe(first.total)
    ids.push(...p.items.map((d) => d.id))
  }
  return { first, ids }
}

describe('DF-e paginação server-side — paridade com listAllOrFiltered', () => {
  it('concatena páginas idênticas ao oráculo (sem filtro, modelo, direção, datas, busca)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const { a } = seed(db)

      const cases: Array<{
        page: docRepo.DfeDocumentsPageFilter
        oracle: docRepo.DfeDocumentsFilter
      }> = [
        { page: { companyId: a.id }, oracle: { companyId: a.id } },
        { page: { companyId: a.id, modelo: '55' }, oracle: { companyId: a.id, modelo: '55' } },
        {
          page: { companyId: a.id, direcao: 'ENTRADA' },
          oracle: { companyId: a.id, direcao: 'ENTRADA' },
        },
        {
          page: { companyId: a.id, direcao: 'SAIDA' },
          oracle: { companyId: a.id, direcao: 'SAIDA' },
        },
        {
          page: { companyId: a.id, search: '11.222.333/0001-81' },
          oracle: { companyId: a.id, search: '11.222.333/0001-81' },
        },
        {
          page: { companyId: a.id, fromDate: '2026-09-01', toDate: '2026-09-30' },
          oracle: { companyId: a.id, fromDate: '2026-09-01', toDate: '2026-09-30' },
        },
        {
          page: { companyId: a.id, status: 'RESUMO' },
          oracle: { companyId: a.id, status: 'RESUMO' },
        },
      ]

      for (const c of cases) {
        const { first, ids } = concatPages(db, c.page)
        const oracleIds = docRepo.listAllOrFiltered(db, c.oracle).map((d) => d.id)
        expect(ids).toEqual(oracleIds)
        expect(first.total).toBe(oracleIds.length)
        expect(new Set(ids).size).toBe(ids.length)
      }
    } finally {
      close()
    }
  })

  it('totais, contadores de direção e filtros de contraparte', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-tot-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const { a } = seed(db)
      const oracleAll = docRepo.listAllOrFiltered(db, { companyId: a.id })
      const page = docRepo.listPaged(db, { companyId: a.id, pageSize: 5 })

      const expectedCents = oracleAll.reduce(
        (s, d) => s + (docRepo.parseValorCentavos(d.valorTotal) ?? 0),
        0,
      )
      expect(page.total).toBe(oracleAll.length)
      expect(page.baseTotal).toBe(oracleAll.length)
      expect(page.totalValueCents).toBe(expectedCents)
      expect(page.entradaCount).toBe(
        oracleAll.filter((d) => matchesDfeDirecao(d.direcao ?? 'INDETERMINADA', 'ENTRADA')).length,
      )
      expect(page.saidaCount).toBe(
        oracleAll.filter((d) => matchesDfeDirecao(d.direcao ?? 'INDETERMINADA', 'SAIDA')).length,
      )

      // Contraparte emitente (FORNECEDOR X) e destinatário (ALPHA)
      const byEmit = docRepo.listPaged(db, {
        companyId: a.id,
        emitenteParty: `cnpj:${EMIT_X}`,
        pageSize: 100,
      })
      expect(byEmit.total).toBe(13) // 12 entradas + duplicada 999
      const byDest = docRepo.listPaged(db, {
        companyId: a.id,
        destinatarioParty: `cnpj:${CNPJ_A}`,
        pageSize: 100,
      })
      const oracleDest = oracleAll.filter(
        (d) => d.destinatarioCnpj === CNPJ_A || d.tomadorCnpj === CNPJ_A,
      )
      expect(byDest.total).toBe(oracleDest.length)

      // Busca sem acento encontra nome acentuado (blob normalizado)
      const byAccent = docRepo.listPaged(db, { companyId: a.id, search: 'aco', pageSize: 100 })
      expect(byAccent.total).toBe(1)
      expect(byAccent.items[0]?.emitenteNome).toContain('AÇO')

      // Página além do fim: vazia, total preservado
      const beyond = docRepo.listPaged(db, { companyId: a.id, page: 999, pageSize: 15 })
      expect(beyond.items).toHaveLength(0)
      expect(beyond.total).toBe(oracleAll.length)

      // listIds = concatenação de páginas
      const ids = docRepo.listIdsFiltered(db, { companyId: a.id })
      expect(ids).toEqual(concatPages(db, { companyId: a.id }).ids)

      // DTO leve: sem rawResumoJson na página
      expect(page.items.every((d) => d.rawResumoJson === null)).toBe(true)
    } finally {
      close()
    }
  })

  it('todas as empresas: dedupe por chave prefere o COMPLETO arquivado', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-all-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const { dupB } = seed(db)
      const all = docRepo.listPaged(db, { pageSize: 100 })
      const dupRows = all.items.filter((d) => d.numero === '999')
      expect(dupRows).toHaveLength(1)
      expect(dupRows[0]?.id).toBe(dupB.id)
      // 24 docs da A + 1 da B - 1 duplicada dedupada = 24
      expect(all.total).toBe(24)
      expect(all.baseTotal).toBe(24)
    } finally {
      close()
    }
  })

  it('sem dest: SAIDA emitente=empresa e ENTRADA inferida da consulta na paginação', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-semdest-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      // SAIDA sem <dest>: emitente = empresa; consulta = empresa
      const saida = docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: chave('55', CNPJ_A, 501),
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_A,
        emitenteNome: 'ALPHA LTDA',
        consultaCnpj: CNPJ_A,
        numero: '501',
        serie: '1',
        valorTotal: '10.00',
        dataEmissao: '2026-11-21T10:00:00-03:00',
      })
      // ENTRADA inferida: sem <dest>, consulta = PF (≠ document PJ da empresa)
      const CPF_PF = '12345678901'
      const entrada = docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: chave('55', EMIT_X, 502),
        modelo: '55',
        tipo: 'NF-e',
        status: 'RESUMO',
        emitenteCnpj: EMIT_X,
        emitenteNome: 'FORNECEDOR X LTDA',
        consultaCnpj: CPF_PF,
        numero: '502',
        serie: '1',
        valorTotal: '20.00',
        dataEmissao: '2026-11-22T10:00:00-03:00',
      })

      const pageSaida = docRepo.listPaged(db, {
        companyId: a.id,
        direcao: 'SAIDA',
        pageSize: 100,
      })
      expect(pageSaida.items.map((d) => d.id)).toEqual([saida.id])
      expect(pageSaida.items[0]?.destinatarioCnpj).toBeNull()
      expect(pageSaida.items[0]?.tomadorCnpj).toBeNull()
      expect(pageSaida.saidaCount).toBe(1)

      const pageEntrada = docRepo.listPaged(db, {
        companyId: a.id,
        direcao: 'ENTRADA',
        pageSize: 100,
      })
      expect(pageEntrada.items.map((d) => d.id)).toEqual([entrada.id])
      expect(pageEntrada.entradaCount).toBe(1)
      // paridade com o oráculo não-paginado
      expect(
        docRepo.listAllOrFiltered(db, { companyId: a.id, direcao: 'ENTRADA' }).map((d) => d.id),
      ).toEqual([entrada.id])
      expect(
        docRepo.listAllOrFiltered(db, { companyId: a.id, direcao: 'SAIDA' }).map((d) => d.id),
      ).toEqual([saida.id])
    } finally {
      close()
    }
  })

  it('opções de contraparte do servidor (busca + selecionada sempre presente)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-pag-party-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      seed(db)
      const found = docRepo.listPartyOptions(db, { pole: 'emitente', search: 'fornecedor x' })
      expect(found.some((o) => o.id === `cnpj:${EMIT_X}`)).toBe(true)
      const withSelected = docRepo.listPartyOptions(db, {
        pole: 'destinatario',
        search: 'cliente y',
        selectedId: `cnpj:${DEST_Y}`,
        limit: 1,
      })
      expect(withSelected.some((o) => o.id === `cnpj:${DEST_Y}`)).toBe(true)
    } finally {
      close()
    }
  })
})
