import { afterEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs, settings } from '../../electron/main/db/schema'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import { criarRegistro } from '../../electron/main/dfe/orquestrador/registro-especialistas'
import { runOrquestradorTick } from '../../electron/main/dfe/orquestrador/worker'
import type { Especialista } from '../../electron/main/dfe/orquestrador/tipos'
import {
  CONTROLES_ORQUESTRADOR_SETTINGS_KEY,
  criarRuntimeOrquestrador,
  definirModoOrquestradorEmpresa,
  lerControlesOrquestrador,
  modoDespachoEfetivo,
  modoEfetivoEmpresa,
  modoOrquestradorDoAmbiente,
  montarStatusSaida,
  pausarOrquestrador,
  resolverEstadoEmpresa,
  retomarOrquestrador,
} from '../../electron/main/dfe/dfe-saida-status'

import {
  dfeOrquestradorControlesSchema,
  dfeOrquestradorPausaInputSchema,
  dfeOrquestradorRetomadaInputSchema,
} from '../../shared/contracts'

const CNPJ_A = '11222333000181'
const CNPJ_B = '99888777000100'
const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261199888777000100550030000012351000012350'
const AGORA = '2026-12-22T12:00:00.000Z'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function setup() {
  const { db, close } = createDatabase(':memory:')
  cleanup = close
  return db
}

type Db = ReturnType<typeof setup>

function agendarJob(db: Db, client: { id: string; document: string }, chaveAcesso: string): void {
  db.insert(dfeChaveJobs)
    .values({
      id: `job-${chaveAcesso.slice(-6)}`,
      companyId: client.id,
      cnpj: client.document,
      chaveAcesso,
      createdAt: AGORA,
      updatedAt: AGORA,
    })
    .run()
}

function depsWorker(
  db: Db,
  runtime: ReturnType<typeof criarRuntimeOrquestrador>,
  over: { agora?: string } = {},
) {
  return {
    db,
    getSettings: runtime.getSettings,
    isVaultUnlocked: () => true,
    agora: () => new Date(over.agora ?? AGORA),
    especialistas: runtime.especialistas,
    modo: (runtime.modoAtual() === 'on' ? 'on' : 'shadow') as 'on' | 'shadow',
  }
}

describe('contrato do mandato/kill switch', () => {
  it('exige ator e motivo, companyId no escopo empresa e recusa campo extra', () => {
    expect(
      dfeOrquestradorPausaInputSchema.safeParse({ escopo: 'global', motivo: 'x', ator: '' })
        .success,
    ).toBe(false)
    expect(
      dfeOrquestradorPausaInputSchema.safeParse({ escopo: 'global', motivo: '', ator: 'ana' })
        .success,
    ).toBe(false)
    expect(
      dfeOrquestradorPausaInputSchema.safeParse({ escopo: 'empresa', motivo: 'x', ator: 'ana' })
        .success,
    ).toBe(false)
    expect(
      dfeOrquestradorPausaInputSchema.safeParse({
        escopo: 'empresa',
        companyId: 'c1',
        motivo: 'x',
        ator: 'ana',
      }).success,
    ).toBe(true)
    expect(
      dfeOrquestradorPausaInputSchema.safeParse({
        escopo: 'global',
        motivo: 'x',
        ator: 'ana',
        extra: true,
      }).success,
    ).toBe(false)
    expect(
      dfeOrquestradorRetomadaInputSchema.safeParse({ escopo: 'empresa', ator: 'ana' }).success,
    ).toBe(false)
  })

  it('estado persistido é versionado e estrito', () => {
    expect(
      dfeOrquestradorControlesSchema.safeParse({
        versao: 1,
        pausaGlobal: null,
        empresas: {},
        atualizadoEm: null,
      }).success,
    ).toBe(true)
    expect(
      dfeOrquestradorControlesSchema.safeParse({
        versao: 2,
        pausaGlobal: null,
        empresas: {},
        atualizadoEm: null,
      }).success,
    ).toBe(false)
    expect(
      dfeOrquestradorControlesSchema.safeParse({
        versao: 1,
        pausaGlobal: { motivo: 'x', em: AGORA },
        empresas: {},
        atualizadoEm: null,
      }).success,
    ).toBe(false)
    expect(
      dfeOrquestradorControlesSchema.safeParse({
        versao: 1,
        pausaGlobal: null,
        empresas: { c1: { pausa: null, modo: 'turbo' } },
        atualizadoEm: null,
      }).success,
    ).toBe(false)
  })
})

