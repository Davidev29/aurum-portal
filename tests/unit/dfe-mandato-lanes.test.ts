import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { settings } from '../../electron/main/db/schema'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as portalJobsRepo from '../../electron/main/dfe/repositories/dfe-portal-jobs'
import * as sigaRepo from '../../electron/main/dfe/repositories/dfe-siga-competencias'
import * as statusRepo from '../../electron/main/dfe/repositories/dfe-status-checks'
import { runChaveRecoveryTick } from '../../electron/main/dfe/dfe-chave-recovery'
import { runDfeStatusTick } from '../../electron/main/dfe/dfe-status-runner'
import { runDfePortalTick } from '../../electron/main/dfe/dfe-portal-worker'
import {
  mesCorrente,
  planejarCompetenciasSiga,
} from '../../electron/main/dfe/dfe-siga-competencias-runner'
import { executarRodadaSigaAutomatica } from '../../electron/main/dfe/dfe-siga-automatica-worker'
import {
  CONTROLES_ORQUESTRADOR_SETTINGS_KEY,
  criarMandatoRuntime,
  definirModoOrquestradorEmpresa,
  montarControlesView,
  montarStatusSaida,
  pausarOrquestrador,
} from '../../electron/main/dfe/dfe-saida-status'
import type { SigaXlsxFonte } from '../../electron/main/dfe/dfe-siga-coleta'
import type { ConsultaProtocoloResultado } from '../../electron/main/dfe/nfe-consulta-protocolo-client'
import { chaveComDv } from './dfe-signing-fixtures'

/**
 * Mandato em runtime nas lanes antigas.
 *
 * A regra é ÚNICA (dfe-saida-status): pausa vence tudo; `on` é do orquestrador;
 * `shadow` é da lane antiga; `off` não coleta; o ambiente é teto. Cada teste
 * prova uma lane: nada é reivindicado, nenhuma sessão/transporte abre e a
 * tentativa não é consumida quando a empresa está bloqueada.
 */

const CNPJ_A = '11222333000181'
const CNPJ_B = '99888777000100'
const CHAVE_A = chaveComDv('3526111234567800019955003000001234100001234')
const CHAVE_B = chaveComDv('3526119988877700010055003000001235100001235')
const AGORA = '2026-12-22T12:00:00.000Z'
const AGORA_MS = Date.parse(AGORA)
const RECHECK_MS = 15 * 60_000

const limpezas: Array<() => void> = []
afterEach(() => {
  while (limpezas.length > 0) limpezas.pop()!()
})

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-mandato-'))
  const { db, close } = createDatabase(':memory:')
  limpezas.push(close)
  const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A, uf: 'CE' })
  const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B, uf: 'CE' })
  const mandato = (modoAmbiente: 'off' | 'shadow' | 'on' = 'shadow') =>
    criarMandatoRuntime({ db, modoAmbiente })
  const pausar = (escopo: 'empresa' | 'global', companyId?: string) =>
    pausarOrquestrador(db, {
      escopo,
      companyId,
      motivo: 'teste de mandato',
      ator: 'ana',
      agoraIso: AGORA,
    })
  const fixarModo = (companyId: string, modo: 'off' | 'shadow' | 'on' | null) =>
    definirModoOrquestradorEmpresa(db, {
      companyId,
      modo,
      motivo: 'teste de modo',
      ator: 'ana',
      agoraIso: AGORA,
    })
  return { db, root, a, b, mandato, pausar, fixarModo }
}

type Ctx = ReturnType<typeof setup>

function fakeFetch(): typeof fetch {
  return (async () => {
    throw new Error('rede desligada no teste')
  }) as unknown as typeof fetch
}

function respostaAutorizada(chave: string): ConsultaProtocoloResultado {
  return {
    cStat: '100',
    xMotivo: 'Autorizado o uso da NF-e',
    chNFe: chave,
    nProt: '135260000000001',
    dhRecbto: AGORA,
    digVal: null,
    cancelada: false,
    denegada: false,
    inexistente: false,
    situacao: 'autorizada',
    eventos: [],
    xml: null,
  }
}

