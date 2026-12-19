import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import type { DfeDocument } from '../../electron/main/dfe/repositories/dfe-documents'
import * as nfseRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import type { AppSettings } from '../../shared/types'
import { gerarRelatorioFiscal } from '../../electron/main/dfe/dfe-relatorios'
import {
  DFE_RELATORIO_MODELOS,
  agregarContrapartes,
  agregarOperacoes,
  agregarPorMes,
  agregarPorSituacao,
  agruparCompletude,
  agruparPorModelo,
  coletarDocumentos,
  descreverPeriodo,
  normalizeYmd,
  nomeArquivoRelatorio,
  rankingContrapartes,
  resumirOpcoes,
  type RelatorioDoc,
} from '../../electron/main/dfe/dfe-relatorios-dados'
import { montarRelatorioPdf } from '../../electron/main/dfe/dfe-relatorios-pdf'
import {
  GRAFICO_CORES,
  GRAFICO_PALETA,
  desenharBarrasHorizontais,
  desenharBarraSegmentada,
  desenharColunasMensais,
  desenharRosca,
} from '../../electron/main/dfe/dfe-relatorios-graficos'

const CNPJ_A = '11222333000181'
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

function novoBanco() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-rel-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const empresa = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
  return { db, close, empresa }
}

function seed(db: ReturnType<typeof createDatabase>['db'], empresaId: string) {
  const docs = [
    {
      chaveAcesso: chave('55', EMIT_X, 101),
      modelo: '55',
      status: 'COMPLETO',
      emitenteCnpj: EMIT_X,
      destinatarioCnpj: CNPJ_A,
      valorTotal: '100.00',
      dataEmissao: '2026-11-05T10:00:00-03:00',
      xmlPath: 'dfe/x/1.xml',
    },
    {
      chaveAcesso: chave('55', EMIT_X, 102),
      modelo: '55',
      status: 'RESUMO',
      emitenteCnpj: EMIT_X,
      destinatarioCnpj: CNPJ_A,
      valorTotal: '200.00',
      dataEmissao: '2026-11-18T10:00:00-03:00',
    },
    {
      chaveAcesso: chave('55', CNPJ_A, 103),
      modelo: '55',
      status: 'COMPLETO',
      emitenteCnpj: CNPJ_A,
      destinatarioCnpj: DEST_Y,
      valorTotal: '300.00',
      dataEmissao: '2026-10-02T10:00:00-03:00',
      xmlPath: 'dfe/x/3.xml',
    },
    {
      chaveAcesso: chave('55', CNPJ_A, 104),
      modelo: '55',
      status: 'CANCELADO',
      emitenteCnpj: CNPJ_A,
      destinatarioCnpj: DEST_Y,
      valorTotal: '400.00',
      dataEmissao: '2026-11-20T10:00:00-03:00',
      xmlPath: 'dfe/x/4.xml',
    },
    {
      chaveAcesso: chave('65', CNPJ_A, 105),
      modelo: '65',
      status: 'COMPLETO',
      emitenteCnpj: CNPJ_A,
      destinatarioCnpj: DEST_Y,
      valorTotal: '50.00',
      dataEmissao: '2026-11-23T10:00:00-03:00',
      xmlPath: 'dfe/x/5.xml',
    },
  ]
  for (const doc of docs) {
    docRepo.upsert(db, {
      companyId: empresaId,
      tipo: doc.modelo === '65' ? 'NFC-e' : 'NF-e',
      numero: doc.chaveAcesso.slice(25, 34),
      serie: '1',
      ...doc,
    })
  }
}

