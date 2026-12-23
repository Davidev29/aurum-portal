import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  processarJobPortal,
  portalBackoffMs,
  PORTAL_MAX_ATTEMPTS,
  type DfePortalDownloadDeps,
} from '../../electron/main/dfe/dfe-portal-download'
import { runDfePortalTick } from '../../electron/main/dfe/dfe-portal-worker'
import * as jobRepo from '../../electron/main/dfe/repositories/dfe-portal-jobs'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import type { DfeSaidaIngestResult } from '../../electron/main/dfe/dfe-saida-ingest'

const CNPJ = '11222333000181'
const OUTRO_CNPJ = '99887766000155'

function chave55(emitenteCnpj: string, numero = 1): string {
  const chave =
    '35' +
    '2612' +
    emitenteCnpj +
    '55' +
    '001' +
    String(numero).padStart(9, '0') +
    '1' +
    '00000001' +
    '0'
  expect(chave).toHaveLength(44)
  return chave
}

const CHAVE = chave55(CNPJ)
const root = mkdtempSync(path.join(tmpdir(), 'portal-download-'))
let closeDb: (() => void) | null = null
let db: ReturnType<typeof createDatabase>['db']
let clientId = ''

function setup() {
  const opened = createDatabase(':memory:')
  db = opened.db
  closeDb = opened.close
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA TESTE', document: CNPJ })
  clientId = client.id
  return client
}

afterEach(() => {
  closeDb?.()
  closeDb = null
})

function ingestResult(overrides: Partial<DfeSaidaIngestResult> = {}): DfeSaidaIngestResult {
  return {
    companyId: 'c1',
    arquivos: 1,
    xmls: 1,
    importados: 0,
    atualizados: 0,
    duplicados: 0,
    eventos: 0,
    cancelamentos: 0,
    rejeitados: [],
    ignorados: 0,
    saidas: 0,
    ...overrides,
  }
}

function deps(overrides: Partial<DfePortalDownloadDeps> = {}): DfePortalDownloadDeps {
  return {
    db,
    getSettings: () => ({ dfeModuleEnabled: true, filesRoot: { path: root } }) as never,
    isVaultUnlocked: () => true,
    vault: {},
    resolveTransporte: async () => ({
      fetchImpl: (async () => new Response('')) as typeof fetch,
      cnpj: CNPJ,
    }),
    consultarPorChave: async () => ({ status: 'captcha', detail: 'captcha' }),
    ...overrides,
  }
}

function jobFor(chave: string) {
  const { id } = jobRepo.enqueue(db, {
    companyId: clientId,
    cnpj: CNPJ,
    chaveAcesso: chave,
  })
  return jobRepo.get(db, id)!
}

