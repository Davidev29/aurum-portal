import { mkdtempSync, writeFileSync } from 'node:fs'
import os, { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfePortalJobs } from '../../electron/main/db/schema'
import { registerDfeHandlers } from '../../electron/main/dfe/dfe-handlers'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { lerControlesOrquestrador } from '../../electron/main/dfe/dfe-saida-status'
import {
  IPC,
  dfeQuarantineRetomarInputSchema,
  dfeRequerHumanoRetomarInputSchema,
  dfeRequerHumanoSnapshotSchema,
} from '../../shared/contracts'

const CNPJ_A = '11222333000181'
const CNPJ_B = '99888777000100'
const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261199888777000100550030000012351000012350'
const AGORA = '2026-12-22T12:00:00.000Z'
const FUTURO = '2026-12-23T12:00:00.000Z'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function setup(over: { filesRootPath?: string } = {}) {
  const { db, close } = createDatabase(':memory:')
  cleanup = close
  const audit = vi.fn()
  const fns = new Map<string, (input: never) => Promise<unknown>>()
  const handle = ((channel: string, _schema: unknown, fn: (input: never) => Promise<unknown>) => {
    fns.set(channel, fn)
  }) as never
  registerDfeHandlers({
    handle,
    db,
    getSettings: () =>
      ({
        dfeModuleEnabled: true,
        filesRoot: over.filesRootPath ? { path: over.filesRootPath } : null,
      }) as never,
    isVaultUnlocked: () => true,
    audit,
    vault: {},
  } as never)
  const chamar = <T>(channel: string, input?: unknown): Promise<T> => {
    const fn = fns.get(channel)
    if (!fn) throw new Error(`canal ausente: ${channel}`)
    return fn(input as never) as Promise<T>
  }
  return { db, chamar, audit }
}

function inserirJobRequerHumano(
  db: ReturnType<typeof setup>['db'],
  input: { id: string; companyId: string; cnpj: string; chave: string; motivo: string },
): void {
  db.insert(dfePortalJobs)
    .values({
      id: input.id,
      companyId: input.companyId,
      cnpj: input.cnpj,
      chaveAcesso: input.chave,
      status: 'requer-humano',
      attempts: 2,
      lastError: input.motivo,
      nextRetryAt: FUTURO,
      createdAt: AGORA,
      updatedAt: AGORA,
    })
    .run()
}

describe('contratos de requer-humano e quarentena', () => {
  it('retomada exige confirmação explícita e não pede nome de ninguém', () => {
    expect(dfeRequerHumanoRetomarInputSchema.safeParse({ companyId: 'c1' }).success).toBe(false)
    expect(
      dfeRequerHumanoRetomarInputSchema.safeParse({
        companyId: 'c1',
        confirmado: false,
      }).success,
    ).toBe(false)
    // Por empresa e global (sem companyId): ambos válidos sem ator.
    expect(
      dfeRequerHumanoRetomarInputSchema.safeParse({ companyId: 'c1', confirmado: true }).success,
    ).toBe(true)
    expect(dfeRequerHumanoRetomarInputSchema.safeParse({ confirmado: true }).success).toBe(true)
  })

  it('quarentena exige ator, motivo e confirmação; snapshot não aceita total negativo', () => {
    expect(dfeQuarantineRetomarInputSchema.safeParse({ id: 'q1' }).success).toBe(false)
    expect(
      dfeQuarantineRetomarInputSchema.safeParse({
        id: 'q1',
        ator: 'ana',
        motivo: 'revisar',
        confirmado: true,
        extra: 1,
      }).success,
    ).toBe(false)
    expect(
      dfeQuarantineRetomarInputSchema.safeParse({
        id: 'q1',
        ator: 'ana',
        motivo: 'revisar',
        confirmado: true,
      }).success,
    ).toBe(true)
    expect(
      dfeRequerHumanoSnapshotSchema.safeParse({
        geradoEm: AGORA,
        total: -1,
        grupos: [],
      }).success,
    ).toBe(false)
  })
})

