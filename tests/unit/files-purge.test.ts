import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  getDocumentFile,
} from '../../electron/main/db/repositories/document-files'
import { createDepartment, createObligation } from '../../electron/main/db/repositories/obligations'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import {
  buildPurgePlan,
  executePurgePlan,
  startPurgeScheduler,
  type PurgeDeps,
} from '../../electron/main/files/purge'
import type { AppSettings } from '../../shared/types'

const NOW = new Date('2026-11-28T12:00:00.000Z')
const DAY_MS = 86_400_000
const agedIso = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString()

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup() {
  const context = createDatabase(':memory:')
  const department = createDepartment(context.db, { name: 'Fiscal' })
  const obligation = createObligation(context.db, {
    name: 'PGDAS DEC',
    sigla: 'PGDAS',
    departmentId: department.id,
    recurrence: 'mensal',
    dueRule: 'dia_fixo',
    diaFixo: 15,
    diaUtil: null,
    mesReferencia: null,
    antecedenciaNotificacaoDias: 7,
  })
  const client = createClient(context.db, {
    type: 'PF',
    name: 'Cliente A',
    document: '52998224725',
  })
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-purge-'))
  await fs.mkdir(path.join(root, 'staging'), { recursive: true })
  const names = ['old.pdf', 'keep.pdf', 'quarantine.pdf', 'registered.pdf', 'ancient.pdf']
  for (const name of names) await fs.writeFile(path.join(root, 'staging', name), '%PDF-1.4 teste')

  const settings = {
    filesModuleEnabled: true,
    filesRoot: {
      path: root,
      canonicalPath: root,
      rootId: 'root-1',
      validatedAt: '2026-11-01T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
    autoProtocolEnabledDefault: true,
    filesRetentionDays: 90,
    filesMetadataRetentionDays: 1825,
  } as AppSettings
  const audits: FileAuditEventInput[] = []
  const broadcasts: string[] = []
  const deps: PurgeDeps = {
    db: context.db,
    getSettings: () => settings,
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event),
    broadcast: (channel) => broadcasts.push(channel),
    now: () => NOW.toISOString(),
  }
  const make = (name: string, options: Partial<Parameters<typeof createDocumentFile>[1]>) =>
    createDocumentFile(context.db, {
      clientId: client.id,
      obligationId: obligation.id,
      relativePath: `staging\\${name}`,
      storedName: name,
      status: 'archived',
      ...options,
    })

  const old = make('old.pdf', { archivedAt: agedIso(100) })
  const keep = make('keep.pdf', { archivedAt: agedIso(10) })
  const quarantined = make('quarantine.pdf', { archivedAt: agedIso(100), status: 'quarantined' })
  const registered = make('registered.pdf', {
    archivedAt: agedIso(100),
    protocolStatus: 'registered',
  })
  const ancient = make('ancient.pdf', { archivedAt: agedIso(2000) })

  cleanups.push(async () => {
    context.close()
    await fs.rm(root, { recursive: true, force: true })
  })
  return {
    context,
    settings,
    deps,
    audits,
    broadcasts,
    root,
    old,
    keep,
    quarantined,
    registered,
    ancient,
  }
}

describe('purga por retenção no Main', () => {
  it('prévia separa documentos, metadados e keep sem apagar nada', async () => {
    const s = await setup()
    const plan = buildPurgePlan(s.deps)
    expect(plan.documents.map((entry) => entry.fileId)).toContain(s.old.id)
    expect(plan.metadata.map((entry) => entry.fileId)).toContain(s.ancient.id)
    expect(plan.keep.map((entry) => entry.fileId)).toEqual(
      expect.arrayContaining([s.keep.id, s.quarantined.id, s.registered.id]),
    )
    expect(await fs.stat(path.join(s.root, 'staging', 'old.pdf'))).toBeTruthy()
    expect(plan.retentionDays).toBe(90)
    expect(plan.metadataRetentionDays).toBe(1825)
  })

  it('execução apaga só documents, remove metadados, audita por HMAC e é idempotente', async () => {
    const s = await setup()
    const result = await executePurgePlan(s.deps, buildPurgePlan(s.deps))
    expect(result.documentsPurged).toBe(1)
    expect(result.metadataPurged).toBe(1)
    expect(result.skipped).toBe(0)

    await expect(fs.stat(path.join(s.root, 'staging', 'old.pdf'))).rejects.toThrow()
    for (const name of ['keep.pdf', 'quarantine.pdf', 'registered.pdf', 'ancient.pdf']) {
      expect(await fs.stat(path.join(s.root, 'staging', name))).toBeTruthy()
    }
    expect(getDocumentFile(s.context.db, s.old.id)?.status).toBe('deleted')
    expect(getDocumentFile(s.context.db, s.ancient.id)).toBeNull()
    expect(getDocumentFile(s.context.db, s.keep.id)?.status).toBe('archived')
    expect(getDocumentFile(s.context.db, s.quarantined.id)?.status).toBe('quarantined')
    expect(s.broadcasts).toContain('files:changed')

    const auditJson = JSON.stringify(s.audits)
    expect(auditJson).toContain('file.purged')
    expect(auditJson).not.toContain('old.pdf')
    expect(auditJson).not.toContain(s.root)
    expect(s.audits.every((event) => event.resource === 'files:root-1:abcdef0123456789')).toBe(true)

    const again = await executePurgePlan(s.deps, buildPurgePlan(s.deps))
    expect(again.documentsPurged).toBe(0)
    expect(again.metadataPurged).toBe(0)
    expect(again.skipped).toBe(0)
  })

  it('agendamento roda uma vez por tick, respeita a flag e é start/stop idempotente', async () => {
    const s = await setup()
    const first: Array<() => void> = []
    const daily: Array<() => void> = []
    const cancellations = { first: 0, daily: 0 }
    const stop = startPurgeScheduler(
      {
        ...s.deps,
        onError: (error) => {
          throw error
        },
      },
      {
        firstDelayMs: 60_000,
        intervalMs: 86_400_000,
        schedule: (fn, ms) => {
          expect(ms).toBe(60_000)
          first.push(fn)
          return () => {
            cancellations.first += 1
          }
        },
        scheduleRecurring: (fn, ms) => {
          expect(ms).toBe(86_400_000)
          daily.push(fn)
          return () => {
            cancellations.daily += 1
          }
        },
      },
    )
    expect(first).toHaveLength(1)
    expect(daily).toHaveLength(1)
    first[0]!()
    await new Promise<void>((resolve) => setTimeout(resolve, 200))
    expect(getDocumentFile(s.context.db, s.old.id)?.status).toBe('deleted')

    stop()
    stop()
    expect(cancellations).toEqual({ first: 1, daily: 1 })
    s.settings.filesModuleEnabled = false
    daily[0]!()
    await new Promise<void>((resolve) => setTimeout(resolve, 200))
    expect(s.audits.filter((event) => event.type === 'file.purged')).toHaveLength(2)
  })
})
