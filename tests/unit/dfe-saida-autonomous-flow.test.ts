import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificates } from '../../electron/main/db/schema'
import { runDfeSaidaTick } from '../../electron/main/dfe/dfe-saida-worker'
import { currentCompetencia } from '../../electron/main/dfe/dfe-saida-intelligence'
import * as coverageRepo from '../../electron/main/dfe/repositories/dfe-saida-coverage'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as runsRepo from '../../electron/main/dfe/repositories/dfe-saida-runs'
import { clearSaidaPortalCollection } from '../../electron/main/dfe/dfe-saida-portal'

const ALPHA = '11222333000181'

function seedCert(db: any, id: string, clientId: string, document: string) {
  const now = new Date().toISOString()
  db.insert(certificates)
    .values({
      id,
      clientId,
      label: id,
      holderName: id,
      document,
      documentType: 'CNPJ',
      subjectDn: 'CN=x',
      issuerDn: 'CN=ac',
      serialHex: id,
      thumbprintSha1: id.padEnd(40, '0').slice(0, 40).toUpperCase(),
      thumbprintSha256: id.padEnd(64, '0').slice(0, 64).toUpperCase(),
      validFrom: '2026-01-01T00:00:00.000Z',
      validTo: '2027-01-01T00:00:00.000Z',
      source: 'pfx',
      pfxEnc: 'enc:' + id,
      pfxPasswordEnc: 'pwd:' + id,
      installed: true,
      createdAt: now,
      updatedAt: now,
    })
    .run()
}

function fakeSessions(stepResult: string) {
  return {
    open: vi.fn(async () => ({ sessionId: 'sess-1', reused: false })),
    list: () => [{ id: 'sess-1', status: 'authenticated', background: true }],
    executeInSession: vi.fn(async () => stepResult),
    reveal: vi.fn(),
    focus: vi.fn(),
    close: vi.fn(),
  }
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-saida-autonomous-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  return { db, close }
}

describe('fluxo autonomo DF-e saida (sem intervencao humana)', () => {
  it('preflight+execucao+persistencia: solicita em background, sem reveal, com rastreio', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick({
        db,
        getSettings: () => ({ dfeModuleEnabled: true, dfeSaidaAutoEnabled: true }) as any,
        isVaultUnlocked: () => true,
        sessions: sessions as any,
        sleep: async () => {},
        maxPortalPerTick: 1,
      })

      expect(res.executed).toBe(1)
      expect(sessions.open).toHaveBeenCalledWith(expect.objectContaining({ background: true }))
      expect(sessions.reveal).not.toHaveBeenCalled()
      expect(sessions.focus).not.toHaveBeenCalled()
      expect(sessions.close).toHaveBeenCalledWith('sess-1')

      const rows = coverageRepo.listByCompany(db, client.id)
      const solicitado = rows.find((r) => r.status === 'solicitado')
      expect(solicitado).toBeTruthy()
      expect(solicitado?.lastOutcome).toBe('ok')

      const runs = runsRepo.listDfeSaidaRuns(db, { companyId: client.id })
      expect(runs.length).toBeGreaterThan(0)
      expect(runs[0]?.origin).toBe('worker')
      expect(runs[0]?.status).toBe('ok')
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })

  it('idempotente: docs ja armazenados => reconciliado, sem abrir portal', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const competencia = currentCompetencia(Date.now())
      const chave = '35' + '2612' + ALPHA + '55' + '001' + '000000888' + '1' + '00000001' + '0'
      docRepo.upsert(db, {
        companyId: client.id,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        chaveAcesso: chave,
        emitenteCnpj: ALPHA,
        emitenteNome: 'ALPHA LTDA',
        destinatarioCnpj: '12345678000195',
        valorTotal: '10.00',
        dataEmissao: competencia + '-05T10:00:00-03:00',
        consultaCnpj: ALPHA,
      })

      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick({
        db,
        getSettings: () => ({ dfeModuleEnabled: true, dfeSaidaAutoEnabled: true }) as any,
        isVaultUnlocked: () => true,
        sessions: sessions as any,
        sleep: async () => {},
        maxPortalPerTick: 0,
      })

      expect(res.repaired).toBeGreaterThanOrEqual(1)
      expect(sessions.open).not.toHaveBeenCalled()
      const row = coverageRepo.get(db, client.id, ALPHA, competencia)
      expect(row?.status).toBe('baixado')
      expect(row?.docsCount).toBe(1)
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })
})
