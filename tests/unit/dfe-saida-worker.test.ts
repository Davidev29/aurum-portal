import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificates } from '../../electron/main/db/schema'
import { runDfeSaidaTick, type DfeSaidaWorkerDeps } from '../../electron/main/dfe/dfe-saida-worker'
import { currentCompetencia } from '../../electron/main/dfe/dfe-saida-intelligence'
import * as coverageRepo from '../../electron/main/dfe/repositories/dfe-saida-coverage'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import { clearSaidaPortalCollection } from '../../electron/main/dfe/dfe-saida-portal'

const ALPHA = '11222333000181'
const OUTRA = '12345678000195'

function seedCert(
  db: ReturnType<typeof createDatabase>['db'],
  id: string,
  clientId: string,
  document: string,
) {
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
      pfxEnc: `enc:${id}`,
      pfxPasswordEnc: `pwd:${id}`,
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
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-saida-worker-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  return { db, close }
}

function deps(
  db: ReturnType<typeof setup>['db'],
  patch: Partial<DfeSaidaWorkerDeps> = {},
): DfeSaidaWorkerDeps {
  return {
    db,
    getSettings: () => ({ dfeModuleEnabled: true, dfeSaidaAutoEnabled: true }) as never,
    isVaultUnlocked: () => true,
    sleep: async () => {},
    ...patch,
  }
}

describe('worker autônomo de emitidas — tick', () => {
  it('kill-switch: não cria cobertura nem abre portal', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick(
        deps(db, {
          sessions,
          getSettings: () => ({ dfeModuleEnabled: true, dfeSaidaAutoEnabled: false }) as never,
        }),
      )
      expect(res.skipped).toBe('desativado')
      expect(sessions.open).not.toHaveBeenCalled()
      expect(coverageRepo.listAll(db)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('solicita no portal e marca o mês mais antigo solicitado (teto por tick)', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick(deps(db, { sessions, maxPortalPerTick: 1 }))
      expect(res.executed).toBe(1)
      expect(sessions.open).toHaveBeenCalledTimes(1)

      const rows = coverageRepo.listByCompany(db, client.id)
      expect(rows).toHaveLength(3)
      const solicitados = rows.filter((r) => r.status === 'solicitado')
      expect(solicitados).toHaveLength(1)
      expect(solicitados[0]?.attempts).toBe(1)
      expect(solicitados[0]?.requestedAt).toBeTruthy()
      expect(solicitados[0]?.lastStep).toBe('solicitar')
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })

  it('falha de seletor no modo autonomo vira erro transiente com backoff (sem intervencao humana)', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const sessions = fakeSessions('manual:campo-de-periodo-nao-encontrado')
      const res = await runDfeSaidaTick(deps(db, { sessions, maxPortalPerTick: 1 }))
      expect(res.executed).toBe(1)
      expect(res.errors.length).toBeGreaterThan(0)

      // Autonomo: nao abre janela nem pede humano; classifica e agenda retry.
      const row = coverageRepo.listByCompany(db, client.id).find((r) => r.lastError)
      expect(row).toBeTruthy()
      expect(row?.status).toBe('erro')
      expect(row?.attempts).toBe(1)
      expect(row?.nextRetryAt).toBeTruthy()
      expect(Date.parse(row!.nextRetryAt!)).toBeGreaterThan(Date.now())
      expect(row?.lastError).toContain('campo-de-periodo')
      expect(sessions.reveal).not.toHaveBeenCalled()
      expect(sessions.focus).not.toHaveBeenCalled()
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })

  it('worker abre sessão headless: sem revelar/focar e fecha ao terminar', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick(deps(db, { sessions, maxPortalPerTick: 1 }))
      expect(res.executed).toBe(1)
      expect(sessions.open).toHaveBeenCalledWith(expect.objectContaining({ background: true }))
      expect(sessions.reveal).not.toHaveBeenCalled()
      expect(sessions.focus).not.toHaveBeenCalled()
      expect(sessions.close).toHaveBeenCalledWith('sess-1')
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })

  it('autocorreção: mês com SAÍDA arquivada é reconciliado para baixado', async () => {
    const { db, close } = setup()
    try {
      const client = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', client.id, ALPHA)
      const competencia = currentCompetencia(Date.now())
      const chave = `35` + `2612` + ALPHA + `55` + `001` + `000000777` + `1` + `00000001` + `0`
      docRepo.upsert(db, {
        companyId: client.id,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        chaveAcesso: chave,
        emitenteCnpj: ALPHA,
        emitenteNome: 'ALPHA LTDA',
        destinatarioCnpj: OUTRA,
        valorTotal: '10.00',
        dataEmissao: `${competencia}-05T10:00:00-03:00`,
        consultaCnpj: ALPHA,
      })

      const sessions = fakeSessions('ok:solicitacao-enviada')
      const res = await runDfeSaidaTick(deps(db, { sessions, maxPortalPerTick: 0 }))
      expect(res.repaired).toBeGreaterThanOrEqual(1)

      const row = coverageRepo.get(db, client.id, ALPHA, competencia)
      expect(row?.status).toBe('baixado')
      expect(row?.docsCount).toBe(1)
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })

  it('empresa sem certificado não ganha cobertura nem chamada de portal', async () => {
    const { db, close } = setup()
    try {
      const comCert = createClient(db, { name: 'ALPHA LTDA', document: ALPHA, type: 'PJ' })
      seedCert(db, 'cert-a', comCert.id, ALPHA)
      const semCert = createClient(db, { name: 'BETA LTDA', document: OUTRA, type: 'PJ' })
      const sessions = fakeSessions('ok:solicitacao-enviada')
      await runDfeSaidaTick(deps(db, { sessions, maxPortalPerTick: 0 }))
      expect(coverageRepo.listByCompany(db, semCert.id)).toHaveLength(0)
      expect(sessions.open).not.toHaveBeenCalled()
      clearSaidaPortalCollection()
    } finally {
      close()
    }
  })
})
