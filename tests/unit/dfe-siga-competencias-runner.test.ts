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
  SigaNaoContribuinteError,
  SigaSessaoError,
} from '../../electron/main/dfe/dfe-siga-sessao-fonte'
import {
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
} from '../../electron/main/dfe/dfe-siga-competencias-runner'
import * as repo from '../../electron/main/dfe/repositories/dfe-siga-competencias'
import * as recuperacaoRepo from '../../electron/main/dfe/repositories/dfe-siga-recuperacao'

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
  naoContribuinte = new Set<string>()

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
    if (this.naoContribuinte.has(input.companyId)) {
      throw new SigaNaoContribuinteError()
    }
    const competencia = input.periodoIni ?? '2026-12'
    const aamm = `${competencia.slice(2, 4)}${competencia.slice(5, 7)}`
    return [
      {
        bytes: Buffer.alloc(0),
        nomeArquivo: 'itens.json',
        itens: [{ chaveAcesso: montarChave(input.cnpj, aamm, input.modelo) }],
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

  it('empresa não contribuinte: 1º veredito é retomável, só o 3º encerra e segue para a próxima', async () => {
    const { db, companyId } = setup()
    const outra = createClient(db, { type: 'PJ', name: 'OUTRA', document: '11444777000161' })
    planejar(db, companyId, '2026-11', '2026-12')
    planejarCompetenciasSiga(db, {
      companyId: outra.id,
      cnpj: '11444777000161',
      modelos: ['55'],
      periodoIni: '2026-11',
      periodoFim: '2026-11',
    })
    const fonte = new FakeFonte()
    fonte.naoContribuinte.add(companyId)
    // 1º veredito: NÃO é terminal. As linhas voltam como erro com tentativa e
    // prazo, e a empresa entra no orçamento de recuperação.
    const r1 = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r1.semDados).toBe(0)
    expect(r1.erros).toBe(1)
    expect(repo.get(db, companyId, '55', '2026-11')).toMatchObject({
      status: 'erro',
      attempts: 1,
    })
    expect(repo.get(db, companyId, '55', '2026-12')).toMatchObject({
      status: 'erro',
      attempts: 1,
    })
    const estado = recuperacaoRepo.estado(db, companyId)
    expect(estado?.classe).toBe('CONTRATO')
    expect(repo.get(db, companyId, '55', '2026-11')?.nextRetryAt).toBeTruthy()
    // A próxima empresa continua sendo processada normalmente.
    expect(fonte.chamadas.some((c) => c.companyId === outra.id)).toBe(true)
    expect(repo.get(db, outra.id, '55', '2026-11')?.status).toBe('concluido')

    // 2º veredito (depois do prazo da recuperação): ainda não terminal.
    const r2 = await processarCompetenciasSiga({
      db,
      fonte,
      now: () => Date.parse(estado!.proximaEm) + 1,
    })
    expect(r2.semDados).toBe(0)
    expect(repo.get(db, companyId, '55', '2026-11')?.attempts).toBe(2)

    // 3º veredito: ainda não terminal.
    const estado2 = recuperacaoRepo.estado(db, companyId)!
    const r3 = await processarCompetenciasSiga({
      db,
      fonte,
      now: () => Date.parse(estado2.proximaEm) + 1,
    })
    expect(r3.semDados).toBe(0)
    expect(repo.get(db, companyId, '55', '2026-11')?.attempts).toBe(3)

    // 4º veredito: ainda não terminal.
    const estado3 = recuperacaoRepo.estado(db, companyId)!
    const r4 = await processarCompetenciasSiga({
      db,
      fonte,
      now: () => Date.parse(estado3.proximaEm) + 1,
    })
    expect(r4.semDados).toBe(0)
    expect(repo.get(db, companyId, '55', '2026-11')?.attempts).toBe(4)

    // 5º veredito: aí sim encerra todas as linhas abertas como sem-dados.
    const estado4 = recuperacaoRepo.estado(db, companyId)!
    const r5 = await processarCompetenciasSiga({
      db,
      fonte,
      now: () => Date.parse(estado4.proximaEm) + 1,
    })
    expect(r5.semDados).toBe(2)
    expect(repo.get(db, companyId, '55', '2026-11')?.status).toBe('sem-dados')
    expect(repo.get(db, companyId, '55', '2026-12')?.status).toBe('sem-dados')
  })

  it('empresa em backoff de recuperação não abre sessão e as linhas são adiadas', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    fonte.falharEm.add('2026-11')
    planejar(db, companyId, '2026-11', '2026-11')
    const r1 = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r1.erros).toBe(1)
    const estado = recuperacaoRepo.estado(db, companyId)
    expect(estado?.fase).toBe('renovando')
    // Torna a linha devida de novo para exercitar o portão (não o backoff do job).
    const linha = repo.get(db, companyId, '55', '2026-11')!
    repo.finalizar(db, linha.id, {
      status: 'erro',
      attempts: 1,
      nextRetryAt: new Date(NOW() - 1000).toISOString(),
      lastError: 'x',
    })
    const chamadasAntes = fonte.chamadas.length
    const r2 = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r2.adiadas).toBe(1)
    expect(fonte.chamadas).toHaveLength(chamadasAntes)
    expect(repo.get(db, companyId, '55', '2026-11')?.nextRetryAt).toBe(estado?.proximaEm)
    // Vencido o prazo, volta a processar normalmente.
    const r3 = await processarCompetenciasSiga({
      db,
      fonte,
      now: () => Date.parse(estado!.proximaEm) + 1,
    })
    expect(r3.processados).toBe(1)
  })

  it('sem linha devida agora informa o próximo prazo futuro das linhas em backoff', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    planejar(db, companyId, '2026-11', '2026-11')
    const linha = repo.get(db, companyId, '55', '2026-11')!
    const futuro = new Date(NOW() + 5 * 60_000).toISOString()
    repo.finalizar(db, linha.id, {
      status: 'erro',
      attempts: 1,
      nextRetryAt: futuro,
      lastError: 'x',
    })
    const r = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r.processados).toBe(0)
    expect(r.proximaEm).toBe(futuro)
    expect(repo.proximaRetomada(db, new Date(NOW()).toISOString(), [companyId])).toBe(futuro)
  })

  it('classifica a falha durável: contrato não escala sessão e agenda 6 h', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    fonte.falharEm.add('2026-11')
    const erroOriginal = fonte.obter.bind(fonte)
    fonte.obter = async (input) => {
      if (input.periodoIni === '2026-11') {
        throw new Error('planilha XLSX com layout inesperado')
      }
      return erroOriginal(input)
    }
    planejar(db, companyId, '2026-11', '2026-11')
    const r = await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(r.erros).toBe(1)
    expect(recuperacaoRepo.estado(db, companyId)).toMatchObject({
      fase: 'estacionado',
      classe: 'CONTRATO',
      ciclos: 0,
      proximaEm: new Date(NOW() + 6 * 60 * 60_000).toISOString(),
    })
    expect(r.proximaEm).toBe(new Date(NOW() + 6 * 60 * 60_000).toISOString())
  })

  it('classifica manual de sessão como SESSAO (não CAPTCHA pelo texto genérico)', async () => {
    const { db, companyId } = setup()
    const fonte = new FakeFonte()
    fonte.obter = async () => {
      throw new SigaSessaoError(
        'siga-sessao-nao-autenticada',
        'Sessão SIGA terminou em "manual" (certificado, captcha ou desafio do portal).',
      )
    }
    planejar(db, companyId, '2026-11', '2026-11')
    await processarCompetenciasSiga({ db, fonte, now: NOW })
    expect(recuperacaoRepo.estado(db, companyId)).toMatchObject({
      classe: 'SESSAO',
      fase: 'renovando',
      ciclos: 1,
    })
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