describe('relatório fiscal · dados', () => {
  it('normaliza datas inválidas para null (nunca inventa período)', () => {
    expect(normalizeYmd('2026-12-19')).toBe('2026-12-19')
    expect(normalizeYmd('2026-02-30')).toBeNull()
    expect(normalizeYmd('19/12/2026')).toBeNull()
    expect(normalizeYmd(undefined)).toBeNull()
  })

  it('descreve o período escolhido (intervalo, dias e acervo)', () => {
    expect(descreverPeriodo({ fromDate: '2026-11-01', toDate: '2026-11-30' })).toBe(
      '01/11/2026 a 30/11/2026',
    )
    expect(descreverPeriodo({ dates: ['2026-11-05'] })).toBe('05/11/2026')
    expect(descreverPeriodo({ dates: ['2026-11-05', '2026-11-18'] })).toContain('2 dias')
    expect(descreverPeriodo({})).toBe('Todo o acervo')
  })

  it('filtra por período, dias, modelo, direção, canceladas e sem XML', () => {
    const { db, close, empresa } = novoBanco()
    try {
      seed(db, empresa.id)
      const base = { companyId: empresa.id }
      const opcoes = { nfseEnabled: false }

      const novembro = coletarDocumentos(
        db,
        { ...base, fromDate: '2026-11-01', toDate: '2026-11-30' },
        opcoes,
      )
      expect(novembro).toHaveLength(4)

      const dia18 = coletarDocumentos(db, { ...base, dates: ['2026-11-18'] }, opcoes)
      expect(dia18).toHaveLength(1)
      expect(dia18[0]?.dataYmd).toBe('2026-11-18')

      const entradas = coletarDocumentos(db, { ...base, direcao: 'ENTRADA' }, opcoes)
      expect(entradas.every((d) => d.direcao === 'ENTRADA' || d.direcao === 'AMBAS')).toBe(true)
      expect(entradas).toHaveLength(2)

      const saidas = coletarDocumentos(db, { ...base, direcao: 'SAIDA' }, opcoes)
      expect(saidas.every((d) => d.direcao === 'SAIDA' || d.direcao === 'AMBAS')).toBe(true)
      expect(saidas).toHaveLength(3)

      const semCanceladas = coletarDocumentos(db, { ...base, incluirCanceladas: false }, opcoes)
      expect(semCanceladas.some((d) => d.status === 'CANCELADO')).toBe(false)

      const somenteComXml = coletarDocumentos(db, { ...base, incluirSemXml: false }, opcoes)
      expect(somenteComXml.every((d) => !d.semXml)).toBe(true)
      expect(somenteComXml.some((d) => d.status === 'RESUMO')).toBe(false)

      const nfce = coletarDocumentos(db, { ...base, modelos: ['65'] }, opcoes)
      expect(nfce).toHaveLength(1)
      expect(nfce[0]?.modelo).toBe('65')
    } finally {
      close()
    }
  })

  it('resume as opções por modelo e direção com estimativa de páginas', () => {
    const { db, close, empresa } = novoBanco()
    try {
      seed(db, empresa.id)
      const resumo = resumirOpcoes(
        db,
        { companyId: empresa.id, fromDate: '2026-11-01', toDate: '2026-11-30' },
        { nfseEnabled: false },
      )
      expect(resumo.company?.name).toBe('ALPHA LTDA')
      expect(resumo.total).toBe(4)
      expect(resumo.direcao.todas).toBe(4)
      const nfe = resumo.modelos.find((m) => m.modelo === '55')
      const nfce = resumo.modelos.find((m) => m.modelo === '65')
      expect(nfe?.documentos).toBe(3)
      expect(nfe?.semXml).toBe(1)
      expect(nfce?.documentos).toBe(1)
      expect(resumo.modelos.some((m) => m.modelo === 'nfse')).toBe(false)
      // 3 (capa + resumo/tabelas) + 2 modelos com documentos no mínimo
      expect(resumo.estimativaPaginas).toBe(5)
      expect(resumo.valorCentavos).toBe(100_00 + 200_00 + 400_00 + 50_00)
    } finally {
      close()
    }
  })

  it('agrupa na ordem fixa do catálogo e respeita a ordem escolhida', () => {
    const docs = [
      fakeDoc({ modelo: '55', chave: chave('55', EMIT_X, 2), dataYmd: '2026-11-18' }),
      fakeDoc({ modelo: '65', chave: chave('65', EMIT_X, 3), dataYmd: '2026-11-20' }),
      fakeDoc({ modelo: '55', chave: chave('55', EMIT_X, 1), dataYmd: '2026-11-05' }),
    ]
    const asc = agruparPorModelo(docs)
    expect(asc.map((g) => g.meta.id)).toEqual(['55', '65'])
    expect(asc[0]?.docs.map((d) => d.dataYmd)).toEqual(['2026-11-05', '2026-11-18'])
    const desc = agruparPorModelo(docs, 'desc')
    expect(desc[0]?.docs.map((d) => d.dataYmd)).toEqual(['2026-11-18', '2026-11-05'])
  })

  it('monta nome de arquivo previsível sem acento nem espaço', () => {
    const nome = nomeArquivoRelatorio(
      'Alfa Serviços LTDA',
      { companyId: 'x', fromDate: '2026-11-01', toDate: '2026-11-30' },
      new Date(2026, 11, 19, 14, 5),
    )
    expect(nome).toMatch(/^Relatorio-Documentos-Fiscais-Alfa-Servicos-LTDA-2026-11-01--2026-11-30-/)
    expect(nome.endsWith('.pdf')).toBe(true)
    expect(nome).not.toMatch(/[^\w.-]/)
  })
})