function esperaRecheck(iso: string | null | undefined): boolean {
  if (!iso) return false
  const delta = Date.parse(iso) - AGORA_MS
  return delta >= RECHECK_MS - 1_000 && delta <= RECHECK_MS + 60_000
}

// ---------------------------------------------------------------------------
// Regra única: pausa + modo efetivo por empresa
// ---------------------------------------------------------------------------

describe('resolução única do estado efetivo por empresa', () => {
  it('shadow opera lane antiga; on é do orquestrador; off não coleta', () => {
    const { db, a, b, mandato, fixarModo } = setup()
    expect(mandato('shadow').podeLaneLegada(a.id)).toBe(true)
    expect(mandato('shadow').podeOrquestrador(a.id)).toBe(false)

    fixarModo(a.id, 'on')
    fixarModo(b.id, 'off')
    const m = mandato('shadow')
    expect(m.estado(a.id).modo).toBe('on')
    expect(m.podeLaneLegada(a.id)).toBe(false)
    expect(m.podeOrquestrador(a.id)).toBe(true)
    expect(m.estado(b.id).modo).toBe('off')
    expect(m.podeLaneLegada(b.id)).toBe(false)
    expect(m.podeOrquestrador(b.id)).toBe(false)
    // O teto global continua valendo: `off` do ambiente não é furado.
    const comTeto = criarMandatoRuntime({ db, modoAmbiente: 'off' })
    expect(comTeto.estado(a.id).modo).toBe('off')
    expect(comTeto.podeOrquestrador(a.id)).toBe(false)
    expect(comTeto.podeLaneLegada(a.id)).toBe(false)
  })

  it('pausa por empresa e pausa global bloqueiam as duas pontas e explicam o motivo', () => {
    const { a, mandato, pausar } = setup()
    pausar('empresa', a.id)
    const porEmpresa = mandato('shadow').estado(a.id)
    expect(porEmpresa).toMatchObject({ pausada: true, pausaOrigem: 'empresa' })
    expect(porEmpresa.motivo).toContain('ana')
    expect(mandato('shadow').podeLaneLegada(a.id)).toBe(false)

    pausar('global')
    const global = mandato('on').estado(a.id)
    expect(global).toMatchObject({ pausada: true, pausaOrigem: 'global' })
    expect(mandato('on').modoDespacho()).toBe('off')
  })

  it('mandato ilegível é fail-closed: nenhuma empresa coleta e o motivo aparece', () => {
    const { db, a, mandato } = setup()
    db.insert(settings)
      .values({
        key: CONTROLES_ORQUESTRADOR_SETTINGS_KEY,
        value: { versao: 99, pausaGlobal: null, empresas: {}, atualizadoEm: null },
        updatedAt: AGORA,
      })
      .run()
    const m = mandato('on')
    const estado = m.estado(a.id)
    expect(estado.pausada).toBe(true)
    expect(estado.pausaOrigem).toBe('mandato-corrompido')
    expect(estado.motivo).toMatch(/ilegível/i)
    expect(m.podeLaneLegada(a.id)).toBe(false)
    expect(m.podeOrquestrador(a.id)).toBe(false)
    expect(m.modoDespacho()).toBe('off')
    const view = montarControlesView(db, { modoAmbiente: 'on' })
    expect(view.mandatoCorrompido).toBe(true)
    expect(view.motivoMandato).toMatch(/ilegível/i)
    expect(view.modoEfetivo).toBe('off')
  })
})

// ---------------------------------------------------------------------------
// Lane: recuperação por chave
// ---------------------------------------------------------------------------

