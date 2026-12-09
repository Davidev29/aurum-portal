import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase, type AppDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { listAuditEvents } from '../../electron/main/db/repositories/audit'
import { dfeInboxItems, dfeQuarantine } from '../../electron/main/db/schema'
import { reconciliarColetaDfe } from '../../electron/main/dfe/dfe-reconciliation'
import { runDfeIntegritySweep } from '../../electron/main/dfe/dfe-integrity-worker'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import * as serviceNsuRepo from '../../electron/main/dfe/repositories/dfe-service-nsu-control'

const CNPJ = '11222333000181'
const NOW = Date.parse('2026-12-08T12:00:00.000Z')
const RECENT_SYNC = new Date(NOW - 60 * 60_000).toISOString()
const DAY_MS = 24 * 60 * 60 * 1000

const pad = (n: number) => String(n).padStart(15, '0')

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-reconciliation-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, { name: 'RECONCILIACAO LTDA', document: CNPJ, type: 'PJ' })
  return { dir, db, close, clientId: client.id }
}

function seedCursorNfe(
  db: AppDatabase,
  companyId: string,
  input: {
    ult: number
    max: number
    lastSyncAt?: string | null
    ambiente?: 'producao' | 'homologacao'
  },
): void {
  nsuRepo.upsert(
    db,
    companyId,
    CNPJ,
    {
      ultNsu: pad(input.ult),
      maxNsu: pad(input.max),
      lastSyncAt: input.lastSyncAt === undefined ? RECENT_SYNC : input.lastSyncAt,
      status: 'idle',
    },
    input.ambiente ?? 'producao',
  )
}

function seedCursorService(
  db: AppDatabase,
  companyId: string,
  input: {
    service: 'cte' | 'mdfe'
    ult: number
    max: number
    lastSyncAt?: string | null
    ambiente?: 'producao' | 'homologacao'
  },
): void {
  serviceNsuRepo.upsert(db, companyId, CNPJ, input.service, input.ambiente ?? 'producao', {
    ultNsu: pad(input.ult),
    maxNsu: pad(input.max),
    lastSyncAt: input.lastSyncAt === undefined ? RECENT_SYNC : input.lastSyncAt,
    status: 'idle',
  })
}

let inboxSeq = 0
function seedInboxItem(
  db: AppDatabase,
  companyId: string,
  input: {
    nsu: number
    status?: 'applied' | 'quarantined' | 'duplicate' | 'received'
    service?: string
    ambiente?: string
  },
): string {
  inboxSeq += 1
  const id = `inbox-recon-${inboxSeq}-${input.nsu}`
  const service = input.service ?? 'nfe'
  const ambiente = input.ambiente ?? 'producao'
  db.insert(dfeInboxItems)
    .values({
      id,
      companyId,
      cnpjConsulta: CNPJ,
      service,
      ambiente,
      nsu: pad(input.nsu),
      schemaName: 'resNFe_v1.01.xsd',
      xmlHash: `hash-recon-${inboxSeq}`,
      xmlPath: `inbox/${service}/${ambiente}/${input.nsu}.xml`,
      status: input.status ?? 'applied',
      parserVersion: '2',
      attemptCount: 0,
      createdAt: RECENT_SYNC,
      updatedAt: RECENT_SYNC,
    })
    .run()
  return id
}

function seedQuarantine(
  db: AppDatabase,
  input: {
    inboxItemId: string
    companyId: string
    nsu: number
    reasonCode: string
    status?: 'open' | 'resolved'
    service?: string
    ambiente?: string
  },
): void {
  const nowIso = new Date(NOW).toISOString()
  db.insert(dfeQuarantine)
    .values({
      id: `quar-recon-${input.inboxItemId}-${input.reasonCode}`,
      inboxItemId: input.inboxItemId,
      companyId: input.companyId,
      cnpjConsulta: CNPJ,
      service: input.service ?? 'nfe',
      ambiente: input.ambiente ?? 'producao',
      nsu: pad(input.nsu),
      chaveAcesso: null,
      reasonCode: input.reasonCode,
      reasonMessage: 'motivo de teste',
      schemaName: 'resNFe_v1.01.xsd',
      xmlHash: `hash-recon-${input.inboxItemId}`,
      xmlPath: `inbox/quarentena/${input.nsu}.xml`,
      parserVersion: '2',
      status: input.status ?? 'open',
      attemptCount: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      resolvedAt: input.status === 'resolved' ? nowIso : null,
    })
    .run()
}

const kindsOf = (report: ReturnType<typeof reconciliarColetaDfe>) =>
  report.findings.map((f) => f.kind)