describe('handlers do mandato/kill switch', () => {
  it('pausa global persiste, audita ator/motivo e aparece no painel', async () => {
    const { db, chamar, audit } = setup()
    await chamar(IPC.dfe.orquestrador.pausar, {
      escopo: 'global',
      motivo: 'manutenção do portal',
      ator: 'ana',
    })
    expect(lerControlesOrquestrador(db).pausaGlobal).toMatchObject({
      motivo: 'manutenção do portal',
      ator: 'ana',
    })
    expect(audit).toHaveBeenCalledWith(
      'dfe.orquestrador.pausa',
      'app',
      null,
      expect.objectContaining({ ator: 'ana', motivo: 'manutenção do portal', escopo: 'global' }),
    )
    const view = await chamar<{
      pausaGlobal: { ator: string } | null
      modoEfetivo: string
    }>(IPC.dfe.orquestrador.controles)
    expect(view.pausaGlobal?.ator).toBe('ana')
    expect(view.modoEfetivo).toBe('off')
    // Retomada auditada limpa a pausa.
    await chamar(IPC.dfe.orquestrador.retomar, { escopo: 'global', ator: 'ana' })
    expect(lerControlesOrquestrador(db).pausaGlobal).toBeNull()
    expect(audit).toHaveBeenCalledWith(
      'dfe.orquestrador.retomada',
      'app',
      null,
      expect.objectContaining({ ator: 'ana', escopo: 'global', mudou: true }),
    )
  })

  it('pausa de empresa inexistente é recusada antes de gravar', async () => {
    const { chamar, audit } = setup()
    await expect(
      chamar(IPC.dfe.orquestrador.pausar, {
        escopo: 'empresa',
        companyId: 'empresa-que-nao-existe',
        motivo: 'x',
        ator: 'ana',
      }),
    ).rejects.toThrow(/Cliente nao encontrado/)
    expect(audit).not.toHaveBeenCalled()
  })

  it('modo por empresa é auditado com o valor anterior e o novo', async () => {
    const { db, chamar, audit } = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    await chamar(IPC.dfe.orquestrador.definirModoEmpresa, {
      companyId: a.id,
      modo: 'on',
      motivo: 'piloto de uma empresa',
      ator: 'ana',
    })
    expect(lerControlesOrquestrador(db).empresas[a.id]?.modo).toBe('on')
    expect(audit).toHaveBeenCalledWith(
      'dfe.orquestrador.modo_empresa',
      'client',
      a.id,
      expect.objectContaining({ ator: 'ana', modoAnterior: null, modoNovo: 'on' }),
    )
  })
})

describe('handlers de captcha/requer-humano', () => {
  it('agrupa por empresa sem esconder jobs e nada muda só por ler', async () => {
    const { db, chamar } = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B })
    inserirJobRequerHumano(db, {
      id: 'j1',
      companyId: a.id,
      cnpj: CNPJ_A,
      chave: CHAVE_A,
      motivo: 'captcha no portal',
    })
    inserirJobRequerHumano(db, {
      id: 'j2',
      companyId: a.id,
      cnpj: CNPJ_A,
      chave: CHAVE_B,
      motivo: 'captcha no portal',
    })
    inserirJobRequerHumano(db, {
      id: 'j3',
      companyId: b.id,
      cnpj: CNPJ_B,
      chave: CHAVE_B,
      motivo: 'sessão expirada',
    })
    const snapshot = await chamar<{
      total: number
      grupos: Array<{
        companyId: string
        companyName: string | null
        portal: string
        motivos: string[]
        total: number
        proximaVerificacao: string | null
      }>
    }>(IPC.dfe.portal.requerHumano)
    expect(snapshot.total).toBe(3)
    const grupoA = snapshot.grupos.find((grupo) => grupo.companyId === a.id)
    expect(grupoA).toMatchObject({
      companyName: 'ALFA',
      portal: 'SEFAZ-CE',
      motivos: ['captcha no portal'],
      total: 2,
      proximaVerificacao: FUTURO,
    })
    const grupoB = snapshot.grupos.find((grupo) => grupo.companyId === b.id)
    expect(grupoB).toMatchObject({ total: 1, motivos: ['sessão expirada'] })
    // Ler não retoma nada: os três continuam requer-humano.
    const status = db
      .select({ status: dfePortalJobs.status })
      .from(dfePortalJobs)
      .all()
      .map((row) => row.status)
    expect(status).toEqual(['requer-humano', 'requer-humano', 'requer-humano'])
  })

  it('retomada é explícita por empresa, preserva tentativas e audita', async () => {
    const { db, chamar, audit } = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    inserirJobRequerHumano(db, {
      id: 'j1',
      companyId: a.id,
      cnpj: CNPJ_A,
      chave: CHAVE_A,
      motivo: 'captcha no portal',
    })
    inserirJobRequerHumano(db, {
      id: 'j2',
      companyId: a.id,
      cnpj: CNPJ_A,
      chave: CHAVE_B,
      motivo: 'captcha no portal',
    })
    const resultado = await chamar<{ retomados: number; ignorados: number }>(
      IPC.dfe.portal.retomarRequerHumano,
      { companyId: a.id, confirmado: true },
    )
    expect(resultado).toEqual({ retomados: 2, ignorados: 0 })
    const jobs = db.select().from(dfePortalJobs).all()
    expect(jobs.every((job) => job.status === 'pendente')).toBe(true)
    expect(jobs.every((job) => job.attempts === 2)).toBe(true)
    expect(jobs.every((job) => job.nextRetryAt === null)).toBe(true)
    expect(audit).toHaveBeenCalledWith(
      'dfe.portal_retomar_requer_humano',
      'client',
      a.id,
      expect.objectContaining({
        ator: os.userInfo().username,
        empresas: 1,
        retomados: 2,
        ignorados: 0,
      }),
    )
    const depois = await chamar<{ grupos: unknown[] }>(IPC.dfe.portal.requerHumano)
    expect(depois.grupos).toHaveLength(0)
  })

  it('o botão global recoloca na fila todas as empresas paradas', async () => {
    const { db, chamar } = setup()
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const b = createClient(db, { type: 'PJ', name: 'BETA', document: CNPJ_B })
    inserirJobRequerHumano(db, {
      id: 'j1',
      companyId: a.id,
      cnpj: CNPJ_A,
      chave: CHAVE_A,
      motivo: 'captcha no portal',
    })
    inserirJobRequerHumano(db, {
      id: 'j2',
      companyId: b.id,
      cnpj: CNPJ_B,
      chave: CHAVE_B,
      motivo: 'sessão expirada',
    })
    const resultado = await chamar<{ retomados: number; ignorados: number }>(
      IPC.dfe.portal.retomarRequerHumano,
      { confirmado: true },
    )
    expect(resultado).toEqual({ retomados: 2, ignorados: 0 })
    expect(
      db
        .select()
        .from(dfePortalJobs)
        .all()
        .every((job) => job.status === 'pendente'),
    ).toBe(true)
  })
})

