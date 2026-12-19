import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import {
  SigaFonteNaoCalibradaError,
  executarColetaSiga,
  type SigaXlsxArquivo,
} from '../../electron/main/dfe/dfe-siga-coleta'
import {
  chaveNFeDVValido,
  dvEsperadoChave,
  parseSigaItens,
  parseSigaXlsx,
  SigaXlsxError,
} from '../../electron/main/dfe/dfe-siga-xlsx'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'

const CNPJ = '11222333000181'
const OUTRO_CNPJ = '99888777000166'

function montarChave(emitente: string, modelo = '55', aamm = '2612', numero = '000000001'): string {
  const base43 = `35${aamm}${emitente}${modelo}001${numero}1${'00000001'}`
  expect(base43).toHaveLength(43)
  return base43 + String(dvEsperadoChave(base43))
}

/** ZIP mínimo (store) legível por extractZipEntries — CRC ignorado pelo leitor. */
function montarZip(entries: Array<{ nome: string; dados: string }>): Buffer {
  const partes: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const { nome, dados } of entries) {
    const nomeBuf = Buffer.from(nome, 'utf8')
    const dadosBuf = Buffer.from(dados, 'utf8')
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 8) // store
    local.writeUInt32LE(0, 14) // crc (ignorado pelo leitor do repo)
    local.writeUInt32LE(dadosBuf.length, 18)
    local.writeUInt32LE(dadosBuf.length, 22)
    local.writeUInt16LE(nomeBuf.length, 26)
    partes.push(local, nomeBuf, dadosBuf)

    const cd = Buffer.alloc(46)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(0, 10)
    cd.writeUInt32LE(dadosBuf.length, 20)
    cd.writeUInt32LE(dadosBuf.length, 24)
    cd.writeUInt16LE(nomeBuf.length, 28)
    cd.writeUInt32LE(offset, 42)
    central.push(cd, nomeBuf)
    offset += 30 + nomeBuf.length + dadosBuf.length
  }
  const cdInicio = offset
  const cdTamanho = central.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdTamanho, 12)
  eocd.writeUInt32LE(cdInicio, 16)
  return Buffer.concat([...partes, ...central, eocd])
}

const WORKBOOK = '<?xml version="1.0"?><workbook xmlns:r="urn:x"></workbook>'
const RELS = '<?xml version="1.0"?><Relationships></Relationships>'

