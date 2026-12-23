import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  dfeColetaCasos,
  dfeOrcamentos,
  dfePortalConsumo,
  dfePortalJobs,
} from '../../electron/main/db/schema'
import * as eventoRepo from '../../electron/main/dfe/repositories/dfe-coleta-eventos'
import * as censoRepo from '../../electron/main/dfe/repositories/dfe-erro-censo'
import {
  formatDuracao,
  montarAutonomia,
  percentil,
} from '../../electron/main/dfe/repositories/dfe-autonomia'
import { dfeAutonomiaKpiSchema, dfeAutonomiaSnapshotSchema } from '../../shared/contracts'

const CNPJ = '11222333000181'
const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261112345678000199550030000012351000012350'
const NOW = '2026-12-20T12:00:00.000Z'
const NOW_MS = Date.parse(NOW)

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function setup() {
  const { db, close } = createDatabase(':memory:')
  cleanup = close
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  return { db, client }
}

function inserirCaso(
  db: ReturnType<typeof setup>['db'],
  input: {
    id: string
    companyId: string
    identidade: string
    estado?: string
    tipo?: 'chave' | 'competencia'
    chaveAcesso?: string | null
    ambiente?: string
    motivo?: string | null
    proximoEm?: string
  },
): void {
  db.insert(dfeColetaCasos)
    .values({
      id: input.id,
      tipo: input.tipo ?? 'chave',
      companyId: input.companyId,
      ambiente: input.ambiente ?? 'producao',
      chaveAcesso: input.chaveAcesso ?? CHAVE_A,
      identidade: input.identidade,
      estado: input.estado ?? 'novo',
      motivo: input.motivo ?? null,
      proximoEm: input.proximoEm ?? NOW,
      criadoEm: NOW,
      atualizadoEm: NOW,
    })
    .run()
}

function kpi(snapshot: ReturnType<typeof montarAutonomia>, id: string) {
  const encontrado = snapshot.kpis.find((item) => item.id === id)
  if (!encontrado) throw new Error(`KPI ${id} ausente`)
  return encontrado
}

