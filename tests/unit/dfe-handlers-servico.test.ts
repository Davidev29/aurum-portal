import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { IPC } from '../../shared/contracts'
import { registerDfeHandlers } from '../../electron/main/dfe/dfe-handlers'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as eventRepo from '../../electron/main/dfe/repositories/dfe-events'
import * as coverageRepo from '../../electron/main/dfe/repositories/dfe-saida-coverage'

const CNPJ_A = '11222333000181'
const CNPJ_TRANS = '22334455000166'

function chave(modelo: string, emitenteCnpj: string, numero: number): string {
  const nn = String(numero).padStart(9, '0')
  return `35` + `2601` + emitenteCnpj + modelo + `001` + nn + `1` + `00000001` + `0`
}

function captureHandlers(
  db: ReturnType<typeof createDatabase>['db'],
  settings: Record<string, unknown>,
) {
  const fns = new Map<string, (input: never) => Promise<unknown>>()
  const handle = ((channel: string, _schema: unknown, fn: (input: never) => Promise<unknown>) => {
    fns.set(channel, fn)
  }) as never
  registerDfeHandlers({
    handle,
    db,
    getSettings: () => settings as never,
    isVaultUnlocked: () => true,
    vault: {},
  } as never)
  return fns
}

describe('DF-e handlers — serviço CT-e/MDF-e', () => {
  it('sync servico=cte com flag desligada: UNAVAILABLE antes de qualquer SEFAZ', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-off-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const fns = captureHandlers(db, {
        dfeModuleEnabled: true,
        dfeCteEnabled: false,
        dfeMdfeEnabled: false,
      })
      const syncFn = fns.get(IPC.dfe.sync)!
      await expect(
        syncFn({ companyId: a.id, cnpj: CNPJ_A, servico: 'cte' } as never),
      ).rejects.toThrow(/CT-e desativada/)
      await expect(
        syncFn({ companyId: a.id, cnpj: CNPJ_A, servico: 'mdfe' } as never),
      ).rejects.toThrow(/MDF-e desativada/)
    } finally {
      close()
    }
  })

  it('cobertura de saídas: filtra por empresa e lista todas quando ausente', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-cov-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const b = createClient(db, { name: 'BETA LTDA', document: '12345678000195', type: 'PJ' })
      coverageRepo.upsert(db, a.id, CNPJ_A, '2026-11', { status: 'solicitado' })
      coverageRepo.upsert(db, b.id, '12345678000195', '2026-11', { status: 'erro', attempts: 5 })

      const fns = captureHandlers(db, { dfeModuleEnabled: true })
      const coverageFn = fns.get(IPC.dfe.saidas.coverage)!
      const deA = (await coverageFn({ companyId: a.id } as never)) as Array<{ companyId: string }>
      expect(deA).toHaveLength(1)
      expect(deA[0]?.companyId).toBe(a.id)
      const todas = (await coverageFn(null as never)) as Array<{ companyId: string }>
      expect(todas).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('retry da cobertura reabre erro/intervenção e preserva baixado e pendente', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-retry-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      coverageRepo.upsert(db, a.id, CNPJ_A, '2026-09', {
        status: 'erro',
        attempts: 5,
        lastError: 'portal indisponível',
      })
      coverageRepo.upsert(db, a.id, CNPJ_A, '2026-10', { status: 'baixado', docsCount: 3 })
      coverageRepo.upsert(db, a.id, CNPJ_A, '2026-11', { status: 'pendente' })

      const fns = captureHandlers(db, { dfeModuleEnabled: true })
      const retryFn = fns.get(IPC.dfe.saidas.retry)!
      const res = (await retryFn({ companyId: a.id } as never)) as { reabertas: number }
      expect(res.reabertas).toBe(1)

      expect(coverageRepo.get(db, a.id, CNPJ_A, '2026-09')?.status).toBe('pendente')
      expect(coverageRepo.get(db, a.id, CNPJ_A, '2026-09')?.attempts).toBe(0)
      expect(coverageRepo.get(db, a.id, CNPJ_A, '2026-10')?.status).toBe('baixado')
      expect(coverageRepo.get(db, a.id, CNPJ_A, '2026-11')?.status).toBe('pendente')

      // Segundo clique não reabre o que já está na fila.
      const res2 = (await retryFn({ companyId: a.id } as never)) as { reabertas: number }
      expect(res2.reabertas).toBe(0)
    } finally {
      close()
    }
  })

  it('events: devolve a linha do tempo sanitizada (sem XML/caminho) e ordenada', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-events-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const doc = docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: chave('55', CNPJ_TRANS, 401),
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_TRANS,
        destinatarioCnpj: CNPJ_A,
      })
      eventRepo.create(db, {
        dfeDocumentId: doc.id,
        chaveAcesso: doc.chaveAcesso,
        tpEvento: '110111',
        descricaoEvento: 'Cancelamento',
        nSeqEvento: '1',
        dataEvento: '2026-11-20T10:00:00-03:00',
        nsu: '10',
        xmlPath: 'Cliente/EVENTOS/segredo.xml',
      })
      eventRepo.create(db, {
        dfeDocumentId: null,
        chaveAcesso: doc.chaveAcesso,
        tpEvento: '210210',
        descricaoEvento: 'Ciência da Operação',
        nSeqEvento: '1',
        dataEvento: '2026-11-19T10:00:00-03:00',
      })
      const fns = captureHandlers(db, { dfeModuleEnabled: true })
      const eventsFn = fns.get(IPC.dfe.documents.events)!
      const eventos = (await eventsFn({ id: doc.id } as never)) as Array<Record<string, unknown>>
      // Ordem cronológica pelo evento (o mais antigo primeiro).
      expect(eventos.map((e) => e.tpEvento)).toEqual(['210210', '110111'])
      expect(eventos[1]).toMatchObject({ status: 'pendente', nsu: '10', temXml: true })
      // Nem XML cru nem caminho de disco cruzam o IPC.
      expect(JSON.stringify(eventos)).not.toContain('segredo')
      expect(eventos[0]).not.toHaveProperty('xmlPath')
    } finally {
      close()
    }
  })

  it('manifestar em documento 57: FORBIDDEN (manifestação só NF-e 55), status intacto', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-hnd-manif-'))
    const { db, close } = createDatabase(path.join(dir, 'test.db'))
    try {
      const a = createClient(db, { name: 'ALPHA LTDA', document: CNPJ_A, type: 'PJ' })
      const doc = docRepo.upsert(db, {
        companyId: a.id,
        chaveAcesso: chave('57', CNPJ_TRANS, 301),
        modelo: '57',
        tipo: 'CT-e',
        status: 'COMPLETO',
        emitenteCnpj: CNPJ_TRANS,
        tomadorCnpj: CNPJ_A,
      })
      const fns = captureHandlers(db, { dfeModuleEnabled: true })
      const manifestarFn = fns.get(IPC.dfe.manifestar)!
      await expect(manifestarFn({ documentId: doc.id, tipo: 'CIENCIA' } as never)).rejects.toThrow(
        /somente para NF-e/,
      )
      expect(docRepo.getById(db, doc.id)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })
})
