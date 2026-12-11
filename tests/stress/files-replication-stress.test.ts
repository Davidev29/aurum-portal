/**
 * Suíte de STRESS do módulo de arquivos (plano §10.3, F-04/F-09/F-10).
 * Roda com `maxWorkers:1` (vitest.stress.config.ts) — mede tempo, não
 * concorrência real de processo. Nenhum dado real é usado.
 */
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  acquireJob,
  completeJob,
  createJob,
  listJobs,
  releaseStaleLeases,
} from '../../electron/main/db/repositories/document-jobs'
import {
  createTemplate,
  listTemplateClientIds,
  replicateTemplate,
} from '../../electron/main/db/repositories/document-templates'
import {
  startDocumentWatcher,
  type ChokidarOptionsLike,
  type DocumentWatchFactory,
  type DocumentWatcherLike,
  type WatchStatsLike,
} from '../../electron/main/documents/watcher'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import { sha256Hex } from '../../electron/main/files/storage'
import type { AppSettings } from '../../shared/types'
import { ANCHOR_BASIC_ANCHORS, verifyFilesFixture } from '../helpers/files-fixtures'
import { logMetric, makeValidCpf } from './helpers'

function settings(enabled: boolean, rootPath: string): AppSettings {
  return {
    filesModuleEnabled: enabled,
    filesMaxBytes: 52_428_800,
    filesRoot: {
      path: path.win32.resolve(rootPath),
      canonicalPath: path.win32.resolve(rootPath),
      rootId: 'stress-root-id',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
  } as AppSettings
}

describe('stress: replicação e volume do módulo de arquivos', () => {
  it('F-04 — 20 réplicas, falha no 7º cliente e rerun idempotente', async () => {
    expect(await verifyFilesFixture('anchor-basic.pdf')).toBe(true)
    const context = createDatabase(':memory:')
    try {
      const template = createTemplate(context.db, {
        name: 'Modelo replicacao stress',
        anchors: ANCHOR_BASIC_ANCHORS,
        sourceHash: 'a'.repeat(64),
        regime: 'generic',
      })
      const ids = Array.from(
        { length: 20 },
        (_, index) =>
          createClient(context.db, {
            type: 'PF',
            name: `Cliente Stress ${index + 1}`,
            document: makeValidCpf(index + 1),
            consent: true,
          }).id,
      )
      const missingSeventh = 'cliente-inexistente-7'
      ids[6] = missingSeventh

      const started = performance.now()
      const first = replicateTemplate(context.db, template.id, ids)
      const elapsed = performance.now() - started
      expect(first).toEqual({ created: 19, skipped: 1 })
      expect(listTemplateClientIds(context.db, template.id)).toHaveLength(19)

      const second = replicateTemplate(context.db, template.id, ids)
      expect(second).toEqual({ created: 0, skipped: 20 })
      expect(listTemplateClientIds(context.db, template.id)).toHaveLength(19)

      const repaired = replicateTemplate(
        context.db,
        template.id,
        ids.filter((id) => id !== missingSeventh),
      )
      expect(repaired).toEqual({ created: 0, skipped: 19 })
      logMetric('files.replication', {
        clients: 20,
        created: first.created,
        skipped: first.skipped,
        rerunCreated: second.created,
        stableLinks: 19,
        elapsedMs: Math.round(elapsed),
      })
    } finally {
      context.close()
    }
  })

  it('volume e p95 serial de submissão idempotente de jobs', () => {
    const context = createDatabase(':memory:')
    try {
      const count = 300
      const durations: number[] = []
      for (let index = 0; index < count; index += 1) {
        const started = performance.now()
        createJob(context.db, {
          idempotencyKey: `stress|archive|${index}`,
          kind: 'extract',
          sourcePath: `staging\\doc-${index}.pdf`,
          sha256: sha256Hex(`doc-${index}`),
        })
        durations.push(performance.now() - started)
      }
      expect(listJobs(context.db, { limit: 500 })).toHaveLength(count)
      durations.sort((a, b) => a - b)
      const p95 = durations[Math.floor(durations.length * 0.95)] ?? 0
      expect(p95).toBeLessThan(5_000)
      logMetric('files.jobs.p95', {
        jobs: count,
        p95Ms: Math.round(p95 * 100) / 100,
        maxMs: Math.round((durations.at(-1) ?? 0) * 100) / 100,
      })
    } finally {
      context.close()
    }
  })

  it('F-09 — 200 eventos do watcher convergem em 1 job e 1 auditoria', async () => {
    const context = createDatabase(':memory:')
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-files-stress-'))
    const handlers = new Map<string, (...args: unknown[]) => void>()
    const fake: DocumentWatcherLike = {
      on(event, listener) {
        handlers.set(event, listener)
        return this
      },
      async close() {
        // Nada a fechar no adaptador falso.
      },
    }
    const factory: DocumentWatchFactory = (_root, _options: ChokidarOptionsLike) => fake
    const audits: FileAuditEventInput[] = []
    const events: string[] = []
    const stop = startDocumentWatcher({
      db: context.db,
      getSettings: () => settings(true, root),
      resource: () => 'files:stress-root-id:abcdef0123456789',
      audit: (event) => audits.push(event),
      broadcast: (channel) => events.push(channel),
      watch: factory,
      hash: async () => 'c'.repeat(64),
      now: () => '2026-11-28T00:00:00.000Z',
    })
    try {
      // Caminho de documento comum: desde bd8fd6d o watcher ignora raízes de
      // storage interno (`staging`, `dfe`, ...) de propósito — o cenário é a
      // convergência de eventos de um documento recebido, não o da staging.
      const relative = 'cliente-stress\\duplicado.pdf'
      const absolute = path.win32.join(path.win32.resolve(root), relative)
      const stats: WatchStatsLike = { size: 100, mtimeMs: 1000 }
      for (let index = 0; index < 100; index += 1) {
        handlers.get('add')?.(absolute, stats)
        handlers.get('change')?.(absolute, stats)
      }
      for (let i = 0; i < 50 && listJobs(context.db).length < 1; i++) {
        await new Promise<void>((resolve) => setTimeout(resolve, 10))
      }

      expect(listJobs(context.db)).toHaveLength(1)
      expect(audits.filter((event) => event.type === 'file.detected')).toHaveLength(1)
      expect(events.filter((channel) => channel === 'files:watcherDetected')).toHaveLength(1)

      await fs.writeFile(path.join(root, 'staging-dont-delete.bin'), 'mantido')
      handlers.get('unlink')?.(absolute)
      expect(listJobs(context.db, { status: 'dead' })).toHaveLength(1)
      expect(audits.some((event) => event.type === 'file.removed')).toBe(true)
      logMetric('files.watcher.dedupe', {
        events: 200,
        jobs: listJobs(context.db).length,
        detectedAudits: audits.filter((event) => event.type === 'file.detected').length,
      })
    } finally {
      stop()
      await fs.rm(root, { recursive: true, force: true })
      context.close()
    }
  })

  it('F-10 — lease exclusivo para 2 jobs e correlations distintas', () => {
    const context = createDatabase(':memory:')
    try {
      const first = createJob(context.db, {
        idempotencyKey: 'stress|lease|1',
        kind: 'archive',
        sourcePath: 'staging\\lease-1.pdf',
      })
      const second = createJob(context.db, {
        idempotencyKey: 'stress|lease|2',
        kind: 'archive',
        sourcePath: 'staging\\lease-2.pdf',
      })
      const options = { leaseMs: 60_000, now: '2026-11-28T00:00:00.000Z' }
      expect(acquireJob(context.db, first.id, options)?.status).toBe('running')
      expect(acquireJob(context.db, first.id, options)).toBeNull()
      expect(acquireJob(context.db, second.id, options)?.status).toBe('running')
      expect(completeJob(context.db, first.id).status).toBe('done')
      expect(listJobs(context.db, { status: 'running' })).toHaveLength(1)
      expect(sha256Hex(first.id)).not.toBe(sha256Hex(second.id))

      expect(releaseStaleLeases(context.db, '2026-11-28T00:02:00.000Z')).toBe(1)
      expect(listJobs(context.db, { status: 'queued' })).toHaveLength(1)
      logMetric('files.jobs.lease', {
        jobs: 2,
        exclusive: true,
        correlationsDistinct: true,
        reclaimed: 1,
      })
    } finally {
      context.close()
    }
  })
})