describe('painel de autonomia do orquestrador (KPIs)', () => {
  it('publica sempre K1–K10 no contrato estrito e nunca transforma ausência em zero', () => {
    const { db } = setup()
    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })

    expect(snapshot.kpis.map((item) => item.id)).toEqual([
      'K1',
      'K2',
      'K3',
      'K4',
      'K5',
      'K6',
      'K7',
      'K8',
      'K9',
      'K10',
    ])
    expect(() => dfeAutonomiaSnapshotSchema.parse(snapshot)).not.toThrow()

    for (const id of ['K1', 'K2', 'K5', 'K6', 'K7', 'K10']) {
      const item = kpi(snapshot, id)
      expect(item.estado).toBe('nao-medido')
      expect(item.valor).toBeNull()
      expect(item.motivo?.length).toBeGreaterThan(10)
    }
    // Zeros medidos carregam evidência; não são silenciosos.
    for (const id of ['K3', 'K4', 'K8', 'K9']) {
      const item = kpi(snapshot, id)
      expect(item.estado).toBe('medido')
      expect(item.valor).toBe(0)
      expect(item.evidencia.length).toBeGreaterThan(0)
    }
    expect(snapshot.mttr.estado).toBe('nao-medido')
  })

  it('K3 soma limbo (>24 h vencido) e terminal sem evidência', () => {
    const { db, client } = setup()
    inserirCaso(db, {
      id: 'caso-limbo',
      companyId: client.id,
      identidade: 'chave:limbo',
      proximoEm: '2026-12-19T06:00:00.000Z', // 30 h antes de NOW
    })
    inserirCaso(db, {
      id: 'caso-terminal-sem-evidencia',
      companyId: client.id,
      identidade: 'chave:terminal-sem-evidencia',
      chaveAcesso: CHAVE_B,
      estado: 'resolvido',
    })
    inserirCaso(db, {
      id: 'caso-terminal-com-evidencia',
      companyId: client.id,
      identidade: 'chave:terminal-com-evidencia',
      chaveAcesso: '35261112345678000199550030000012361000012360',
      estado: 'resolvido',
    })
    eventoRepo.append(db, {
      casoId: 'caso-terminal-com-evidencia',
      eventoChave: 'evidencia',
      agente: 'verificador',
      agenteVersao: '1',
      acao: 'evidencia',
      desfecho: 'resolvido',
      ocorridoEm: NOW,
    })

    const snapshot = montarAutonomia(db, { modo: 'on', agoraMs: NOW_MS })
    expect(snapshot.fila.limbo).toBe(1)
    expect(snapshot.fila.terminaisSemEvidencia).toBe(1)
    expect(kpi(snapshot, 'K3').valor).toBe(2)
    expect(snapshot.fila.totalCasos).toBe(3)
    expect(snapshot.fila.ativos).toBe(1)
  })

  it('K4 acusa o mesmo (empresa, chave, ambiente) em duas linhas do ledger', () => {
    const { db, client } = setup()
    // O índice único é da identidade: duas identidades diferentes com o mesmo
    // fato fiscal expõem justamente a corrupção que o K4 procura.
    inserirCaso(db, { id: 'dup-1', companyId: client.id, identidade: 'chave:dup-1' })
    inserirCaso(db, { id: 'dup-2', companyId: client.id, identidade: 'chave:dup-2' })
    inserirCaso(db, {
      id: 'unico',
      companyId: client.id,
      identidade: 'chave:unico',
      chaveAcesso: CHAVE_B,
    })

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.duplicidade.grupos).toHaveLength(1)
    expect(snapshot.duplicidade.grupos[0]).toMatchObject({
      companyId: client.id,
      chaveAcesso: CHAVE_A,
      ambiente: 'producao',
      total: 2,
    })
    expect(snapshot.duplicidade.totalExcedente).toBe(1)
    expect(kpi(snapshot, 'K4').valor).toBe(1)
  })

  it('K6 mede p50/p90 por classe de falha a partir da trilha de eventos', () => {
    const { db, client } = setup()
    const base = '2026-12-20T08:00:00.000Z'
    const em = (min: number) => new Date(Date.parse(base) + min * 60_000).toISOString()
    const caso = (id: string) =>
      inserirCaso(db, { id, companyId: client.id, identidade: `chave:${id}` })

    const registrar = (casoId: string, desfecho: string, classe: string | null, min: number) =>
      eventoRepo.append(db, {
        casoId,
        eventoChave: `${casoId}:${desfecho}:${min}`,
        agente: 'aquisicao-xml',
        agenteVersao: '1',
        acao: 'agir',
        desfecho,
        classeErro: classe,
        ocorridoEm: em(min),
      })

    caso('mttr-1')
    registrar('mttr-1', 'falha', 'THROTTLE', 0)
    registrar('mttr-1', 'resolvido', null, 30)

    caso('mttr-2')
    registrar('mttr-2', 'falha', 'THROTTLE', 0)
    registrar('mttr-2', 'resolvido', null, 60)

    caso('mttr-3')
    registrar('mttr-3', 'falha', 'SESSAO', 0)
    registrar('mttr-3', 'resolvido', null, 10)

    caso('mttr-4')
    registrar('mttr-4', 'falha', 'CAPTCHA', 0)

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.mttr.estado).toBe('medido')
    if (snapshot.mttr.estado !== 'medido') return
    const throttle = snapshot.mttr.porClasse.find((item) => item.classe === 'THROTTLE')
    expect(throttle).toMatchObject({ amostras: 2, p50Ms: 30 * 60_000, p90Ms: 60 * 60_000 })
    const sessao = snapshot.mttr.porClasse.find((item) => item.classe === 'SESSAO')
    expect(sessao).toMatchObject({ amostras: 1, p50Ms: 10 * 60_000, p90Ms: 10 * 60_000 })
    // A falha sem resolução não vira amostra (nem zero).
    expect(snapshot.mttr.porClasse.some((item) => item.classe === 'CAPTCHA')).toBe(false)
    expect(snapshot.mttr.amostras).toBe(3)
    expect(kpi(snapshot, 'K6')).toMatchObject({ estado: 'medido', valor: 30 * 60_000 })
  })

  it('K7 reconcilia o orçamento svrs com a janela do portal e conta estouros', () => {
    const { db } = setup()
    db.insert(dfePortalConsumo)
      .values({
        servico: 'svrs-download-xml',
        janelaInicio: NOW,
        janelaCount: 7,
        updatedAt: NOW,
      })
      .run()
    db.insert(dfeOrcamentos)
      .values({
        dimensao: 'svrs',
        chave: 'ip:203.0.113.7',
        janelaInicio: NOW,
        contagem: 7,
        limite: 10,
        atualizadoEm: NOW,
      })
      .run()
    db.insert(dfeOrcamentos)
      .values({
        dimensao: 'sefaz',
        chave: '11222333000181',
        contagem: 11,
        limite: 10,
        atualizadoEm: NOW,
      })
      .run()

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.janela.usadas).toBe(7)
    expect(snapshot.janela.reconciliacao).toMatchObject({
      estado: 'medido',
      orcamentoContagem: 7,
      portalUsadas: 7,
      divergencia: 0,
      janelaAlinhada: true,
    })
    // 1 estouro (sefaz 11/10) + 0 divergência.
    expect(kpi(snapshot, 'K7')).toMatchObject({ estado: 'medido', valor: 1 })
    expect(snapshot.orcamentos).toHaveLength(2)
  })

  it('K7 fica não medido quando dfe_orcamentos está vazio (a janela sozinha não prova débito duplo)', () => {
    const { db } = setup()
    db.insert(dfePortalConsumo)
      .values({ servico: 'svrs-download-xml', janelaInicio: NOW, janelaCount: 3, updatedAt: NOW })
      .run()
    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.janela.reconciliacao.estado).toBe('nao-medido')
    expect(kpi(snapshot, 'K7')).toMatchObject({ estado: 'nao-medido', valor: null })
  })

  it('K8 conta 429/403 registrados na fila do portal e no censo', () => {
    const { db, client } = setup()
    db.insert(dfePortalJobs)
      .values({
        id: 'job-429',
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_A,
        status: 'erro',
        httpStatus: 429,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run()
    db.insert(dfePortalJobs)
      .values({
        id: 'job-ok',
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE_B,
        status: 'importado',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run()
    censoRepo.registrar(db, {
      fingerprint: 'fp-403',
      lane: 'svrs',
      httpStatus: 403,
      classe: 'SESSAO',
      agoraIso: NOW,
    })

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(kpi(snapshot, 'K8')).toMatchObject({ estado: 'medido', valor: 2 })
  })

  it('censo aberto lista fingerprint não triado e ignora o já triado', () => {
    const { db } = setup()
    censoRepo.registrar(db, {
      fingerprint: 'fp-aberto',
      lane: 'svrs',
      httpStatus: 500,
      classe: 'DESCONHECIDO',
      agoraIso: NOW,
    })
    censoRepo.registrar(db, {
      fingerprint: 'fp-triado',
      lane: 'siga',
      classe: 'DESCONHECIDO',
      agoraIso: NOW,
    })
    censoRepo.triar(db, {
      fingerprint: 'fp-triado',
      status: 'regra-criada',
      regraRef: 'tests/unit/dfe-orquestrador-kpis.test.ts',
      agoraIso: NOW,
    })

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.censo.abertos).toBe(1)
    expect(snapshot.censo.itens.map((item) => item.fingerprint)).toEqual(['fp-aberto'])
    expect(snapshot.censo.porClasse).toEqual([{ classe: 'DESCONHECIDO', total: 1 }])
  })

  it('motivos de estacionamento agrupam por motivo, com (sem motivo) explícito', () => {
    const { db, client } = setup()
    inserirCaso(db, {
      id: 'est-1',
      companyId: client.id,
      identidade: 'chave:est-1',
      estado: 'estacionado',
      motivo: 'falha:CAPTCHA',
    })
    inserirCaso(db, {
      id: 'est-2',
      companyId: client.id,
      identidade: 'chave:est-2',
      chaveAcesso: CHAVE_B,
      estado: 'quarentena',
      motivo: null,
    })

    const snapshot = montarAutonomia(db, { modo: 'shadow', agoraMs: NOW_MS })
    expect(snapshot.estacionamento.total).toBe(2)
    expect(snapshot.estacionamento.porMotivo).toEqual([
      { motivo: '(sem motivo)', total: 1 },
      { motivo: 'falha:CAPTCHA', total: 1 },
    ])
  })
})

describe('honestidade do KPI no contrato', () => {
  it('percentil usa posto mais próximo', () => {
    expect(percentil([], 0.5)).toBe(0)
    expect(percentil([10], 0.5)).toBe(10)
    expect(percentil([10, 20, 30, 40], 0.5)).toBe(20)
    expect(percentil([10, 20, 30, 40], 0.9)).toBe(40)
  })

  it('formatDuracao é curto e legível', () => {
    expect(formatDuracao(45_000)).toBe('45s')
    expect(formatDuracao(90_000)).toBe('2min')
    expect(formatDuracao(3_600_000)).toBe('1h')
    expect(formatDuracao(3_900_000)).toBe('1h05')
  })

  it('recusa zero medido sem evidência', () => {
    const resultado = dfeAutonomiaKpiSchema.safeParse({
      id: 'K3',
      titulo: 'Limbo',
      estado: 'medido',
      valor: 0,
      unidade: 'contagem',
      meta: '0',
      fonte: 'dfe_coleta_casos',
      motivo: null,
      observacao: null,
      evidencia: [],
      amostras: 0,
    })
    expect(resultado.success).toBe(false)
  })

  it('K9: nenhum código resolve captcha (asserção estática sustentando o zero)', () => {
    const raiz = path.resolve(process.cwd(), 'electron')
    const arquivos: string[] = []
    const visitar = (dir: string): void => {
      for (const entrada of readdirSync(dir, { withFileTypes: true })) {
        const completo = path.join(dir, entrada.name)
        if (entrada.isDirectory()) visitar(completo)
        else if (entrada.name.endsWith('.ts')) arquivos.push(completo)
      }
    }
    visitar(raiz)

    const marcadores = [
      /solveCaptcha/i,
      /resolverCaptcha/i,
      /captchaSolver/i,
      /2captcha/i,
      /anti-?captcha/i,
      /captcha.*\bocr\b/i,
      /\bocr\b.*captcha/i,
    ]
    const achados = arquivos.flatMap((arquivo) => {
      const texto = readFileSync(arquivo, 'utf8')
      return marcadores
        .filter((marcador) => marcador.test(texto))
        .map((marcador) => `${path.relative(raiz, arquivo)}: ${marcador}`)
    })
    expect(achados).toEqual([])
    expect(arquivos.length).toBeGreaterThan(50)
  })

  it('recusa nao-medido com valor (zero falso)', () => {
    const resultado = dfeAutonomiaKpiSchema.safeParse({
      id: 'K6',
      titulo: 'MTTR',
      estado: 'nao-medido',
      valor: 0,
      unidade: null,
      meta: 'p50/p90',
      fonte: 'dfe_coleta_eventos',
      motivo: 'sem amostras',
      observacao: null,
      evidencia: [],
      amostras: null,
    })
    expect(resultado.success).toBe(false)
  })
})
