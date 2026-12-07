import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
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
    const inferida = resolveDfeDirecao({ emitenteCnpj: EXTERNO, companyCnpj: ALPHA }, registered)
    expect(inferida.direcao).toBe('ENTRADA')
    expect(inferida.entradaInferida).toBe(true)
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
})
