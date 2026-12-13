import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { dfeDocuments } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  extractEmissionYmd,
  matchesDfeDirecao,
  resolveDfeDirecao,
} from '../../electron/main/dfe/dfe-direcao'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'

const ALPHA = '11222333000181'
const BETA = '12345678000195'
const EXTERNO = '99999999000199'
const FILIAL_ALPHA = '11222333000262'

function makeChave(emitenteCnpj: string, numero: number): string {
  const num = String(numero).padStart(9, '0')
  // cUF(2) + AAMM(4) + CNPJ(14) + mod(2) + série(3) + nNF(9) + tpEmis(1) + cNF(8) + cDV(1) = 44
  return `35${'2612'}${emitenteCnpj}55${'001'}${num}1${'00001234'}0`
}

describe('DF-e direção — cliente destinatário=ENTRADA, cliente emitente=SAIDA', () => {
  it('resolve casos puros: entrada, saída, ambas, indeterminada, filial e chave', () => {
    const registered = [ALPHA, BETA]

    // Cliente como destinatário → ENTRADA
    expect(
      resolveDfeDirecao(
        { emitenteCnpj: EXTERNO, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
        registered,
      ).direcao,
    ).toBe('ENTRADA')

    // Cliente emitindo → SAIDA
    expect(
      resolveDfeDirecao(
        { emitenteCnpj: ALPHA, destinatarioCnpj: EXTERNO, companyCnpj: ALPHA },
        registered,
      ).direcao,
    ).toBe('SAIDA')

    // Ambos os polos são clientes cadastrados → AMBAS (casa nos dois filtros)
    const ambas = resolveDfeDirecao(
      { emitenteCnpj: BETA, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
      registered,
    )
    expect(ambas.direcao).toBe('AMBAS')
    expect(matchesDfeDirecao(ambas.direcao, 'ENTRADA')).toBe(true)
    expect(matchesDfeDirecao(ambas.direcao, 'SAIDA')).toBe(true)

    // Nenhum polo cliente → INDETERMINADA (nunca chutar ENTRADA)
    expect(
      resolveDfeDirecao(
        { emitenteCnpj: EXTERNO, destinatarioCnpj: '88888888000188', companyCnpj: ALPHA },
        registered,
      ).direcao,
    ).toBe('INDETERMINADA')

    // Emitente só pela chave de acesso (posições 7–20)
    expect(
      resolveDfeDirecao(
        { chaveAcesso: makeChave(ALPHA, 42), destinatarioCnpj: EXTERNO, companyCnpj: ALPHA },
        registered,
      ).direcao,
    ).toBe('SAIDA')

    // Filial emitente vinculada à empresa: SAIDA, sem inferir destinatário=matriz
    const filial = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, companyCnpj: ALPHA },
      registered,
      [ALPHA, FILIAL_ALPHA],
    )
    expect(filial.direcao).toBe('SAIDA')
    expect(filial.entradaInferida).toBe(false)

    // Resumo sem <dest> consultado pela empresa: entrada inferida da consultada
    // (proveniência = consultaCnpj; sem ela não se inventa companyCnpj)
    const inferida = resolveDfeDirecao(
      { emitenteCnpj: EXTERNO, companyCnpj: ALPHA, consultaCnpj: ALPHA },
      registered,
    )
    expect(inferida.direcao).toBe('ENTRADA')
    expect(inferida.entradaInferida).toBe(true)
    expect(inferida.entradaCnpj).toBe(ALPHA)
    expect(inferida.direcaoFonte).toBe('inferida-consulta')

    // Legado pré-migração (consultaCnpj nula) sem polo casando: entrada
    // inferida sinalizada pela empresa do registro — nunca persistida.
    const semConsulta = resolveDfeDirecao({ emitenteCnpj: EXTERNO, companyCnpj: ALPHA }, registered)
    expect(semConsulta.direcao).toBe('ENTRADA')
    expect(semConsulta.entradaInferida).toBe(true)
    expect(semConsulta.entradaCnpj).toBe(ALPHA)
    expect(semConsulta.direcaoFonte).toBe('inferida-legado')
  })

  it('emitente = CNPJ consultado é SAÍDA mesmo com cadastro PF (CPF:CNPJ)', () => {
    const CPF_TITULAR = '01035637332'
    const CNPJ_CONSULTADO = '20426311000124'
    const emitida = resolveDfeDirecao(
      {
        chaveAcesso: makeChave(CNPJ_CONSULTADO, 7),
        emitenteCnpj: CNPJ_CONSULTADO,
        companyCnpj: CPF_TITULAR,
        consultaCnpj: CNPJ_CONSULTADO,
      },
      [CPF_TITULAR],
    )
    expect(emitida.direcao).toBe('SAIDA')
    expect(emitida.direcaoFonte).toBe('consulta-emitente')
    expect(emitida.entradaInferida).toBe(false)
  })

  it('data sem offset com horário não cai para o dia anterior em máquina UTC', () => {
    // `dhEmi` sem offset é ambíguo: usar o prefácio fiscal evita que
    // 2026-12-08T00:00:00 vire 2026-12-07 em TZ=UTC.
    expect(extractEmissionYmd('2026-12-08T00:00:00')).toBe('2026-12-08')
    expect(extractEmissionYmd('2026-12-08')).toBe('2026-12-08')
    expect(extractEmissionYmd('2026-12-07T22:30:00-03:00')).toBe('2026-12-07')
    expect(extractEmissionYmd('2026-12-08T01:30:00Z')).toBe('2026-12-07')
  })

  it('saída sem dest, filial raiz-8, PF consultada, dest CPF e autXML', () => {
    const registered = [ALPHA]
    const CPF_PF = '12345678901'
    const CPF_DEST = '98765432100'

    // (a) SAÍDA sem <dest>: emitente = empresa — inferência de entrada nunca dispara
    const saidaSemDest = resolveDfeDirecao(
      { emitenteCnpj: ALPHA, companyCnpj: ALPHA, consultaCnpj: ALPHA },
      registered,
    )
    expect(saidaSemDest.direcao).toBe('SAIDA')
    expect(saidaSemDest.entradaInferida).toBe(false)
    expect(saidaSemDest.entradaCnpj).not.toBe(ALPHA)

    // (e) Filial mesma raiz-8 SEM vínculo explícito: NÃO é a empresa ⇒ não é SAIDA
    const filialSemVinculo = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, companyCnpj: ALPHA, consultaCnpj: ALPHA },
      registered,
    )
    expect(filialSemVinculo.direcao).not.toBe('SAIDA')
    // Com o CNPJ da filial no conjunto (vínculo explícito de certificado) ⇒ SAIDA
    const filialVinculada = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, companyCnpj: ALPHA, consultaCnpj: ALPHA },
      registered,
      [ALPHA, FILIAL_ALPHA],
    )
    expect(filialVinculada.direcao).toBe('SAIDA')
    expect(filialVinculada.entradaInferida).toBe(false)
    expect(filialVinculada.direcaoFonte).toBe('emitente-empresa')

    // (b) Emitente == consultaCnpj ∈ companySet, sem <dest> ⇒ SAIDA
    const consultaEmitindo = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, companyCnpj: ALPHA, consultaCnpj: FILIAL_ALPHA },
      registered,
      [ALPHA, FILIAL_ALPHA],
    )
    expect(consultaEmitindo.direcao).toBe('SAIDA')
    expect(consultaEmitindo.direcaoFonte).toBe('consulta-emitente')

    // (d) PF: consultaCnpj (CPF) ≠ clients.document (PJ) — entrada sem <dest>
    // inferida da consulta (PF), nunca da empresa (PJ).
    const pf = resolveDfeDirecao(
      { emitenteCnpj: EXTERNO, companyCnpj: ALPHA, consultaCnpj: CPF_PF },
      registered,
    )
    expect(pf.direcao).toBe('ENTRADA')
    expect(pf.entradaInferida).toBe(true)
    expect(pf.entradaCnpj).toBe(CPF_PF)
    expect(pf.entradaCnpj).not.toBe(ALPHA)

    // SAÍDA com destinatário PF (CPF real do <dest>)
    const saidaDestCpf = resolveDfeDirecao(
      { emitenteCnpj: ALPHA, destinatarioCnpj: CPF_DEST, companyCnpj: ALPHA },
      registered,
    )
    expect(saidaDestCpf.direcao).toBe('SAIDA')
    expect(saidaDestCpf.entradaCnpj).toBe(CPF_DEST)

    // (c) autXML == empresa consultada, sem <dest> ⇒ ENTRADA (polo real, não inferido)
    const autXml = resolveDfeDirecao(
      { emitenteCnpj: EXTERNO, companyCnpj: ALPHA, autXmlCnpjs: [ALPHA] },
      registered,
    )
    expect(autXml.direcao).toBe('ENTRADA')
    expect(autXml.entradaInferida).toBe(false)
    expect(autXml.direcaoFonte).toBe('autxml')

    // Ambos os polos da empresa distintos (filial → matriz): só é AMBAS quando
    // o CNPJ da filial tem vínculo explícito; mesma raiz sozinha não basta.
    const ambasSemVinculo = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
      registered,
    )
    expect(ambasSemVinculo.direcao).toBe('ENTRADA')
    const ambasFilial = resolveDfeDirecao(
      { emitenteCnpj: FILIAL_ALPHA, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
      registered,
      [ALPHA, FILIAL_ALPHA],
    )
    expect(ambasFilial.direcao).toBe('AMBAS')
  })

  it('repositório: saída sem dest e entrada inferida PF não persistem polos fabricados', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-direcao-persist-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, {
        name: 'ALPHA INDUSTRIA LTDA',
        document: ALPHA,
        type: 'PJ',
      })
      const CPF_PF = '12345678901'
      const base = { companyId: alpha.id, modelo: '55', tipo: 'NF-e', status: 'COMPLETO' }

      // SAÍDA sem <dest> (emitente = empresa): leitura SAIDA, polos null
      const saida = docRepo.upsert(db, {
        ...base,
        chaveAcesso: makeChave(ALPHA, 201),
        emitenteCnpj: ALPHA,
        emitenteNome: 'ALPHA INDUSTRIA LTDA',
        consultaCnpj: ALPHA,
        valorTotal: '10.00',
        dataEmissao: '2026-12-05T10:00:00-03:00',
      })

      // ENTRADA inferida PF: consultaCnpj (CPF) ≠ documento PJ da empresa
      const entradaPf = docRepo.upsert(db, {
        ...base,
        status: 'RESUMO',
        chaveAcesso: makeChave(EXTERNO, 202),
        emitenteCnpj: EXTERNO,
        emitenteNome: 'FORNECEDOR EXTERNO LTDA',
        consultaCnpj: CPF_PF,
        valorTotal: '20.00',
        dataEmissao: '2026-12-06T10:00:00-03:00',
      })

      // Persistido no banco: nenhum destinatario/tomador fabricado por inferência
      const rows = db.select().from(dfeDocuments).all()
      const rowSaida = rows.find((r) => r.id === saida.id)
      const rowEntrada = rows.find((r) => r.id === entradaPf.id)
      expect(rowSaida?.destinatarioCnpj).toBeNull()
      expect(rowSaida?.tomadorCnpj).toBeNull()
      expect(rowEntrada?.destinatarioCnpj).toBeNull()
      expect(rowEntrada?.tomadorCnpj).toBeNull()
      expect(rowEntrada?.consultaCnpj).toBe(CPF_PF)

      const persisted = new Map(
        docRepo.listAllOrFiltered(db, { companyId: alpha.id }).map((d) => [d.id, d] as const),
      )
      expect(persisted.get(saida.id)?.direcao).toBe('SAIDA')
      expect(persisted.get(saida.id)?.destinatarioCnpj).toBeNull()
      expect(persisted.get(saida.id)?.tomadorCnpj).toBeNull()
      expect(persisted.get(entradaPf.id)?.direcao).toBe('ENTRADA')
      // leitura exibe a PF inferida; o banco guarda null (recalculado na leitura)
      expect(persisted.get(entradaPf.id)?.destinatarioCnpj).toBe(CPF_PF)

      const onlySaida = docRepo.listAllOrFiltered(db, { companyId: alpha.id, direcao: 'SAIDA' })
      expect(onlySaida.map((d) => d.id)).toEqual([saida.id])
      const onlyEntrada = docRepo.listAllOrFiltered(db, {
        companyId: alpha.id,
        direcao: 'ENTRADA',
      })
      expect(onlyEntrada.map((d) => d.id)).toEqual([entradaPf.id])
    } finally {
      close()
    }
  })

  it('extractEmissionYmd não desloca o dia fiscal (offset SEFAZ e UTC)', () => {
    // dhEmi SEFAZ com offset: o prefácio é a data local da emissão
    expect(extractEmissionYmd('2026-12-07T22:30:00-03:00')).toBe('2026-12-07')
    // createdAt UTC coletado 22:30 (-03) = 01:30Z do dia seguinte → volta para 07
    expect(extractEmissionYmd('2026-12-08T01:30:00.000Z')).toBe('2026-12-07')
    expect(extractEmissionYmd('2026-12-07')).toBe('2026-12-07')
    expect(extractEmissionYmd(null)).toBeNull()
  })

  it('repositório: filtro direcao, resumo de hoje visível, contadores e ordem cronológica', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-direcao-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, {
        name: 'ALPHA INDUSTRIA LTDA',
        document: ALPHA,
        type: 'PJ',
      })
      createClient(db, { name: 'BETA VAREJO S/A', document: BETA, type: 'PJ' })

      const base = { companyId: alpha.id, modelo: '55', tipo: 'NF-e', status: 'COMPLETO' }
      // ENTRADA: ALPHA é destinatário (emitente externo)
      const entrada = docRepo.upsert(db, {
        ...base,
        chaveAcesso: makeChave(EXTERNO, 101),
        emitenteCnpj: EXTERNO,
        emitenteNome: 'FORNECEDOR EXTERNO LTDA',
        destinatarioCnpj: ALPHA,
        destinatarioNome: 'ALPHA INDUSTRIA LTDA',
        valorTotal: '100.00',
        dataEmissao: '2026-12-05T10:00:00-03:00',
      })
      // SAIDA: ALPHA emitindo para terceiro
      const saida = docRepo.upsert(db, {
        ...base,
        chaveAcesso: makeChave(ALPHA, 102),
        emitenteCnpj: ALPHA,
        emitenteNome: 'ALPHA INDUSTRIA LTDA',
        destinatarioCnpj: EXTERNO,
        destinatarioNome: 'CLIENTE EXTERNO LTDA',
        valorTotal: '200.00',
        dataEmissao: '2026-12-06T10:00:00-03:00',
      })
      // AMBAS: BETA (cliente) → ALPHA (cliente)
      const ambas = docRepo.upsert(db, {
        ...base,
        chaveAcesso: makeChave(BETA, 103),
        emitenteCnpj: BETA,
        emitenteNome: 'BETA VAREJO S/A',
        destinatarioCnpj: ALPHA,
        destinatarioNome: 'ALPHA INDUSTRIA LTDA',
        valorTotal: '300.00',
        dataEmissao: '2026-12-07T09:00:00-03:00',
      })
      // RESUMO de hoje à noite (22:30-03:00): não pode sumir pelo fuso UTC
      const resumoHoje = docRepo.upsert(db, {
        ...base,
        status: 'RESUMO',
        chaveAcesso: makeChave(EXTERNO, 104),
        emitenteCnpj: EXTERNO,
        emitenteNome: 'FORNECEDOR EXTERNO LTDA',
        destinatarioCnpj: ALPHA,
        destinatarioNome: 'ALPHA INDUSTRIA LTDA',
        valorTotal: '400.00',
        dataEmissao: '2026-12-07T22:30:00-03:00',
      })

      const byId = new Map(
        docRepo.listAllOrFiltered(db, { companyId: alpha.id }).map((d) => [d.id, d]),
      )
      expect(byId.get(entrada.id)?.direcao).toBe('ENTRADA')
      expect(byId.get(saida.id)?.direcao).toBe('SAIDA')
      expect(byId.get(ambas.id)?.direcao).toBe('AMBAS')
      expect(byId.get(resumoHoje.id)?.direcao).toBe('ENTRADA')

      const onlyEntrada = docRepo.listAllOrFiltered(db, {
        companyId: alpha.id,
        direcao: 'ENTRADA',
      })
      expect(onlyEntrada.map((d) => d.id).sort()).toEqual(
        [ambas.id, entrada.id, resumoHoje.id].sort(),
      )

      const onlySaida = docRepo.listAllOrFiltered(db, {
        companyId: alpha.id,
        direcao: 'SAIDA',
      })
      expect(onlySaida.map((d) => d.id).sort()).toEqual([ambas.id, saida.id].sort())

      // Resumo incluído na listagem padrão e nos contadores (sinalizado por status)
      expect(docRepo.listAllOrFiltered(db, { companyId: alpha.id })).toHaveLength(4)
      expect(docRepo.countByModelo(db, alpha.id)).toEqual([{ modelo: '55', total: 4 }])

      // Janela "hoje" pela data fiscal: resumo 22:30-03:00 e ambas 09:00 do dia 07
      const hoje = docRepo.listAllOrFiltered(db, {
        companyId: alpha.id,
        fromDate: '2026-12-07',
        toDate: '2026-12-07',
      })
      expect(hoje.map((d) => d.id)).toEqual([resumoHoje.id, ambas.id])

      // Ordem cronológica decrescente: hoje 22:30 primeiro, depois 09:00, 06, 05
      const all = docRepo.listAllOrFiltered(db, { companyId: alpha.id })
      expect(all.map((d) => d.id)).toEqual([resumoHoje.id, ambas.id, saida.id, entrada.id])
    } finally {
      close()
    }
  })

  it('backfill recompõe emission_ymd nulo mesmo com search_blob/sort_ts presentes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-metadata-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const alpha = createClient(db, {
        name: 'ALPHA INDUSTRIA LTDA',
        document: ALPHA,
        type: 'PJ',
      })
      const doc = docRepo.upsert(db, {
        companyId: alpha.id,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        chaveAcesso: makeChave(EXTERNO, 303),
        emitenteCnpj: EXTERNO,
        destinatarioCnpj: ALPHA,
        valorTotal: '10.00',
        dataEmissao: '2026-12-08T09:00:00-03:00',
      })
      // Linha legada: search_blob e sort_ts ok, sem dia fiscal materializado.
      db.update(dfeDocuments).set({ emissionYmd: null }).where(eq(dfeDocuments.id, doc.id)).run()
      expect(db.select().from(dfeDocuments).get()?.emissionYmd).toBeNull()

      docRepo.ensureListMetadata(db)

      const row = db.select().from(dfeDocuments).get()
      expect(row?.emissionYmd).toBe('2026-12-08')
      expect(
        docRepo
          .listPaged(db, { companyId: alpha.id, fromDate: '2026-12-08', toDate: '2026-12-08' })
          .items.map((d) => d.id),
      ).toEqual([doc.id])
    } finally {
      close()
    }
  })
})