describe('lane de recuperação por chave', () => {
  function enfileirar(ctx: Ctx) {
    chaveJobsRepo.enqueue(ctx.db, {
      companyId: ctx.a.id,
      cnpj: CNPJ_A,
      chaves: [CHAVE_A],
    })
    chaveJobsRepo.enqueue(ctx.db, {
      companyId: ctx.b.id,
      cnpj: CNPJ_B,
      chaves: [CHAVE_B],
    })
  }

  it.each(['empresa', 'global'] as const)(
    'empresa bloqueada (%s) não é reivindicada, não abre transporte e não consome tentativa',
    async (escopo) => {
      const ctx = setup()
      enfileirar(ctx)
      ctx.pausar(escopo, escopo === 'empresa' ? ctx.a.id : undefined)
      const empresas: string[] = []
      const out = await runChaveRecoveryTick({
        db: ctx.db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        vault: {},
        now: () => AGORA_MS,
        maxPerRun: 5,
        resolveTransports: async (companyId) => {
          empresas.push(companyId)
          return [{ cnpj: companyId === ctx.a.id ? CNPJ_A : CNPJ_B, fetchImpl: fakeFetch() }]
        },
        baixarXmlSvrs: async () => ({ status: 'erro', mensagem: 'fake' }) as never,
        mandato: ctx.mandato('shadow'),
      })
      expect(empresas).not.toContain(ctx.a.id)
      expect(out.pausadas).toBeGreaterThanOrEqual(1)
      const jobA = chaveJobsRepo.getByCompanyChave(ctx.db, ctx.a.id, CHAVE_A)!
      expect(jobA.attempts).toBe(0)
      expect(jobA.status).toBe('pendente')
      expect(esperaRecheck(jobA.nextRetryAt)).toBe(true)
    },
  )

  it('modo off e modo on também retiram a empresa da lane antiga', async () => {
    const ctx = setup()
    enfileirar(ctx)
    ctx.fixarModo(ctx.a.id, 'on')
    ctx.fixarModo(ctx.b.id, 'off')
    const empresas: string[] = []
    const out = await runChaveRecoveryTick({
      db: ctx.db,
      getSettings: () => ({ dfeModuleEnabled: true }) as never,
      isVaultUnlocked: () => true,
      vault: {},
      now: () => AGORA_MS,
      resolveTransports: async (companyId) => {
        empresas.push(companyId)
        return [{ cnpj: CNPJ_A, fetchImpl: fakeFetch() }]
      },
      baixarXmlSvrs: async () => ({ status: 'erro', mensagem: 'fake' }) as never,
      mandato: ctx.mandato('shadow'),
    })
    expect(empresas).toEqual([])
    // `on`/`off` não são pausa: as linhas não são tocadas.
    expect(out.pausadas).toBe(0)
    expect(out.bloqueadasPorModo).toBe(2)
  })

  it('mandato ilegível não deixa nenhuma chave rodar', async () => {
    const ctx = setup()
    enfileirar(ctx)
    ctx.db
      .insert(settings)
      .values({
        key: CONTROLES_ORQUESTRADOR_SETTINGS_KEY,
        value: { quebrado: true },
        updatedAt: AGORA,
      })
      .run()
    const empresas: string[] = []
    const out = await runChaveRecoveryTick({
      db: ctx.db,
      getSettings: () => ({ dfeModuleEnabled: true }) as never,
      isVaultUnlocked: () => true,
      vault: {},
      now: () => AGORA_MS,
      resolveTransports: async (companyId) => {
        empresas.push(companyId)
        return []
      },
      mandato: criarMandatoRuntime({ db: ctx.db, modoAmbiente: 'on' }),
    })
    expect(empresas).toEqual([])
    expect(out.pausadas).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// Lane: verificação de status
// ---------------------------------------------------------------------------

describe('lane de verificação de status', () => {
  function documentos(ctx: Ctx) {
    for (const [client, chave, cnpj] of [
      [ctx.a, CHAVE_A, CNPJ_A],
      [ctx.b, CHAVE_B, CNPJ_B],
    ] as const) {
      docRepo.upsert(ctx.db, {
        companyId: client.id,
        chaveAcesso: chave,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: '12345678000199',
        destinatarioCnpj: cnpj,
        xmlPath: `dfe/${chave}.xml`,
        xmlHash: `hash-${chave}`,
      })
    }
  }

  it('empresa pausada não é consultada, não abre transporte e mantém tentativa/veredito', async () => {
    const ctx = setup()
    documentos(ctx)
    ctx.pausar('empresa', ctx.a.id)
    const consultadas: string[] = []
    const out = await runDfeStatusTick({
      db: ctx.db,
      getSettings: () => ({ dfeModuleEnabled: true }) as never,
      isVaultUnlocked: () => true,
      vault: {},
      now: () => AGORA_MS,
      pacingMs: 0,
      sleep: async () => undefined,
      resolveTransport: async (companyId) => ({
        fetchImpl: fakeFetch(),
        cnpj: companyId === ctx.a.id ? CNPJ_A : CNPJ_B,
      }),
      consultarProtocolo: async (input) => {
        consultadas.push(input.chave)
        return respostaAutorizada(input.chave)
      },
      mandato: ctx.mandato('shadow'),
    })
    expect(consultadas).toEqual([CHAVE_B])
    expect(out.pausadas).toBe(1)
    const checkA = statusRepo.getPorChave(ctx.db, ctx.a.id, CHAVE_A)!
    expect(checkA.attempts).toBe(0)
    expect(checkA.situacao).toBe('pendente')
    expect(esperaRecheck(checkA.proximaConsultaAt)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Lane: worker do portal por chave
// ---------------------------------------------------------------------------

describe('lane do portal por chave', () => {
  it('empresa pausada não é reivindicada e o job é adiado sem tentativa', async () => {
    const ctx = setup()
    const jobA = portalJobsRepo.enqueue(ctx.db, {
      companyId: ctx.a.id,
      cnpj: CNPJ_A,
      chaveAcesso: CHAVE_A,
    })
    portalJobsRepo.enqueue(ctx.db, {
      companyId: ctx.b.id,
      cnpj: CNPJ_B,
      chaveAcesso: CHAVE_B,
    })
    ctx.pausar('empresa', ctx.a.id)
    const consultadas: string[] = []
    const out = await runDfePortalTick({
      db: ctx.db,
      getSettings: () => ({ dfeModuleEnabled: true, filesRoot: { path: ctx.root } }) as never,
      isVaultUnlocked: () => true,
      vault: {},
      now: () => AGORA_MS,
      enablePortalCe: true,
      enableChaveRecovery: false,
      enableStatusCheck: false,
      mandato: ctx.mandato('shadow'),
      resolveTransporte: async (companyId) => ({
        fetchImpl: fakeFetch(),
        cnpj: companyId === ctx.a.id ? CNPJ_A : CNPJ_B,
      }),
      consultarPorChave: async (input) => {
        consultadas.push(input.chave)
        return { status: 'captcha', detail: 'captcha' }
      },
    })
    expect(consultadas).toEqual([CHAVE_B])
    expect(out.pausadas).toBe(1)
    const depois = portalJobsRepo.get(ctx.db, jobA.id)!
    expect(depois.status).toBe('pendente')
    expect(depois.attempts).toBe(0)
    expect(esperaRecheck(depois.nextRetryAt)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Lane: SIGA (planejamento + execução)
// ---------------------------------------------------------------------------

class FonteFake implements SigaXlsxFonte {
  chamadas: string[] = []
  encerradas: string[] = []
  async obter(input: { companyId: string }): Promise<never[]> {
    this.chamadas.push(input.companyId)
    return []
  }
  async encerrar(companyId: string): Promise<void> {
    this.encerradas.push(companyId)
  }
}

describe('lane do SIGA', () => {
  function rodada(ctx: Ctx, fonte: FonteFake, modo: 'off' | 'shadow' | 'on' = 'shadow') {
    return executarRodadaSigaAutomatica({
      db: ctx.db,
      fonte,
      getSettings: () => ({ dfeModuleEnabled: true }),
      isVaultUnlocked: () => true,
      now: () => AGORA_MS,
      mandato: ctx.mandato(modo),
      listarElegiveis: () => [
        { companyId: ctx.a.id, document: CNPJ_A, anchor: CNPJ_A },
        { companyId: ctx.b.id, document: CNPJ_B, anchor: CNPJ_B },
      ],
    })
  }

  it('empresa pausada não abre sessão e tem as linhas adiadas sem tentativa', async () => {
    const ctx = setup()
    const fonte = new FonteFake()
    const corrente = mesCorrente()
    planejarCompetenciasSiga(ctx.db, {
      companyId: ctx.a.id,
      cnpj: CNPJ_A,
      modelos: ['55'],
      periodoIni: corrente,
      periodoFim: corrente,
    })
    ctx.pausar('empresa', ctx.a.id)
    const out = await rodada(ctx, fonte)
    // Uma sessão por empresa (pode haver mais de uma competência/modelo).
    expect([...new Set(fonte.chamadas)]).toEqual([ctx.b.id])
    expect(out.pausadas).toBe(1)
    const linhaA = sigaRepo.get(ctx.db, ctx.a.id, '55', corrente)!
    expect(linhaA.attempts).toBe(0)
    expect(esperaRecheck(linhaA.nextRetryAt)).toBe(true)
  })

  it('modo on planeja mas não executa; modo off nem planeja', async () => {
    const ctx = setup()
    const fonte = new FonteFake()
    const corrente = mesCorrente()
    ctx.fixarModo(ctx.a.id, 'on')
    ctx.fixarModo(ctx.b.id, 'off')
    await rodada(ctx, fonte)
    // A empresa em `on` tem linhas (o orquestrador as drena), mas não é
    // executada pela lane antiga; `off` não ganha linha nenhuma.
    expect(sigaRepo.get(ctx.db, ctx.a.id, '55', corrente)).toBeTruthy()
    expect(sigaRepo.get(ctx.db, ctx.b.id, '55', corrente)).toBeNull()
    expect(fonte.chamadas).toEqual([])
  })

  it('modo shadow executa a empresa pela lane antiga', async () => {
    const ctx = setup()
    const fonte = new FonteFake()
    await rodada(ctx, fonte, 'shadow')
    expect(fonte.chamadas).toContain(ctx.a.id)
    expect(fonte.chamadas).toContain(ctx.b.id)
  })
})

// ---------------------------------------------------------------------------
// Contadores do painel refletem o mandato
// ---------------------------------------------------------------------------

describe('contadores do painel', () => {
  it('separa devidos da lane antiga, do orquestrador e bloqueados', () => {
    const ctx = setup()
    chaveJobsRepo.enqueue(ctx.db, { companyId: ctx.a.id, cnpj: CNPJ_A, chaves: [CHAVE_A] })
    chaveJobsRepo.enqueue(ctx.db, { companyId: ctx.b.id, cnpj: CNPJ_B, chaves: [CHAVE_B] })
    ctx.fixarModo(ctx.a.id, 'on')

    const sombra = montarStatusSaida(ctx.db, { modoAmbiente: 'shadow', agoraMs: AGORA_MS })
    expect(sombra.chaves.devidosAgora).toBe(2)
    expect(sombra.chaves.devidosOrquestrador).toBe(1)
    expect(sombra.chaves.devidosLegado).toBe(1)
    expect(sombra.chaves.devidosBloqueados).toBe(0)

    ctx.pausar('global')
    const pausado = montarStatusSaida(ctx.db, { modoAmbiente: 'shadow', agoraMs: AGORA_MS })
    expect(pausado.chaves.devidosBloqueados).toBe(2)
    expect(pausado.chaves.devidosLegado).toBe(0)
    expect(pausado.chaves.devidosOrquestrador).toBe(0)
    expect(pausado.orquestrador.modo).toBe('off')
  })
})