function fakeDoc(
  overrides: Partial<RelatorioDoc> & { modelo: string },
  partes: {
    emitenteNome?: string
    emitenteCnpj?: string
    destinatarioNome?: string
    destinatarioCnpj?: string
    tomadorNome?: string
    tomadorCnpj?: string
  } = {},
): RelatorioDoc {
  const doc = {
    id: `id-${overrides.chave ?? overrides.modelo}`,
    companyId: 'empresa-1',
    chaveAcesso:
      overrides.chave ??
      '11222333000181550010000000011000000010000000001'.slice(0, 44).padEnd(44, '0'),
    modelo: overrides.modelo,
    tipo: 'NF-e',
    nsu: '000000000000001',
    status: overrides.status ?? 'COMPLETO',
    emitenteCnpj: partes.emitenteCnpj ?? EMIT_X,
    emitenteNome: partes.emitenteNome ?? 'FORNECEDOR X LTDA',
    destinatarioCnpj: partes.destinatarioCnpj ?? CNPJ_A,
    destinatarioNome: partes.destinatarioNome ?? 'ALPHA LTDA',
    tomadorCnpj: partes.tomadorCnpj ?? null,
    tomadorNome: partes.tomadorNome ?? null,
    cfop: '5102',
    numero: overrides.numero ?? '123',
    serie: '1',
    valorTotal: '100.00',
    dataEmissao: '2026-11-10T10:00:00-03:00',
    xmlPath: overrides.semXml ? null : 'dfe/x/1.xml',
    xmlHash: null,
    rawResumoJson: null,
    createdAt: '2026-11-10T10:00:00-03:00',
    updatedAt: '2026-11-10T10:00:00-03:00',
  } as unknown as DfeDocument
  const base: RelatorioDoc = {
    origem: 'dfe',
    modelo: overrides.modelo,
    chave: doc.chaveAcesso,
    numero: doc.numero,
    serie: doc.serie,
    direcao: 'ENTRADA',
    dataYmd: '2026-11-10',
    valorCentavos: 10_000,
    semXml: false,
    status: doc.status,
    doc,
  }
  return { ...base, ...overrides }
}

