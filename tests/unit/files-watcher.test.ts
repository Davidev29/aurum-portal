import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { listJobs } from '../../electron/main/db/repositories/document-jobs'
import {
  startDocumentWatcher,
  type ChokidarOptionsLike,
  type DocumentWatchFactory,
  type DocumentWatcherLike,
  type WatchStatsLike,
} from '../../electron/main/documents/watcher'
import type { FileAuditEventInput } from '../../electron/main/files/audit'
import type { AppSettings } from '../../shared/types'

interface Fake extends DocumentWatcherLike {
  handlers: Map<string, (...args: unknown[]) => void>
  options: ChokidarOptionsLike
  closed: boolean
}

function fakeFactory(): { factory: DocumentWatchFactory; instance: Fake } {
  let instance: Fake
  const factory: DocumentWatchFactory = (_root, options) => {
    instance = {
      options,
      closed: false,
      handlers: new Map(),
      on(event: string, listener: (...args: unknown[]) => void) {
        this.handlers.set(event, listener)
        return this
      },
      async close() {
        this.closed = true
      },
    }
    return instance!
  }
  return {
    factory,
    get instance() {
      return instance!
    },
  }
}

function setup(enabled: boolean, maxBytes = 1000) {
  const context = createDatabase(':memory:')
  const settings = {
    filesModuleEnabled: enabled,
    filesRoot: {
      path: 'C:\\Arquivos',
      canonicalPath: 'C:\\Arquivos',
      rootId: 'root-1',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
    filesMaxBytes: maxBytes,
  } as AppSettings
  const audits: FileAuditEventInput[] = []
  const events: Array<{ channel: string; payload?: unknown }> = []
  return {
    ...context,
    settings,
    audits,
    events,
    deps: {
      db: context.db,
      getSettings: () => settings,
      resource: () => 'files:root-1:abcdef0123456789',
      audit: (event: FileAuditEventInput) => audits.push(event),
      broadcast: (channel: string, payload?: unknown) => events.push({ channel, payload }),
      hash: async () => 'a'.repeat(64),
      now: () => new Date(Date.now()).toISOString(),
    },
  }
}

describe('watcher (adaptador chokidar)', () => {
  it('feature flag desligada: nenhum watcher inicia', () => {
    const context = setup(false)
    try {
      let called = false
      const stop = startDocumentWatcher({
        ...context.deps,
        watch: () => {
          called = true
          return { on: () => undefined, close: async () => undefined }
        },
      })
      expect(called).toBe(false)
      expect(listJobs(context.db)).toHaveLength(0)
      stop()
    } finally {
      context.close()
    }
  })

  it('configura awaitWriteFinish/ignoreInitial e dedupe add+change no mesmo job', async () => {
    const context = setup(true)
    const fake = fakeFactory()
    try {
      const stop = startDocumentWatcher({ ...context.deps, watch: fake.factory })
      expect(fake.instance.options).toMatchObject({
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 200 },
      })
      const ignored = fake.instance.options.ignored
      expect(typeof ignored).toBe('function')
      if (typeof ignored === 'function') {
        expect(ignored('C:\\Arquivos\\.robot-templates\\template-id\\source.pdf')).toBe(true)
        expect(ignored('C:\\Arquivos\\.quarantine\\old\\doc.pdf')).toBe(true)
        expect(ignored('C:\\Arquivos\\staging\\doc.pdf')).toBe(true)
      }
      fake.instance.handlers.get('add')?.(
        'C:\\Arquivos\\.robot-templates\\template-id\\source.pdf',
        { size: 100, mtimeMs: 1000 },
      )
      expect(listJobs(context.db, { status: 'queued' })).toHaveLength(0)

      const absolute = 'C:\\Arquivos\\cliente-a\\doc.pdf'
      const stats: WatchStatsLike = { size: 100, mtimeMs: 1000 }
      fake.instance.handlers.get('add')?.(absolute, stats)
      await Promise.resolve()
      await Promise.resolve()
      expect(listJobs(context.db, { status: 'queued' })).toHaveLength(1)

      fake.instance.handlers.get('change')?.(absolute, stats)
      await Promise.resolve()
      await Promise.resolve()
      expect(listJobs(context.db)).toHaveLength(1)
      expect(context.audits.filter((event) => event.type === 'file.detected')).toHaveLength(1)
      expect(context.events.some((event) => event.channel === 'files:watcherDetected')).toBe(true)
      stop()
      expect(fake.instance.closed).toBe(true)
    } finally {
      context.close()
    }
  })

  it('unlink cancela job queued, emite file.removed e NÃO apaga a origem', async () => {
    const context = setup(true)
    const fake = fakeFactory()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-watcher-'))
    const source = path.join(root, 'doc.pdf')
    await fs.writeFile(source, '%PDF-1.4 keep me')
    try {
      // O caminho absoluto do evento é o root simulado; o arquivo real serve
      // apenas para provar que nada foi apagado.
      const stop = startDocumentWatcher({
        ...context.deps,
        watch: fake.factory,
        getSettings: () => ({
          ...context.settings,
          filesRoot: { ...context.settings.filesRoot!, path: root },
        }),
      })
      fake.instance.handlers.get('add')?.(source, { size: 15, mtimeMs: 1000 })
      await Promise.resolve()
      await Promise.resolve()
      expect(listJobs(context.db, { status: 'queued' })).toHaveLength(1)

      fake.instance.handlers.get('unlink')?.(source)
      expect(listJobs(context.db, { status: 'dead' })).toHaveLength(1)
      expect(context.audits.some((event) => event.type === 'file.removed')).toBe(true)
      expect(await fs.readFile(source, 'utf8')).toBe('%PDF-1.4 keep me')
      stop()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
      context.close()
    }
  })

  it('ignora storage interno (dfe, dfe-inbox, staging, .quarantine, .robot-templates) sem job/auditoria/evento', async () => {
    const context = setup(true)
    const fake = fakeFactory()
    const flush = async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve()
    }
    try {
      const stop = startDocumentWatcher({ ...context.deps, watch: fake.factory })
      const ignored = fake.instance.options.ignored
      expect(typeof ignored).toBe('function')
      if (typeof ignored === 'function') {
        for (const dir of [
          'dfe',
          'dfe-inbox',
          'staging',
          '.quarantine',
          '.robot-templates',
          'DFE',
          'Dfe-Inbox',
        ]) {
          expect(ignored(`C:\\Arquivos\\${dir}\\nota.xml`)).toBe(true)
        }
        expect(ignored('C:\\Arquivos\\dfe-inbox\\empresa-1\\nfe\\producao\\nota.xml')).toBe(true)
        // Regra antiga preservada: quarentena/templates aninhados também são ignorados.
        expect(ignored('C:\\Arquivos\\cliente-a\\.quarantine\\doc.pdf')).toBe(true)
        expect(ignored('C:\\Arquivos\\cliente-a\\.robot-templates\\template-1\\source.pdf')).toBe(
          true,
        )
        // Filtro por SEGMENTO, não substring: nome contendo "dfe" na raiz é documento.
        expect(ignored('C:\\Arquivos\\dfe-relatorio.xml')).toBe(false)
      }

      const internalPaths = [
        'C:\\Arquivos\\dfe\\empresa-1\\35260100000000000000000000000000000000000001.xml',
        'C:\\Arquivos\\dfe-inbox\\empresa-1\\nfe\\producao\\12345678901234\\0001-deadbeef.xml',
        'C:\\Arquivos\\staging\\upload.pdf',
        'C:\\Arquivos\\.quarantine\\corrompido.xml',
        'C:\\Arquivos\\cliente-a\\.quarantine\\doc.pdf',
        'C:\\Arquivos\\.robot-templates\\template-1\\source.pdf',
      ]
      for (const absolute of internalPaths) {
        fake.instance.handlers.get('add')?.(absolute, { size: 100, mtimeMs: 1000 })
        await flush()
      }
      expect(listJobs(context.db)).toHaveLength(0)
      expect(context.audits).toHaveLength(0)
      expect(context.events).toHaveLength(0)

      fake.instance.handlers.get('add')?.('C:\\Arquivos\\dfe-relatorio.xml', {
        size: 100,
        mtimeMs: 1000,
      })
      await flush()
      expect(listJobs(context.db)).toHaveLength(1)
      expect(context.audits.filter((event) => event.type === 'file.detected')).toHaveLength(1)
      expect(
        context.events.filter((event) => event.channel === 'files:watcherDetected'),
      ).toHaveLength(1)
      stop()
    } finally {
      context.close()
    }
  })
})
