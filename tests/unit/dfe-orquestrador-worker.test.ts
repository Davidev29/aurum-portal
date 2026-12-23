import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeChaveJobs } from '../../electron/main/db/schema'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import { criarRegistro } from '../../electron/main/dfe/orquestrador/registro-especialistas'
import {
  runOrquestradorBoot,
  runOrquestradorTick,
} from '../../electron/main/dfe/orquestrador/worker'
import type { Especialista } from '../../electron/main/dfe/orquestrador/tipos'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const AGORA = '2026-12-19T12:00:00.000Z'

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

function deps(
  db: ReturnType<typeof setup>['db'],
  over: {
    settings?: { dfeModuleEnabled?: boolean }
    unlocked?: boolean
    reconciliarBoot?: Parameters<typeof runOrquestradorBoot>[0]['reconciliarBoot']
    especialistas?: Especialista[]
    modo?: 'shadow' | 'on'
  } = {},
) {
  return {
    db,
    getSettings: () => over.settings ?? { dfeModuleEnabled: true },
    isVaultUnlocked: () => over.unlocked ?? true,
    agora: () => new Date(AGORA),
    especialistas: criarRegistro(over.especialistas ?? []),
    modo: over.modo,
    reconciliarBoot: over.reconciliarBoot,
  }
}

describe('worker do orquestrador', () => {
  it('reconciliação de boot roda e é idempotente', async () => {
    const { db, client } = setup()
    db.insert(dfeChaveJobs)
      .values({
        id: 'job-1',
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE,
        createdAt: AGORA,
        updatedAt: AGORA,
      })
      .run()
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      AGORA,
    )
    casoRepo.aplicarTransicao(db, {
      id: caso.id,
      de: 'novo',
      para: 'em_coleta',
      versaoEsperada: caso.versao,
      agoraIso: AGORA,
    })
    casoRepo.aplicarTransicao(db, {
      id: caso.id,
      de: 'em_coleta',
      para: 'xml_recebido',
      versaoEsperada: caso.versao + 1,
      agoraIso: AGORA,
    })

    const primeiro = await runOrquestradorBoot(deps(db))
    expect(primeiro).toMatchObject({ divergencias: 1, estacionadas: 1 })
    const segundo = await runOrquestradorBoot(deps(db))
    expect(segundo).toMatchObject({ divergencias: 0, estacionadas: 0 })
  })

  it('não reconcilia com módulo desligado nem com cofre bloqueado', async () => {
    const { db } = setup()
    const reconciliarBoot = vi.fn(() => ({
      divergencias: 0,
      corrigidas: 0,
      estacionadas: 0,
    }))
    expect(
      await runOrquestradorBoot(
        deps(db, { settings: { dfeModuleEnabled: false }, reconciliarBoot }),
      ),
    ).toBeNull()
    expect(await runOrquestradorBoot(deps(db, { unlocked: false, reconciliarBoot }))).toBeNull()
    expect(reconciliarBoot).not.toHaveBeenCalled()
    expect(await runOrquestradorBoot(deps(db, { reconciliarBoot }))).toEqual({
      casosAnalisados: 0,
      divergencias: 0,
      corrigidas: 0,
      estacionadas: 0,
    })
    expect(reconciliarBoot).toHaveBeenCalledTimes(1)
  })

  it('tick sem modo explícito não invoca especialista (shadow default)', async () => {
    const { db, client } = setup()
    db.insert(dfeChaveJobs)
      .values({
        id: 'job-1',
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE,
        createdAt: AGORA,
        updatedAt: AGORA,
      })
      .run()
    const agir = vi.fn(async () => ({ tipo: 'progresso' as const, proximoEm: AGORA }))
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir,
    }
    const resultado = await runOrquestradorTick(deps(db, { especialistas: [especialista] }))
    expect('skipped' in resultado).toBe(false)
    expect(agir).not.toHaveBeenCalled()
    expect(casoRepo.listarAtivos(db)).toHaveLength(1)
  })

  it('tick em modo on invoca o especialista', async () => {
    const { db, client } = setup()
    db.insert(dfeChaveJobs)
      .values({
        id: 'job-1',
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: CHAVE,
        createdAt: AGORA,
        updatedAt: AGORA,
      })
      .run()
    const agir = vi.fn(async () => ({ tipo: 'progresso' as const, proximoEm: AGORA }))
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir,
    }
    await runOrquestradorTick(deps(db, { especialistas: [especialista], modo: 'on' }))
    expect(agir).toHaveBeenCalledTimes(1)
  })
})