describe('relatório fiscal · agregações das operações', () => {
  it('conta emitidas, recebidas, canceladas e sem XML sem perder nenhuma operação', () => {
    const docs = [
      fakeDoc({ modelo: '55', direcao: 'ENTRADA' }),
      fakeDoc({ modelo: '55', direcao: 'SAIDA', valorCentavos: 2_000 }),
      fakeDoc({ modelo: '65', direcao: 'AMBAS', valorCentavos: 3_000 }),
      fakeDoc({ modelo: '55', direcao: 'INDETERMINADA', semXml: true, status: 'RESUMO' }),
      fakeDoc({ modelo: '55', direcao: 'SAIDA', status: 'CANCELADO', valorCentavos: 4_000 }),
    ]
    const agg = agregarOperacoes(docs)
    expect(agg.documentos).toBe(5)
    expect(agg.entrada).toBe(2) // ENTRADA + AMBAS
    expect(agg.saida).toBe(3) // SAIDA + AMBAS + SAIDA cancelada
    expect(agg.ambas).toBe(1)
    expect(agg.semDirecao).toBe(1)
    expect(agg.semXml).toBe(1)
    expect(agg.canceladas).toBe(1)
    expect(agg.valorCentavos).toBe(10_000 + 2_000 + 3_000 + 10_000 + 4_000)
  })

  it('agrupa por mês e por situação em ordem estável', () => {
    const docs = [
      fakeDoc({ modelo: '55', dataYmd: '2026-11-18', status: 'COMPLETO' }),
      fakeDoc({ modelo: '55', dataYmd: '2026-10-05', status: 'RESUMO', valorCentavos: 2_000 }),
      fakeDoc({ modelo: '55', dataYmd: '2026-11-02', status: 'COMPLETO', valorCentavos: 3_000 }),
    ]
    expect(agregarPorMes(docs).map((m) => [m.mes, m.documentos, m.valorCentavos])).toEqual([
      ['2026-10', 1, 2_000],
      ['2026-11', 2, 13_000],
    ])
    expect(agregarPorSituacao(docs).map((s) => [s.status, s.documentos])).toEqual([
      ['COMPLETO', 2],
      ['RESUMO', 1],
    ])
  })

  it('ranqueia contrapartes pelo papel da empresa na operação', () => {
    const docs = [
      fakeDoc({ modelo: '55', direcao: 'ENTRADA' }),
      fakeDoc({ modelo: '55', direcao: 'ENTRADA' }),
      fakeDoc({ modelo: '55', direcao: 'SAIDA' }),
    ]
    const contrapartes = agregarContrapartes(docs)
    expect(contrapartes.find((c) => c.papel === 'Emitente')?.documentos).toBe(2)
    expect(contrapartes.find((c) => c.papel === 'Destinatário')?.documentos).toBe(1)
  })

  it('ranqueia por valor no polo pedido: de quem comprou e para quem emitiu', () => {
    const docs = [
      fakeDoc(
        { modelo: '55', direcao: 'ENTRADA', valorCentavos: 10_000 },
        { emitenteNome: 'FORNECEDOR A', emitenteCnpj: '11111111000111' },
      ),
      fakeDoc(
        { modelo: '55', direcao: 'ENTRADA', valorCentavos: 25_000 },
        { emitenteNome: 'FORNECEDOR B', emitenteCnpj: '22222222000122' },
      ),
      fakeDoc(
        { modelo: '55', direcao: 'ENTRADA', valorCentavos: 40_000 },
        { emitenteNome: 'FORNECEDOR A', emitenteCnpj: '11111111000111' },
      ),
      fakeDoc(
        { modelo: '55', direcao: 'SAIDA', valorCentavos: 90_000 },
        { destinatarioNome: 'CLIENTE Z', destinatarioCnpj: '33333333000133' },
      ),
    ]
    const compras = rankingContrapartes(docs, 'entrada', 1)
    expect(compras.itens[0]?.nome).toBe('FORNECEDOR A')
    expect(compras.itens[0]?.valorCentavos).toBe(50_000)
    // O restante não desaparece: vai agregado.
    expect(compras.outros).toEqual({ documentos: 1, valorCentavos: 25_000 })

    const vendas = rankingContrapartes(docs, 'saida', 5)
    expect(vendas.itens[0]?.nome).toBe('CLIENTE Z')
    expect(vendas.itens[0]?.valorCentavos).toBe(90_000)
    expect(vendas.outros).toBeNull()
  })

  it('resume a completude do acervo (com XML, sem XML e cancelados)', () => {
    const docs = [
      fakeDoc({ modelo: '55' }),
      fakeDoc({ modelo: '55', semXml: true, status: 'RESUMO' }),
      fakeDoc({ modelo: '55', status: 'CANCELADO' }),
      fakeDoc({ modelo: '55', semXml: true, status: 'COLETANDO' }),
    ]
    expect(agruparCompletude(docs)).toEqual([
      { id: 'comXml', label: 'Com XML', documentos: 1 },
      { id: 'semXml', label: 'Sem XML (chave)', documentos: 2 },
      { id: 'cancelados', label: 'Cancelados', documentos: 1 },
    ])
  })
})