describe('handler de retomada de quarentena', () => {
  it('falha real mantém a quarentena aberta, registra tentativa e audita', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-retomar-quarentena-'))
    const { db, chamar, audit } = setup({ filesRootPath: dir })
    const a = createClient(db, { type: 'PJ', name: 'ALFA', document: CNPJ_A })
    const xmlPath = path.join(dir, 'invalido.xml')
    // XML ilegível pelo ponto único: a retomada lê o arquivo, falha na
    // ingestão e registra a tentativa; a quarentena NÃO é resolvida.
    writeFileSync(xmlPath, '<xml/>', 'utf8')
    const item = inboxRepo.stage(db, {
      companyId: a.id,
      cnpjConsulta: CNPJ_A,
      service: 'nfe',
      ambiente: 'producao',
      nsu: '42',
      schemaName: 'procNFe_v4.00.xsd',
      xmlHash: 'hash-quarentena',
      xmlPath,
    })
    inboxRepo.markQuarantined(db, item, {
      reasonCode: 'XML_INVALIDO',
      reasonMessage: 'XML rejeitado na validação',
      chaveAcesso: CHAVE_A,
    })
    const quarentena = inboxRepo.getQuarantineByInboxItemId(db, item.id)!
    const inboxAntes = inboxRepo.getById(db, item.id)!
    const resultado = await chamar<{
      ok: boolean
      motivo: string | null
      quarentenaResolvida: boolean
      status: string | null
    }>(IPC.dfe.quarantine.retomar, {
      id: quarentena.id,
      ator: 'ana',
      motivo: 'revisar XML',
      confirmado: true,
    })
    expect(resultado.ok).toBe(false)
    expect(resultado.quarentenaResolvida).toBe(false)
    expect(resultado.status).toBe('open')
    expect(inboxRepo.getQuarantineById(db, quarentena.id)?.status).toBe('open')
    // A tentativa é registrada no item do inbox; a quarentena segue aberta.
    expect(inboxRepo.getById(db, item.id)?.attemptCount).toBe(inboxAntes.attemptCount + 1)
    expect(inboxRepo.getQuarantineById(db, quarentena.id)?.attemptCount).toBe(
      quarentena.attemptCount,
    )
    expect(audit).toHaveBeenCalledWith(
      'dfe.quarantine_retomada',
      'dfe_quarantine',
      quarentena.id,
      expect.objectContaining({
        ator: 'ana',
        motivo: 'revisar XML',
        ok: false,
        status: 'open',
        companyId: a.id,
      }),
    )
  })
})