function escaparXml(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function linhaInline(numero: number, valores: string[]): string {
  const celulas = valores
    .map((v, i) => {
      const col = String.fromCharCode(65 + i)
      return `<c r="${col}${numero}" t="inlineStr"><is><t>${escaparXml(v)}</t></is></c>`
    })
    .join('')
  return `<row r="${numero}">${celulas}</row>`
}

/** XLSX no formato EXATO do "Baixar Tabela" de Indicadores inspecionado (POI/inlineStr). */
function xlsxIndicadores(): Buffer {
  const cabecalho = [
    'mês',
    'tipo',
    'qtd NF-e emitidas',
    'valor R$ NF-e emitidas',
    'qtd NF-e emitidas autorizadas',
    'qtd% NF-e emitidas autorizadas',
    'valor R$ NF-e emitidas autorizadas',
    'qtd NF-e emitidas canceladas',
    'qtd% NF-e emitidas canceladas',
    'valor R$ NF-e emitidas canceladas',
    'qtd NF-e emitidas denegadas',
    'qtd% NF-e emitidas denegadas',
    'valor R$ NF-e emitidas denegadas',
  ]
  const janInterna = [
    'Janeiro',
    'Interna',
    '200',
    '123.605,77',
    '197',
    '98,50',
    '120.986,77',
    '3',
    '1,50',
    '2.619,00',
    '0',
    '0,00',
    '0,00',
  ]
  const janExterna = [
    'Janeiro',
    'Externa',
    '0',
    '0,00',
    '0',
    '-',
    '0,00',
    '0',
    '-',
    '0,00',
    '0',
    '0,00',
    '0,00',
  ]
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${linhaInline(1, cabecalho)}${linhaInline(2, janInterna)}${linhaInline(3, janExterna)}</sheetData></worksheet>`
  return montarZip([
    { nome: 'xl/workbook.xml', dados: WORKBOOK },
    { nome: 'xl/_rels/workbook.xml.rels', dados: RELS },
    { nome: 'xl/worksheets/sheet1.xml', dados: sheet },
  ])
}

interface LinhaAnalitica {
  chave: string
  situacao: string
  valor: string
  chaveNumerica?: boolean
}

/** XLSX analítico sintético via sharedStrings (colunas a calibrar na sessão real). */
function xlsxAnalitico(linhas: LinhaAnalitica[]): Buffer {
  const shared: string[] = []
  const idx = new Map<string, number>()
  const sIdx = (t: string): number => {
    const existente = idx.get(t)
    if (existente != null) return existente
    const i = shared.length
    shared.push(t)
    idx.set(t, i)
    return i
  }
  const cab = ['Chave de Acesso', 'Situação', 'Valor R$'].map(sIdx)
  const rows: string[] = [
    `<row r="1">${cab.map((n, i) => `<c r="${String.fromCharCode(65 + i)}1" t="s"><v>${n}</v></c>`).join('')}</row>`,
  ]
  linhas.forEach((l, i) => {
    const num = i + 2
    const celChave = l.chaveNumerica
      ? `<c r="A${num}"><v>${l.chave}</v></c>`
      : `<c r="A${num}" t="s"><v>${sIdx(l.chave)}</v></c>`
    rows.push(
      `<row r="${num}">${celChave}<c r="B${num}" t="s"><v>${sIdx(l.situacao)}</v></c><c r="C${num}" t="s"><v>${sIdx(l.valor)}</v></c></row>`,
    )
  })
  const sharedXml = `<?xml version="1.0"?><sst>${shared.map((s) => `<si><t>${escaparXml(s)}</t></si>`).join('')}</sst>`
  const sheet = `<?xml version="1.0"?><worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`
  return montarZip([
    { nome: 'xl/workbook.xml', dados: WORKBOOK },
    { nome: 'xl/_rels/workbook.xml.rels', dados: RELS },
    { nome: 'xl/sharedStrings.xml', dados: sharedXml },
    { nome: 'xl/worksheets/sheet1.xml', dados: sheet },
  ])
}

describe('parseSigaXlsx — Indicadores (sem chaves, oráculo)', () => {
  it('layout indicadores: 0 chaves, diagnóstico sem-coluna-chave e contagens somáveis', () => {
    const res = parseSigaXlsx({
      bytes: xlsxIndicadores(),
      nomeArquivo: 'indicadores.xlsx',
      cnpjsPermitidos: [CNPJ],
      anoReferencia: 2026,
    })
    expect(res.layout).toBe('indicadores')
    expect(res.chavesUnicas).toHaveLength(0)
    expect(res.diagnosticos).toContain('sem-coluna-chave')
    expect(res.indicadores).toHaveLength(2)
    expect(res.indicadores?.[0]).toMatchObject({
      competencia: '2026-01',
      tipo: 'Interna',
      qtdEmitidas: 200,
      qtdAutorizadas: 197,
      qtdCanceladas: 3,
      qtdDenegadas: 0,
      valorAutorizadasCentavos: 12098677,
    })
    expect(res.arquivo.sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('parseSigaXlsx — analítico (chaves)', () => {
  const K1 = montarChave(CNPJ, '55', '2612', '000000001')
  const K2 = montarChave(CNPJ, '55', '2612', '000000002')
  const K3 = montarChave(CNPJ, '65', '2611', '000000003')
  const K_OUTRO = montarChave(OUTRO_CNPJ, '55', '2612', '000000004')
  const K_FORA = montarChave(CNPJ, '55', '2001', '000000005')
  const K_DV_RUIM = `${K1.slice(0, 43)}${String((Number(K1[43]) + 1) % 10)}`

  it('gera chaves com DV válido (fixture coerente)', () => {
    for (const k of [K1, K2, K3, K_OUTRO, K_FORA]) expect(chaveNFeDVValido(k)).toBe(true)
    expect(chaveNFeDVValido(K_DV_RUIM)).toBe(false)
  })

  it('extrai autorizada/cancelada/denegada, dedupa e rejeita com motivo', () => {
    const res = parseSigaXlsx({
      bytes: xlsxAnalitico([
        { chave: K1, situacao: 'Autorizada', valor: '1.000,00' },
        { chave: K1, situacao: 'Autorizada', valor: '1.000,00' },
        { chave: K2, situacao: 'Cancelada', valor: '500,00' },
        { chave: K3, situacao: 'Denegada', valor: '0,00' },
        { chave: K_OUTRO, situacao: 'Autorizada', valor: '9,99' },
        { chave: K_DV_RUIM, situacao: 'Autorizada', valor: '9,99' },
        { chave: K_FORA, situacao: 'Autorizada', valor: '9,99' },
      ]),
      nomeArquivo: 'analitico.xlsx',
      cnpjsPermitidos: [CNPJ],
      anoReferencia: 2026,
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    })
    expect(res.layout).toBe('analitico')
    expect(res.chavesUnicas.map((c) => c.chaveAcesso)).toEqual([K1, K2, K3])
    expect(res.chavesUnicas[0]).toMatchObject({
      modelo: '55',
      situacao: 'autorizada',
      valorCentavos: 100000,
    })
    expect(res.chavesUnicas[1]?.situacao).toBe('cancelada')
    expect(res.chavesUnicas[2]).toMatchObject({
      modelo: '65',
      situacao: 'denegada',
      competencia: '2026-11',
    })
    expect(res.duplicadas).toBe(1)
    expect(res.ocorrencias).toBe(7)
    const motivos = res.rejeitadas.map((r) => r.motivo)
    expect(motivos).toContain('emitente-divergente')
    expect(motivos).toContain('dv-invalido')
    expect(motivos).toContain('fora-do-periodo')
    for (const r of res.rejeitadas) expect(r.valorMascarado).not.toContain(CNPJ)
  })

  it('chave em célula numérica é rejeitada (precisão perdida)', () => {
    const res = parseSigaXlsx({
      bytes: xlsxAnalitico([
        { chave: K1, situacao: 'Autorizada', valor: '1,00', chaveNumerica: true },
      ]),
      nomeArquivo: 'numerica.xlsx',
      cnpjsPermitidos: [CNPJ],
      anoReferencia: 2026,
    })
    expect(res.chavesUnicas).toHaveLength(0)
    expect(res.rejeitadas.map((r) => r.motivo)).toContain('chave-numerica')
  })

  it('sem coluna de chave lança erro nomeado (fail-closed, sem lista vazia silenciosa)', () => {
    const sheet = `<?xml version="1.0"?><worksheet><sheetData>${linhaInline(1, ['Foo', 'Bar'])}${linhaInline(2, ['1', '2'])}</sheetData></worksheet>`
    const bytes = montarZip([
      { nome: 'xl/workbook.xml', dados: WORKBOOK },
      { nome: 'xl/worksheets/sheet1.xml', dados: sheet },
    ])
    try {
      parseSigaXlsx({ bytes, nomeArquivo: 'x.xlsx', cnpjsPermitidos: [CNPJ], anoReferencia: 2026 })
      expect.unreachable('deveria lançar')
    } catch (err) {
      expect(err).toBeInstanceOf(SigaXlsxError)
      expect((err as SigaXlsxError).code).toBe('coluna-chave-nao-encontrada')
    }
  })

  it('sem CNPJs permitidos lança erro (nunca aceita emitente qualquer)', () => {
    expect(() =>
      parseSigaXlsx({
        bytes: xlsxAnalitico([{ chave: K1, situacao: 'Autorizada', valor: '1,00' }]),
        nomeArquivo: 'a.xlsx',
        cnpjsPermitidos: [],
        anoReferencia: 2026,
      }),
    ).toThrowError(/CNPJ emitente/)
  })
})

describe('executarColetaSiga', () => {
  let closeDb: (() => void) | null = null
  afterEach(() => {
    closeDb?.()
    closeDb = null
  })

  function setup() {
    const opened = createDatabase(':memory:')
    closeDb = opened.close
    const client = createClient(opened.db, { type: 'PJ', name: 'EMPRESA', document: CNPJ })
    return { db: opened.db, companyId: client.id }
  }

  const K_AUT = montarChave(CNPJ, '55', '2612', '000000011')
  const K_CAN = montarChave(CNPJ, '55', '2612', '000000012')
  const K_DEN = montarChave(CNPJ, '55', '2612', '000000013')

  function fonteFake(): { obter: (i: unknown) => Promise<SigaXlsxArquivo[]> } {
    return {
      obter: async (input: unknown) => {
        const modelo = (input as { modelo: string }).modelo
        if (modelo !== '55') return []
        return [
          {
            bytes: xlsxAnalitico([
              { chave: K_AUT, situacao: 'Autorizada', valor: '10,00' },
              { chave: K_CAN, situacao: 'Cancelada', valor: '20,00' },
              { chave: K_DEN, situacao: 'Denegada', valor: '0,00' },
            ]),
            nomeArquivo: 'siga-nfe-emissor-2026.xlsx',
          },
        ]
      },
    }
  }

  it('sem fonte calibrada falha fechada e não enfileira nada', async () => {
    const { db, companyId } = setup()
    await expect(
      executarColetaSiga({
        db,
        companyId,
        cnpj: CNPJ,
        cnpjsPermitidos: [CNPJ],
        modelos: ['55'],
        periodoIni: '2026-01',
        periodoFim: '2026-12',
      }),
    ).rejects.toBeInstanceOf(SigaFonteNaoCalibradaError)
    expect(chaveJobsRepo.counts(db).pendentes).toBe(0)
  })

  it('enfileira autorizada+cancelada (denegada não baixa) e é idempotente', async () => {
    const { db, companyId } = setup()
    const input = {
      db,
      fonte: fonteFake(),
      companyId,
      cnpj: CNPJ,
      cnpjsPermitidos: [CNPJ],
      modelos: ['55', '65'] as Array<'55' | '65'>,
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    }
    const resumo = await executarColetaSiga(input)
    expect(resumo.totalEnfileiradas).toBe(2)
    expect(resumo.modelos.find((m) => m.modelo === '55')).toMatchObject({
      chavesUnicas: 3,
      enfileiradas: 2,
      denegadas: 1,
    })
    expect(chaveJobsRepo.counts(db).pendentes).toBe(2)

    const segunda = await executarColetaSiga(input)
    expect(segunda.totalEnfileiradas).toBe(0)
    expect(segunda.modelos.find((m) => m.modelo === '55')?.jaExistiam).toBe(2)
    expect(chaveJobsRepo.counts(db).pendentes).toBe(2)
  })

  it('chave já arquivada com XML não gera job de novo (volume de milhares/mês)', async () => {
    const { db, companyId } = setup()
    docRepo.upsert(db, {
      companyId,
      chaveAcesso: K_AUT,
      modelo: '55',
      tipo: 'NF-e',
      status: 'COMPLETO',
      xmlPath: 'cliente/nota.xml',
      xmlHash: 'hash',
    })
    const resumo = await executarColetaSiga({
      db,
      fonte: fonteFake(),
      companyId,
      cnpj: CNPJ,
      cnpjsPermitidos: [CNPJ],
      modelos: ['55'],
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    })
    // K_AUT já tem XML; só K_CAN (cancelada) entra na fila.
    expect(resumo.totalEnfileiradas).toBe(1)
    expect(resumo.modelos[0]?.jaExistiam).toBe(1)
  })

  it('XLSX de Indicadores vira oráculo e não enfileira chave alguma', async () => {
    const { db, companyId } = setup()
    const resumo = await executarColetaSiga({
      db,
      fonte: {
        obter: async () => [{ bytes: xlsxIndicadores(), nomeArquivo: 'indicadores.xlsx' }],
      },
      companyId,
      cnpj: CNPJ,
      cnpjsPermitidos: [CNPJ],
      modelos: ['55'],
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    })
    expect(resumo.totalEnfileiradas).toBe(0)
    expect(resumo.indicadores?.[0]?.qtdAutorizadas).toBe(197)
    expect(chaveJobsRepo.counts(db).pendentes).toBe(0)
  })

  it('listagem JSON por documento (itens) também enfileira as chaves', async () => {
    const { db, companyId } = setup()
    const resumo = await executarColetaSiga({
      db,
      fonte: {
        obter: async () => [
          {
            bytes: Buffer.alloc(0),
            nomeArquivo: 'itens.json',
            itens: [{ chaveAcesso: K_AUT }, { chave: K_CAN }],
          },
        ],
      },
      companyId,
      cnpj: CNPJ,
      cnpjsPermitidos: [CNPJ],
      modelos: ['55'],
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    })
    expect(resumo.totalEnfileiradas).toBe(2)
    expect(resumo.modelos[0]).toMatchObject({ layout: 'analitico', chavesUnicas: 2 })
    expect(chaveJobsRepo.counts(db).pendentes).toBe(2)
  })
})

describe('parseSigaItens', () => {
  const K_AUT = montarChave(CNPJ, '55', '2612', '000000021')
  const K_CAN = montarChave(CNPJ, '55', '2612', '000000022')
  const K_OUTRA = montarChave(OUTRO_CNPJ, '55', '2612', '000000023')

  it('extrai chaves de JSON aninhado, deduplica e valida emitente/período', () => {
    const parse = parseSigaItens({
      itens: [
        { dados: { chaveAcesso: K_AUT, situacao: 'Autorizada', valor: '10,00' } },
        { documento: { chave: K_CAN, status: 'Cancelada' } },
        { chave: K_OUTRA },
        { chave: K_AUT },
        { chave: montarChave(CNPJ, '55', '2501', '000000024') },
      ],
      cnpjsPermitidos: [CNPJ],
      periodoIni: '2026-01',
      periodoFim: '2026-12',
    })
    expect(parse.layout).toBe('analitico')
    expect(parse.chavesUnicas.map((c) => c.chaveAcesso).sort()).toEqual([K_AUT, K_CAN].sort())
    expect(parse.chavesUnicas.find((c) => c.chaveAcesso === K_CAN)?.situacao).toBe('cancelada')
    expect(parse.duplicadas).toBe(1)
    expect(parse.rejeitadas.map((r) => r.motivo)).toEqual(
      expect.arrayContaining(['emitente-divergente', 'fora-do-periodo']),
    )
  })

  it('ENTRADA não aplica o gate do emitente (fornecedor); SAIDA aplica', () => {
    const chaveFornecedor = montarChave(OUTRO_CNPJ, '55', '2612', '000000031')
    const entrada = parseSigaItens({
      itens: [{ chaveAcesso: chaveFornecedor }],
      cnpjsPermitidos: [CNPJ],
      direcao: 'ENTRADA',
    })
    expect(entrada.chavesUnicas).toHaveLength(1)
    const saida = parseSigaItens({
      itens: [{ chaveAcesso: chaveFornecedor }],
      cnpjsPermitidos: [CNPJ],
    })
    expect(saida.chavesUnicas).toHaveLength(0)
    expect(saida.rejeitadas.map((r) => r.motivo)).toContain('emitente-divergente')
  })

  it('JSON sem chaves devolve diagnóstico em vez de exceção', () => {
    const parse = parseSigaItens({
      itens: [{ chave: 'nao-e-chave' }],
      cnpjsPermitidos: [CNPJ],
    })
    expect(parse.chavesUnicas).toHaveLength(0)
    expect(parse.diagnosticos).toContain('json-sem-chaves')
  })

  it('shape real da SPA: chaveAcesso + vlrDocumento viram chave e valor', () => {
    const parse = parseSigaItens({
      itens: [
        {
          chaveAcesso: K_AUT,
          numDocumentoFiscal: '21',
          datEmissao: '2026-12-10T10:00:00',
          vlrDocumento: '10,00',
          vlrIcms: '1,00',
          contribuinteEnvolvido: { cpfCnpj: '99888777000166', nome: 'TOMADOR' },
        },
      ],
      cnpjsPermitidos: [CNPJ],
    })
    expect(parse.chavesUnicas).toHaveLength(1)
    expect(parse.chavesUnicas[0]).toMatchObject({
      chaveAcesso: K_AUT,
      valorCentavos: 1000,
      situacao: 'desconhecida',
    })
  })
})