describe('relatório fiscal · composição do PDF', () => {
  it('estrutura as operações por modelo e carimba a contagem real de páginas', async () => {
    const docs55 = [
      fakeDoc({ modelo: '55', chave: chave('55', EMIT_X, 1), direcao: 'ENTRADA' }),
      fakeDoc({
        modelo: '55',
        chave: chave('55', EMIT_X, 2),
        semXml: true,
        status: 'RESUMO',
        direcao: 'SAIDA',
      }),
    ]
    const docs65 = [
      fakeDoc({
        modelo: '65',
        chave: chave('65', CNPJ_A, 3),
        valorCentavos: 5_000,
        direcao: 'SAIDA',
      }),
    ]
    const grupos = [docs55, docs65].map((lista) => ({
      meta: DFE_RELATORIO_MODELOS.find((m) => m.id === lista[0]!.modelo)!,
      docs: lista,
    }))

    const resultado = await montarRelatorioPdf({
      empresa: { name: 'ALPHA LTDA', document: CNPJ_A },
      filtros: {
        periodoLabel: '01/11/2026 a 30/11/2026',
        direcaoLabel: 'Entradas e saídas',
        direcao: 'ALL',
        modelosLabel: 'Todos os modelos',
        incluirSemXml: true,
        incluirCanceladas: true,
        ordem: 'asc',
      },
      grupos,
      detalharOperacoes: true,
      geradoEm: new Date(2026, 11, 19, 10, 0),
    })

    expect(resultado.documentos).toBe(3)
    expect(resultado.recebidas).toBe(1)
    expect(resultado.emitidas).toBe(2) // a nota em resumo também é de saída
    expect(resultado.semXml).toBe(1)
    expect(resultado.valorCentavos).toBe(25_000)
    expect(resultado.truncado).toBe(false)
    expect(resultado.porModelo).toEqual([
      {
        modelo: '55',
        label: 'NF-e',
        documentos: 2,
        entrada: 1,
        saida: 1,
        semXml: 1,
        valorCentavos: 20_000,
      },
      {
        modelo: '65',
        label: 'NFC-e',
        documentos: 1,
        entrada: 0,
        saida: 1,
        semXml: 0,
        valorCentavos: 5_000,
      },
    ])
    expect(resultado.pageCount).toBeGreaterThanOrEqual(5)
    const pdf = await PDFDocument.load(resultado.bytes)
    expect(pdf.getPageCount()).toBe(resultado.pageCount)
  })

  it('limita a lista detalhada e marca o relatório como truncado', async () => {
    const docs = Array.from({ length: 6 }, (_, i) =>
      fakeDoc({ modelo: '55', chave: chave('55', EMIT_X, 10 + i) }),
    )
    const resultado = await montarRelatorioPdf({
      empresa: { name: 'ALPHA LTDA', document: CNPJ_A },
      filtros: {
        periodoLabel: 'Todo o acervo',
        direcaoLabel: 'Entradas e saídas',
        direcao: 'ALL',
        modelosLabel: 'NF-e',
        incluirSemXml: true,
        incluirCanceladas: true,
        ordem: 'asc',
      },
      grupos: [{ meta: DFE_RELATORIO_MODELOS[0]!, docs }],
      detalharOperacoes: true,
      maxDetailRows: 3,
      geradoEm: new Date(2026, 11, 19, 10, 0),
    })
    // As agregações contam todas; só a lista detalhada é limitada.
    expect(resultado.documentos).toBe(6)
    expect(resultado.omitidos).toBe(3)
    expect(resultado.truncado).toBe(true)
  })

  it('acrescenta exatamente uma página de painel visual quando os gráficos estão ligados', async () => {
    const grupos = [
      {
        meta: DFE_RELATORIO_MODELOS[0]!,
        docs: [
          fakeDoc({ modelo: '55' }),
          fakeDoc({ modelo: '55', chave: chave('55', EMIT_X, 77) }),
        ],
      },
    ]
    const base = {
      empresa: { name: 'ALPHA LTDA', document: CNPJ_A },
      filtros: {
        periodoLabel: 'Todo o acervo',
        direcaoLabel: 'Entradas e saídas',
        direcao: 'ALL' as const,
        modelosLabel: 'NF-e',
        incluirSemXml: true,
        incluirCanceladas: true,
        ordem: 'asc' as const,
      },
      grupos,
      detalharOperacoes: false,
      geradoEm: new Date(2026, 11, 19, 10, 0),
    }
    const comGraficos = await montarRelatorioPdf({ ...base, incluirGraficos: true })
    const semGraficos = await montarRelatorioPdf({ ...base, incluirGraficos: false })
    expect(comGraficos.pageCount).toBe(semGraficos.pageCount + 1)
    expect(comGraficos.documentos).toBe(semGraficos.documentos)
  })
})