describe('persistência e resolução do mandato', () => {
  it('pausa/retomada global e por empresa sobrevivem e ficam na tabela settings', () => {
    const db = setup()
    const client = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })

    const global = pausarOrquestrador(db, {
      escopo: 'global',
      motivo: 'manutenção',
      ator: 'ana',
      agoraIso: AGORA,
    })
    expect(global.mudou).toBe(true)
    expect(lerControlesOrquestrador(db).pausaGlobal).toEqual({
      motivo: 'manutenção',
      ator: 'ana',
      em: AGORA,
    })
    const row = db
      .select()
      .from(settings)
      .where(eq(settings.key, CONTROLES_ORQUESTRADOR_SETTINGS_KEY))
      .get()
    expect(row).toBeTruthy()

    pausarOrquestrador(db, {
      escopo: 'empresa',
      companyId: client.id,
      motivo: 'investigação',
      ator: 'bia',
      agoraIso: AGORA,
    })
    definirModoOrquestradorEmpresa(db, {
      companyId: client.id,
      modo: 'on',
      motivo: 'piloto',
      ator: 'bia',
      agoraIso: AGORA,
    })
    const controles = lerControlesOrquestrador(db)
    expect(controles.empresas[client.id]).toMatchObject({
      pausa: { motivo: 'investigação', ator: 'bia' },
      modo: 'on',
    })
    expect(
      resolverEstadoEmpresa({
        mandato: { controles, corrompido: false, motivo: null },
        modoAmbiente: 'shadow',
        companyId: client.id,
      }).pausada,
    ).toBe(true)

    const retomadaEmpresa = retomarOrquestrador(db, {
      escopo: 'empresa',
      companyId: client.id,
      ator: 'bia',
      agoraIso: AGORA,
    })
    expect(retomadaEmpresa.mudou).toBe(true)
    expect(lerControlesOrquestrador(db).empresas[client.id]).toEqual({
      pausa: null,
      modo: 'on',
    })

    retomarOrquestrador(db, { escopo: 'global', ator: 'ana', agoraIso: AGORA })
    expect(lerControlesOrquestrador(db).pausaGlobal).toBeNull()
  })

  it('modo por empresa respeita o teto do ambiente e ativa o despacho no piloto', () => {
    const db = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B })
    definirModoOrquestradorEmpresa(db, {
      companyId: a.id,
      modo: 'on',
      motivo: 'piloto',
      ator: 'ana',
      agoraIso: AGORA,
    })
    const controles = lerControlesOrquestrador(db)
    expect(modoEfetivoEmpresa(controles, 'shadow', a.id)).toBe('on')
    expect(modoEfetivoEmpresa(controles, 'shadow', b.id)).toBe('shadow')
    // Piloto liga o despacho mesmo com o ambiente em shadow.
    expect(modoDespachoEfetivo(controles, 'shadow')).toBe('on')
    // O painel de saída mostra o modo EFETIVO e as empresas controladas.
    const status = montarStatusSaida(db, { modoAmbiente: 'shadow', agoraMs: Date.parse(AGORA) })
    expect(status.orquestrador.modo).toBe('on')
    expect(status.orquestrador.modoAmbiente).toBe('shadow')
    expect(status.orquestrador.pausado).toBe(false)
    expect(status.orquestrador.empresas.map((empresa) => empresa.companyId)).toContain(a.id)
    // `off` do ambiente é o teto do boot: override não fura.
    expect(modoEfetivoEmpresa(controles, 'off', a.id)).toBe('off')
    // Pausa global derruba o despacho.
    pausarOrquestrador(db, { escopo: 'global', motivo: 'stop', ator: 'ana', agoraIso: AGORA })
    expect(modoDespachoEfetivo(lerControlesOrquestrador(db), 'on')).toBe('off')
  })

  it('modo do ambiente continua sendo lido quando não há override', () => {
    expect(modoOrquestradorDoAmbiente({ AURUMBIT_ORQUESTRADOR: 'on' })).toBe('on')
    expect(modoOrquestradorDoAmbiente({ AURUMBIT_ORQUESTRADOR: 'off' })).toBe('off')
    expect(modoOrquestradorDoAmbiente({})).toBe('shadow')
  })
})

