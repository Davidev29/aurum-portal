import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  createDocumentWatcherSupervisor,
  type DocumentWatcherDeps,
} from '../../electron/main/documents/watcher'
import type { AppSettings } from '../../shared/types'

function setup() {
  const context = createDatabase(':memory:')
  const settings = {
    filesModuleEnabled: true,
    filesRoot: {
      path: 'C:\\Arquivos',
      canonicalPath: 'C:\\Arquivos',
      rootId: 'root-1',
      validatedAt: '2026-11-28T00:00:00.000Z',
    },
    filesMaxBytes: 1000,
  } as AppSettings
  const started: Array<{ root: string; closed: boolean }> = []
  const deps: DocumentWatcherDeps = {
    db: context.db,
    getSettings: () => settings,
    resource: () => 'files:root-1:abcdef',
    audit: () => undefined,
    hash: async () => 'a'.repeat(64),
    watch: (root) => {
      const record = { root, closed: false }
      started.push(record)
      return {
        on: () => undefined,
        close: async () => {
          record.closed = true
        },
      }
    },
  }
  return { context, settings, deps, started }
}

describe('supervisor do watcher de documentos (P0-1)', () => {
  it('inicia uma vez e não reinicia quando a configuração não muda', () => {
    const h = setup()
    try {
      const supervisor = createDocumentWatcherSupervisor(h.deps)
      expect(supervisor.reconcile()).toBe('started')
      expect(supervisor.reconcile()).toBe('unchanged')
      expect(h.started).toHaveLength(1)
      expect(supervisor.activeRootId()).toBe('root-1')
    } finally {
      h.context.close()
    }
  })

  it('reinicia na troca de raiz e para quando o módulo é desligado', () => {
    const h = setup()
    try {
      const supervisor = createDocumentWatcherSupervisor(h.deps)
      supervisor.reconcile()
      h.settings.filesRoot = {
        ...h.settings.filesRoot!,
        path: 'D:\\Nova',
        canonicalPath: 'D:\\Nova',
        rootId: 'root-2',
      }
      expect(supervisor.reconcile()).toBe('restarted')
      expect(h.started[0]?.closed).toBe(true)
      expect(h.started).toHaveLength(2)
      expect(h.started[1]?.root).toBe('D:\\Nova')
      expect(supervisor.activeRootId()).toBe('root-2')

      h.settings.filesModuleEnabled = false
      expect(supervisor.reconcile()).toBe('stopped')
      expect(h.started[1]?.closed).toBe(true)

      h.settings.filesModuleEnabled = true
      expect(supervisor.reconcile()).toBe('started')
      expect(h.started).toHaveLength(3)
    } finally {
      h.context.close()
    }
  })

  it('sem raiz configurada nunca cria watcher', () => {
    const h = setup()
    try {
      h.settings.filesRoot = null
      const supervisor = createDocumentWatcherSupervisor(h.deps)
      expect(supervisor.reconcile()).toBe('unchanged')
      expect(h.started).toHaveLength(0)
      supervisor.stop()
    } finally {
      h.context.close()
    }
  })

  it('para o watcher quando a raiz é removida das configurações', () => {
    const h = setup()
    try {
      const supervisor = createDocumentWatcherSupervisor(h.deps)
      expect(supervisor.reconcile()).toBe('started')
      h.settings.filesRoot = null
      expect(supervisor.reconcile()).toBe('stopped')
      expect(h.started[0]?.closed).toBe(true)
      expect(supervisor.activeRootId()).toBeNull()
      // Sem raiz de novo: nada a iniciar e nada a parar.
      expect(supervisor.reconcile()).toBe('unchanged')
    } finally {
      h.context.close()
    }
  })
})