describe('relatório fiscal · gráficos vetoriais', () => {
  it('desenha todos os tipos com dados reais e com séries vazias', async () => {
    const pdf = await PDFDocument.create()
    const page = pdf.addPage([595.28, 841.89])
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
    const ctx = { page, font, bold, x: 40, y: 500, w: 300, h: 160 }

    desenharBarrasHorizontais(
      ctx,
      [
        { label: 'EMPRESA MUITO LONGA PARA TESTAR TRUNCAMENTO', valor: 123_400 },
        { label: 'B', valor: 50_000 },
      ],
      { cor: GRAFICO_CORES.recebidas, vazio: 'Sem dados', rodape: '+ 2 operações' },
    )
    desenharColunasMensais(ctx, [
      { mes: '2026-11', documentos: 3, entrada: 2, saida: 1, valorCentavos: 1_000 },
      { mes: 'sem-data', documentos: 1, entrada: 0, saida: 1, valorCentavos: 0 },
    ])
    desenharRosca(ctx, [
      { label: 'NF-e', valor: 4, cor: GRAFICO_PALETA[0]! },
      { label: 'NFS-e', valor: 2, cor: GRAFICO_PALETA[1]! },
    ])
    desenharBarraSegmentada(ctx, [
      { label: 'Com XML', valor: 4, cor: GRAFICO_CORES.recebidas },
      { label: 'Sem XML', valor: 2, cor: GRAFICO_CORES.amber },
    ])

    // Séries vazias nunca quebram a geração.
    desenharBarrasHorizontais(ctx, [], { cor: GRAFICO_CORES.emitidas, vazio: 'Sem dados' })
    desenharColunasMensais(ctx, [])
    desenharRosca(ctx, [])
    desenharBarraSegmentada(ctx, [])

    const bytes = await pdf.save()
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1)
  })
})

describe('relatório fiscal · ponta a ponta (acervo no banco)', () => {
  it('estrutura DF-e e NFS-e, mantém notas sem XML nas contagens e devolve o PDF real', async () => {
    const { db, close, empresa } = novoBanco()
    try {
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: chave('55', EMIT_X, 201),
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: EMIT_X,
        emitenteNome: 'FORNECEDOR X LTDA',
        destinatarioCnpj: CNPJ_A,
        destinatarioNome: 'ALPHA LTDA',
        numero: '201',
        serie: '1',
        valorTotal: '100.00',
        dataEmissao: '2026-11-05T10:00:00-03:00',
        xmlPath: 'acervo/201.xml',
      })
      docRepo.upsert(db, {
        companyId: empresa.id,
        chaveAcesso: chave('55', EMIT_X, 202),
        modelo: '55',
        tipo: 'NF-e',
        status: 'RESUMO',
        emitenteCnpj: EMIT_X,
        emitenteNome: 'FORNECEDOR X LTDA',
        destinatarioCnpj: CNPJ_A,
        destinatarioNome: 'ALPHA LTDA',
        numero: '202',
        serie: '1',
        valorTotal: '200.00',
        dataEmissao: '2026-11-18T10:00:00-03:00',
      })
      nfseRepo.upsert(db, {
        clientId: empresa.id,
        chaveAcesso: `NFS${'1'.repeat(47)}`,
        competencia: '2026-11',
        direcao: 'saida',
        tipoDocumento: 'nfse',
        valorCentavos: 5_000,
        emitenteNome: 'ALPHA LTDA',
        situacao: 'coletada',
      })

      const resultado = await gerarRelatorioFiscal({
        db,
        settings: { nfseModuleEnabled: true } as unknown as AppSettings,
        filtro: { companyId: empresa.id, fromDate: '2026-11-01', toDate: '2026-11-30' },
      })

      expect(resultado.documentos).toBe(3)
      // NF-e em resumo + NFS-e sem XML: as duas entram nas contagens pela chave.
      expect(resultado.semXml).toBe(2)
      expect(resultado.recebidas).toBe(2)
      expect(resultado.emitidas).toBe(1)
      expect(resultado.porModelo.map((m) => m.modelo)).toEqual(['55', 'nfse'])
      expect(resultado.valorCentavos).toBe(10_000 + 20_000 + 5_000)
      expect(resultado.filename).toMatch(
        /^Relatorio-Documentos-Fiscais-ALPHA-LTDA-2026-11-01--2026-11-30-/,
      )
      const pdf = await PDFDocument.load(Buffer.from(resultado.pdfBase64, 'base64'))
      expect(pdf.getPageCount()).toBe(resultado.pageCount)
    } finally {
      close()
    }
  })
})