describe('worker do orquestrador e o mandato em runtime', () => {
  it('pausa global para o tick no mesmo instante, sem materializar nem consumir tentativa', async () => {
    const db = setup()
    const client = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const agir = vi.fn(async () => ({ tipo: 'progresso' as const, proximoEm: AGORA }))
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir,
    }
    // Caso e fila coerentes: a política escolhe `aquisicao-xml` pelos fatos.
    agendarJob(db, client, CHAVE_A)
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE_A },
      AGORA,
    )
    const runtime = criarRuntimeOrquestrador({
      db,
      modoAmbiente: 'on',
      getSettings: () => ({ dfeModuleEnabled: true }),
      especialistas: criarRegistro([especialista]),
    })

    pausarOrquestrador(db, {
      escopo: 'global',
      motivo: 'parar tudo',
      ator: 'ana',
      agoraIso: AGORA,
    })
    const parado = await runOrquestradorTick(depsWorker(db, runtime))
    expect(parado).toMatchObject({ skipped: 'desativado' })
    expect(agir).not.toHaveBeenCalled()
    const depois = casoRepo.getById(db, caso.id)!
    expect(depois.estado).toBe('novo')
    expect(depois.tentativas).toBe(0)

    retomarOrquestrador(db, { escopo: 'global', ator: 'ana', agoraIso: AGORA })
    const rodando = await runOrquestradorTick(depsWorker(db, runtime))
    expect('skipped' in rodando).toBe(false)
    expect(agir).toHaveBeenCalledTimes(1)
  })

  it('modo por empresa: só a empresa em `on` despacha; a demais reagenda sem tentativa', async () => {
    const db = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B })
    agendarJob(db, a, CHAVE_A)
    agendarJob(db, b, CHAVE_B)
    const chamadas: string[] = []
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir: async (fatos) => {
        chamadas.push(fatos.caso.companyId)
        return { tipo: 'progresso', proximoEm: AGORA }
      },
    }
    definirModoOrquestradorEmpresa(db, {
      companyId: a.id,
      modo: 'on',
      motivo: 'piloto',
      ator: 'ana',
      agoraIso: AGORA,
    })
    const runtime = criarRuntimeOrquestrador({
      db,
      modoAmbiente: 'shadow',
      getSettings: () => ({ dfeModuleEnabled: true }),
      especialistas: criarRegistro([especialista]),
    })
    expect(runtime.modoAtual()).toBe('on')

    await runOrquestradorTick(depsWorker(db, runtime))

    expect(chamadas).toEqual([a.id])
    const casoB = casoRepo.listarAtivos(db).find((caso) => caso.companyId === b.id)
    expect(casoB).toBeTruthy()
    expect(casoB!.tentativas).toBe(0)
  })

  it('pausa por empresa: não despacha e reagenda em 15 min sem consumir tentativa', async () => {
    const db = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B })
    agendarJob(db, a, CHAVE_A)
    agendarJob(db, b, CHAVE_B)
    const chamadas: string[] = []
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir: async (fatos) => {
        chamadas.push(fatos.caso.companyId)
        return { tipo: 'progresso', proximoEm: AGORA }
      },
    }
    pausarOrquestrador(db, {
      escopo: 'empresa',
      companyId: a.id,
      motivo: 'investigação',
      ator: 'ana',
      agoraIso: AGORA,
    })
    const runtime = criarRuntimeOrquestrador({
      db,
      modoAmbiente: 'on',
      getSettings: () => ({ dfeModuleEnabled: true }),
      especialistas: criarRegistro([especialista]),
    })

    await runOrquestradorTick(depsWorker(db, runtime))

    expect(chamadas).toEqual([b.id])
    const casoA = casoRepo.listarAtivos(db).find((caso) => caso.companyId === a.id)
    expect(casoA).toBeTruthy()
    expect(casoA!.tentativas).toBe(0)
    // Recheck de 15 min, não retry quente.
    expect(Date.parse(casoA!.proximoEm) - Date.parse(AGORA)).toBe(15 * 60_000)
  })
})