describe('DF-e reconciliação NSU×persistidos (Frente C2)', () => {
  it('(a) íntegro: ult=max=3, inbox 1..3 applied ⇒ zero findings', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 3, max: 3 })
      for (const nsu of [1, 2, 3]) seedInboxItem(db, clientId, { nsu })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      expect(report.checked).toBe(1)
      expect(report.generatedAtISO).toBe(new Date(NOW).toISOString())
      expect(report.findings).toEqual([])
    } finally {
      close()
    }
  })

  it('(b) lacuna: ult=5 com itens 1,2,4 ⇒ totalLacunas=2, lista [3,5]', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 5, max: 5 })
      for (const nsu of [1, 2, 4]) seedInboxItem(db, clientId, { nsu })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })
      const lacuna = report.findings.find((f) => f.kind === 'lacuna')

      expect(lacuna).toMatchObject({
        companyId: clientId,
        cnpjConsulta: CNPJ,
        ambiente: 'producao',
        service: 'nfe',
      })
      expect(lacuna?.contagens.totalLacunas).toBe(2)
      expect(lacuna?.contagens.lacunas).toEqual([3, 5])
      expect(lacuna?.contagens.maiorNsuInbox).toBe(4)
      expect(lacuna?.contagens.qtdNsusDistintos).toBe(3)
      expect(lacuna?.contagens.ultNsu).toBe(5)
      expect(lacuna?.contagens.maxNsu).toBe(5)
      // maior persistido (4) < ult (5): cursor-ahead informativo acompanha.
      expect(kindsOf(report)).toContain('cursor-ahead')
    } finally {
      close()
    }
  })

  it('lacuna-total: ult>0 sem nenhum item ⇒ lacuna-total (sem lacuna/cursor-ahead), lista capada em 20', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 25, max: 25 })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      expect(kindsOf(report)).toEqual(['lacuna-total'])
      const finding = report.findings[0]!
      expect(finding.contagens.totalLacunas).toBe(25)
      expect(finding.contagens.lacunas).toHaveLength(20)
      expect(finding.contagens.lacunas[0]).toBe(1)
      expect(finding.contagens.lacunas[19]).toBe(20)
      expect(finding.contagens.qtdNsusDistintos).toBe(0)
      expect(finding.contagens.maiorNsuInbox).toBe(0)
    } finally {
      close()
    }
  })

  it('(c) cursor-ahead: ult=9, maior item=4 ⇒ cursor-ahead informativo + lacunas até ultNsu', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 9, max: 9 })
      for (const nsu of [1, 2, 3, 4]) seedInboxItem(db, clientId, { nsu })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })
      const ahead = report.findings.find((f) => f.kind === 'cursor-ahead')
      const lacuna = report.findings.find((f) => f.kind === 'lacuna')

      expect(ahead).toBeTruthy()
      expect(ahead?.detalhe).toContain('informativo')
      expect(ahead?.contagens.ultNsu).toBe(9)
      expect(ahead?.contagens.maiorNsuInbox).toBe(4)
      // Precedência: lacunas até ultNsu já cobrem 5..9; sem lacuna-total.
      expect(lacuna?.contagens.totalLacunas).toBe(5)
      expect(lacuna?.contagens.lacunas).toEqual([5, 6, 7, 8, 9])
      expect(kindsOf(report)).not.toContain('lacuna-total')
    } finally {
      close()
    }
  })

  it('(d) pendente: ult<max ⇒ kind pendente com a diferença em contagens', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 2, max: 7 })
      for (const nsu of [1, 2]) seedInboxItem(db, clientId, { nsu })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      expect(kindsOf(report)).toEqual(['pendente'])
      expect(report.findings[0]?.contagens.pendente).toBe(5)
      expect(report.findings[0]?.contagens.ultNsu).toBe(2)
      expect(report.findings[0]?.contagens.maxNsu).toBe(7)
    } finally {
      close()
    }
  })

  it('(e) stale: lastSyncAt há 10 dias (limiar default 72h) ⇒ kind stale', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      const staleSync = new Date(NOW - 10 * DAY_MS).toISOString()
      seedCursorNfe(db, clientId, { ult: 1, max: 1, lastSyncAt: staleSync })
      seedInboxItem(db, clientId, { nsu: 1 })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      expect(kindsOf(report)).toEqual(['stale'])
      expect(report.findings[0]?.contagens.idadeSyncDias).toBe(10)
      expect(report.findings[0]?.contagens.lastSyncAt).toBe(staleSync)
    } finally {
      close()
    }
  })

  it('(f) quarentena aberta: contagem por reasonCode (resolvida não conta)', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 4, max: 4 })
      const item1 = seedInboxItem(db, clientId, { nsu: 1 })
      const item2 = seedInboxItem(db, clientId, { nsu: 2, status: 'quarantined' })
      const item3 = seedInboxItem(db, clientId, { nsu: 3, status: 'quarantined' })
      const item4 = seedInboxItem(db, clientId, { nsu: 4, status: 'quarantined' })
      seedQuarantine(db, {
        inboxItemId: item2,
        companyId: clientId,
        nsu: 2,
        reasonCode: 'unclassified_document',
      })
      seedQuarantine(db, {
        inboxItemId: item3,
        companyId: clientId,
        nsu: 3,
        reasonCode: 'unclassified_document',
      })
      seedQuarantine(db, {
        inboxItemId: item4,
        companyId: clientId,
        nsu: 4,
        reasonCode: 'parse_error',
      })
      seedQuarantine(db, {
        inboxItemId: item1,
        companyId: clientId,
        nsu: 1,
        reasonCode: 'unclassified_document',
        status: 'resolved',
      })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      // Quarentenados contam como persistidos (trio): sem lacuna, só quarantine.
      expect(kindsOf(report)).toEqual(['quarantine'])
      const finding = report.findings[0]!
      expect(finding.contagens.quarentenaAberta).toBe(3)
      expect(finding.contagens.quarentenaPorReasonCode).toEqual({
        parse_error: 1,
        unclassified_document: 2,
      })
    } finally {
      close()
    }
  })

  it('(g) homologação independente: gap só em produção não aparece em homologação', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 5, max: 5, ambiente: 'producao' })
      seedCursorNfe(db, clientId, { ult: 2, max: 2, ambiente: 'homologacao' })
      for (const nsu of [1, 2, 4]) seedInboxItem(db, clientId, { nsu, ambiente: 'producao' })
      for (const nsu of [1, 2]) seedInboxItem(db, clientId, { nsu, ambiente: 'homologacao' })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })

      expect(report.checked).toBe(2)
      expect(report.findings.length).toBeGreaterThan(0)
      expect(report.findings.every((f) => f.ambiente === 'producao')).toBe(true)
      expect(report.findings.some((f) => f.ambiente === 'homologacao')).toBe(false)
    } finally {
      close()
    }
  })

  it('(h) serviço CT-e: cursor de dfe_service_nsu_control reconcilia no seu service', () => {
    const { db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorService(db, clientId, { service: 'cte', ult: 3, max: 3 })
      seedInboxItem(db, clientId, { nsu: 1, service: 'cte' })
      seedInboxItem(db, clientId, { nsu: 3, service: 'cte' })

      const report = reconciliarColetaDfe(db, { nowMs: NOW })
      const lacuna = report.findings.find((f) => f.kind === 'lacuna')

      expect(report.checked).toBe(1)
      expect(lacuna?.service).toBe('cte')
      expect(lacuna?.contagens.totalLacunas).toBe(1)
      expect(lacuna?.contagens.lacunas).toEqual([2])
      expect(report.findings.every((f) => f.service === 'cte')).toBe(true)
    } finally {
      close()
    }
  })

  it('(i) hook do worker: sweep expõe reconciliation e grava UM evento de auditoria agregado', async () => {
    const { dir, db, close, clientId } = setup()
    try {
      inboxSeq = 0
      seedCursorNfe(db, clientId, { ult: 5, max: 5 })
      for (const nsu of [1, 2, 4]) seedInboxItem(db, clientId, { nsu })

      const res = await runDfeIntegritySweep({
        db,
        getSettings: () => ({ dfeModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        rootPath: dir,
        now: () => NOW,
        enableAutoSync: false,
        enableAutoCiencia: false,
      })

      // Retorno aditivo: resumo agregado, sem quebrar o contrato atual.
      expect(res.ok).toBe(true)
      expect(res.reconciliation?.checked).toBe(1)
      expect(res.reconciliation?.findings).toBe(2) // lacuna + cursor-ahead
      expect(res.reconciliation?.porKind).toEqual({ lacuna: 1, 'cursor-ahead': 1 })
      expect(res.reconciliation?.porEmpresa).toEqual({ [clientId]: 2 })
      expect(res.reconciliation?.generatedAtISO).toBe(new Date(NOW).toISOString())

      const events = listAuditEvents(db, { types: ['dfe.reconciliation.findings'] })
      expect(events.total).toBe(1)
      const event = events.events[0]!
      expect(event.type).toBe('dfe.reconciliation.findings')
      expect(event.entity).toBe('dfe_reconciliation')
      expect(event.metadata).toMatchObject({
        checked: 1,
        findings: 2,
        porKind: { lacuna: 1, 'cursor-ahead': 1 },
      })
    } finally {
      close()
    }
  })
})
