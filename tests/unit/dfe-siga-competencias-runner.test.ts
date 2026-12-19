/**
 * Runner durável da coleta SIGA por competência: um mês por linha, falha
 * isolada, mês corrente parcial, retomada após crash e uma sessão por empresa.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dvEsperadoChave } from '../../electron/main/dfe/dfe-siga-xlsx'
import type { SigaXlsxArquivo, SigaXlsxFonte } from '../../electron/main/dfe/dfe-siga-coleta'
import {
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
} from '../../electron/main/dfe/dfe-siga-competencias-runner'
import * as repo from '../../electron/main/dfe/repositories/dfe-siga-competencias'

const CNPJ = '11222333000181'
const NOW = () => new Date(2026, 11, 17, 12, 0, 0).getTime()

let close: (() => void) | null = null

function setup() {
  const aberto = createDatabase(':memory:')
  close = aberto.close
  const client = createClient(aberto.db, { type: 'PJ', name: 'EMPRESA', document: CNPJ })
  return { db: aberto.db, companyId: client.id }
}

afterEach(() => {
  close?.()
  close = null
})

function montarChave(emitente: string, aamm: string, modelo = '55'): string {
  const base43 = `35${aamm}${emitente}${modelo}0010000000011${'00000001'}`
  expect(base43).toHaveLength(43)
  return base43 + String(dvEsperadoChave(base43))
}

class FakeFonte implements SigaXlsxFonte {
  chamadas: Array<{
    companyId: string
    modelo: string
    periodoIni?: string
    periodoFim?: string
    manterAberta?: boolean
  }> = []
  encerradas: string[] = []
  falharEm = new Set<string>()

  async obter(input: {
    companyId: string
    cnpj: string
    modelo: '55' | '65'
    periodoIni?: string
    periodoFim?: string
    manterAberta?: boolean
  }): Promise<SigaXlsxArquivo[]> {
    this.chamadas.push({
      companyId: input.companyId,
      modelo: input.modelo,
      periodoIni: input.periodoIni,
      periodoFim: input.periodoFim,
      manterAberta: input.manterAberta,
    })
    if (input.periodoIni && this.falharEm.has(input.periodoIni)) {
      throw new Error(`falha simulada em ${input.periodoIni}`)
    }
    const competencia = input.periodoIni ?? '2026-12'
    const aamm = `${competencia.slice(2, 4)}${competencia.slice(5, 7)}`
    return [
      {
        bytes: Buffer.alloc(0),
        nomeArquivo: 'itens.json',
        itens: [{ chaveAcesso: montarChave(CNPJ, aamm, input.modelo) }],
      },
    ]
  }

  async encerrar(companyId: string): Promise<void> {
    this.encerradas.push(companyId)
  }
}

function planejar(
  db: ReturnType<typeof setup>['db'],
  companyId: string,
  ini: string,
  fim: string,
): void {
  planejarCompetenciasSiga(db, {
    companyId,
    cnpj: CNPJ,
    modelos: ['55'],
    periodoIni: ini,
    periodoFim: fim,
  })
}

describe('processarCompetenciasSiga', () => {
  it('processa mês a mês e mantém o mês corrente como parcial', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    planejar(db, companyId, '2026-10', '2026-12')
    const r = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r.processados).toBe(3)
    expect(r.concluidos).toBe(2)
    expect(r.parciais).toBe(1)
    expect(repo.get(db, companyId, '55', '2026-10')?.status).toBe('concluido')
    expect(repo.get(db, companyId, '55', '2026-11')?.status).toBe('concluido')
    const dez = repo.get(db, companyId, '55', '2026-12')
    expect(dez?.status).toBe('parcial')
    expect(dez?.nextRetryAt).toBeTruthy()
    // Mesma sessão entre os meses e encerrada UMA vez ao fim da empresa.
    expect(fonte.chamadas.every((c) => c.manterAberta === true)).toBe(true)
    expect(fonte.encerradas).toEqual([companyId])
  })

  it('falha de um mês não derruba os seguintes nem os anteriores', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    fonte.falharEm.add('2026-11')
    planejar(db, companyId, '2026-11', '2026-12')
    const r = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r.erros).toBe(1)
    expect(repo.get(db, companyId, '55', '2026-11')).toMatchObject({
      status: 'erro',
      attempts: 1,
    })
    expect(repo.get(db, companyId, '55', '2026-11')?.nextRetryAt).toBeTruthy()
    expect(repo.get(db, companyId, '55', '2026-12')?.status).toBe('parcial')
    expect(fonte.chamadas.map((c) => c.periodoIni)).toEqual(['2026-11', '2026-12'])
  })

  it('concluído nunca reprocessa (idempotente)', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    planejar(db, companyId, '2026-10', '2026-11')
    await processarCompetenciasSiga({ db, fonte, now: NOW })
    const chamadasAntes = fonte.chamadas.length
    const segunda = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(segunda.processados).toBe(0)
    expect(fonte.chamadas).toHaveLength(chamadasAntes)
  })

  it('retoma linha presa em execução após crash', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    planejar(db, companyId, '2026-11', '2026-11')
    const linha = repo.get(db, companyId, '55', '2026-11')!
    expect(repo.claim(db, linha.id, '2026-12-17T10:00:00.000Z', 1_000)).toBe(true)
    const r = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r.processados).toBe(1)
    expect(repo.get(db, companyId, '55', '2026-11')?.status).toBe('concluido')
  })

  it('respeita o teto do plano e ignora meses futuros', () => {
    const { db, companyId } = setup()
    const criadas = planejarCompetenciasSiga(db, {
      companyId,
      cnpj: CNPJ,
      modelos: ['55', '65'],
      periodoIni: '2026-11',
      periodoFim: '2027-02',
      agora: new Date(2026, 11, 17),
    })
    // Nov/Dez/Jan/Fev × 2 modelos, mas Jan/Fev de 2027 são futuro → 2 meses × 2.
    expect(criadas).toBe(4)
  })
})