describe('DF-e portal download — um job', () => {
  it('captcha nunca é resolvido: vira requer-humano com motivo e próxima verificação', async () => {
    setup()
    const job = jobFor(CHAVE)
    const outcome = await processarJobPortal(deps(), job)
    expect(outcome.status).toBe('captcha')
    const saved = jobRepo.get(db, job.id)!
    expect(saved.status).toBe('requer-humano')
    expect(saved.lastError).toContain('captcha')
    expect(saved.nextRetryAt).toBeTruthy()
    expect(saved.lockedUntil).toBeNull()
  })

  it('protocolo cancelado encerra o job e marca o documento como CANCELADO', async () => {
    setup()
    const job = jobFor(CHAVE)
    const consultar = vi.fn()
    const outcome = await processarJobPortal(
      deps({
        consultarPorChave: consultar,
        consultarProtocolo: async () => ({
          cStat: '101',
          xMotivo: 'Cancelamento homologado',
          chNFe: CHAVE,
          nProt: '1',
          dhRecbto: null,
          digVal: null,
          cancelada: true,
          xml: null,
        }),
      }),
      job,
    )
    expect(outcome.status).toBe('ja_arquivado')
    expect(docRepo.getByChave(db, clientId, CHAVE)?.status).toBe('CANCELADO')
    expect(consultar).not.toHaveBeenCalled()
  })

  it('nfeProc do protocolo é ingerido sem consultar o portal', async () => {
    setup()
    const job = jobFor(CHAVE)
    const consultar = vi.fn()
    const ingerir = vi.fn(async () => ingestResult({ importados: 1, saidas: 1 }))
    const outcome = await processarJobPortal(
      deps({
        consultarPorChave: consultar,
        consultarProtocolo: async () => ({
          cStat: '100',
          xMotivo: 'Autorizado',
          chNFe: CHAVE,
          nProt: '1',
          dhRecbto: null,
          digVal: null,
          cancelada: false,
          xml: Buffer.from('<nfeProc/>'),
        }),
        ingerir: ingerir as unknown as DfePortalDownloadDeps['ingerir'],
      }),
      job,
    )
    expect(outcome.status).toBe('importado')
    expect(consultar).not.toHaveBeenCalled()
    expect(ingerir).toHaveBeenCalledOnce()
  })

  it('erro do portal incrementa tentativa e agenda backoff', async () => {
    setup()
    const job = jobFor(CHAVE)
    const outcome = await processarJobPortal(
      deps({ consultarPorChave: async () => ({ status: 'erro', detail: 'timeout' }) }),
      job,
    )
    expect(outcome.status).toBe('erro')
    const saved = jobRepo.get(db, job.id)!
    expect(saved.attempts).toBe(1)
    expect(saved.nextRetryAt).toBeTruthy()
    expect(saved.lastError).toContain('timeout')
  })

  it('XML válido é ingerido e o job vira importado', async () => {
    setup()
    const job = jobFor(CHAVE)
    const ingerir = vi.fn(async () => ingestResult({ importados: 1, saidas: 1 }))
    const outcome = await processarJobPortal(
      deps({
        consultarPorChave: async () => ({
          status: 'xml',
          detail: 'xml-baixado',
          xml: Buffer.from('<nfeProc/>'),
        }),
        ingerir: ingerir as unknown as DfePortalDownloadDeps['ingerir'],
      }),
      job,
    )
    expect(outcome.status).toBe('importado')
    expect(outcome.imported).toBe(1)
    expect(ingerir).toHaveBeenCalledOnce()
    expect(jobRepo.get(db, job.id)!.status).toBe('importado')
  })

  it('XML rejeitado na ingestão não vira importado', async () => {
    setup()
    const job = jobFor(CHAVE)
    const outcome = await processarJobPortal(
      deps({
        consultarPorChave: async () => ({
          status: 'xml',
          detail: 'xml',
          xml: Buffer.from('<nfeProc/>'),
        }),
        ingerir: (async () =>
          ingestResult({
            rejeitados: [{ origem: 'x.xml', reason: 'assinatura_invalida' }],
          })) as unknown as DfePortalDownloadDeps['ingerir'],
      }),
      job,
    )
    expect(outcome.status).toBe('erro')
    expect(jobRepo.get(db, job.id)!.lastError).toContain('assinatura_invalida')
  })

  it('chave cujo emitente não é da empresa nem consulta o portal', async () => {
    setup()
    const job = jobFor(chave55(OUTRO_CNPJ))
    const consultar = vi.fn()
    const outcome = await processarJobPortal(deps({ consultarPorChave: consultar }), job)
    expect(outcome.detail).toBe('chave-de-outra-empresa')
    expect(consultar).not.toHaveBeenCalled()
    expect(jobRepo.get(db, job.id)!.nextRetryAt).toBeNull()
  })

  it('cofre bloqueado devolve o job à fila sem consumir tentativa', async () => {
    setup()
    const job = jobFor(CHAVE)
    const consultar = vi.fn()
    const outcome = await processarJobPortal(
      deps({ isVaultUnlocked: () => false, consultarPorChave: consultar }),
      job,
    )
    expect(outcome.detail).toBe('cofre-bloqueado')
    expect(consultar).not.toHaveBeenCalled()
    expect(jobRepo.get(db, job.id)!.attempts).toBe(0)
  })
})

describe('DF-e portal worker — tick', () => {
  it('processa os jobs devidos e respeita o teto por tick', async () => {
    setup()
    jobFor(CHAVE)
    jobFor(chave55(CNPJ, 2))
    const result = await runDfePortalTick({ ...deps(), maxPerTick: 1 })
    expect(result.processed).toBe(1)
    expect(result.outcomes).toHaveLength(1)
    expect(jobRepo.counts(db)['requer-humano']).toBe(1)
    expect(jobRepo.counts(db).pendente).toBe(1)
  })

  it('módulo desligado ou cofre bloqueado não toca a fila', async () => {
    setup()
    jobFor(CHAVE)
    const off = await runDfePortalTick({
      ...deps(),
      getSettings: () => ({ dfeModuleEnabled: false }) as never,
    })
    expect(off.skipped).toBe('desativado')
    const locked = await runDfePortalTick({ ...deps(), isVaultUnlocked: () => false })
    expect(locked.skipped).toBe('cofre-bloqueado')
    expect(jobRepo.counts(db).pendente).toBe(1)
  })
})

describe('backoff do portal', () => {
  it('cresce até o teto e satura', () => {
    expect(portalBackoffMs(1)).toBe(60 * 60_000)
    expect(portalBackoffMs(5)).toBe(72 * 60 * 60_000)
    expect(portalBackoffMs(99)).toBe(72 * 60 * 60_000)
    expect(PORTAL_MAX_ATTEMPTS).toBe(5)
  })
})
