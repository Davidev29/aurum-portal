import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { ZodType } from 'zod'
import { IPC } from '../../shared/contracts'
import type { FilesRootConfig } from '../../shared/types'
import { registerFilesHandlers, type FilesHandle } from '../../electron/main/files/handlers'
import { createClientFoldersService } from '../../electron/main/files/client-folders'
import { createFilesContainer } from '../../electron/main/files/container'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { createDocumentFile } from '../../electron/main/db/repositories/document-files'
import { clientFolders } from '../../electron/main/db/schema'
import { getSettings } from '../../electron/main/db/seed'
import { sha256Hex } from '../../electron/main/files/storage'

interface Captured {
  schema: ZodType<unknown> | null
  fn: (input: unknown, event: unknown) => unknown | Promise<unknown>
}

function harness(options: { protectedRoots?: () => string[] } = {}) {
  const handlers = new Map<string, Captured>()
  const handle: FilesHandle = (channel, schema, fn) => {
    handlers.set(channel, {
      schema: schema as ZodType<unknown> | null,
      fn: fn as (input: unknown, event: unknown) => unknown | Promise<unknown>,
    })
  }
  const context = createDatabase(':memory:')
  const getSettingsNow = () => getSettings(context.db)
  const audits: string[] = []
  const broadcasts: string[] = []
  let reconciles = 0
  const container = createFilesContainer({
    db: context.db,
    getSettings: getSettingsNow,
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event.type),
  })
  const clientFolders = createClientFoldersService({
    db: context.db,
    getSettings: getSettingsNow,
    audit: (event) => audits.push(event.type),
    resource: () => 'files:root-1:abcdef0123456789',
  })
  registerFilesHandlers({
    handle,
    db: context.db,
    getSettings: getSettingsNow,
    container,
    isVaultUnlocked: () => true,
    broadcast: (channel) => broadcasts.push(channel),
    pickDirectory: async () => null,
    revealPath: () => undefined,
    clientFolders,
    protectedRoots: options.protectedRoots ?? (() => [os.homedir()]),
    reconcileWatcher: () => {
      reconciles += 1
    },
  })
  return {
    db: context.db,
    audits,
    broadcasts,
    reconciles: () => reconciles,
    close: () => context.close(),
    invoke: async (channel: string, input: unknown = {}) => {
      const captured = handlers.get(channel)
      if (!captured) throw new Error(`Canal não registrado: ${channel}`)
      return captured.fn(input, {})
    },
  }
}

describe('files:setRoot (P1-2/P1-3/P1-8)', () => {
  it('adota a raiz e é idempotente no mesmo caminho (rootId estável)', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-'))
    try {
      const first = (await h.invoke(IPC.files.setRoot, { path: root })) as FilesRootConfig
      expect(first.path).toBe(path.win32.resolve(root))
      const second = (await h.invoke(IPC.files.setRoot, { path: root })) as FilesRootConfig
      expect(second.rootId).toBe(first.rootId)
      expect(second.validatedAt).toBe(first.validatedAt)
      expect(h.reconciles()).toBe(1)
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('recusa subpasta e ancestral da raiz atual', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-'))
    try {
      await h.invoke(IPC.files.setRoot, { path: root })
      const inside = path.join(root, 'sub')
      await fs.mkdir(inside)
      await expect(h.invoke(IPC.files.setRoot, { path: inside })).rejects.toThrow(
        /dentro da raiz atual/,
      )
      await expect(h.invoke(IPC.files.setRoot, { path: path.dirname(root) })).rejects.toThrow(
        /contém a raiz atual/,
      )
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('recusa diretório pessoal protegido (home/Documents)', async () => {
    const guard = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-guard-'))
    const h = harness({ protectedRoots: () => [guard] })
    try {
      await expect(h.invoke(IPC.files.setRoot, { path: guard })).rejects.toThrow(
        /diretório pessoal/,
      )
    } finally {
      h.close()
      await fs.rm(guard, { recursive: true, force: true })
    }
  })

  it('aborta a troca com órfãos e mantém a raiz atual', async () => {
    const h = harness()
    const root1 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-a-'))
    const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-b-'))
    try {
      const first = (await h.invoke(IPC.files.setRoot, { path: root1 })) as FilesRootConfig
      const company = createClient(h.db, {
        type: 'PJ',
        name: 'Empresa Alfa LTDA',
        document: '11222333000181',
      })
      await h.invoke(IPC.files.ensureClientFolders, {})
      const relative = `${company.name}\\ARMAZENAMENTO\\contrato.pdf`
      await fs.mkdir(path.join(root1, path.dirname(relative)), { recursive: true })
      const bytes = Buffer.from('conteudo')
      await fs.writeFile(path.join(root1, relative), bytes)
      createDocumentFile(h.db, {
        clientId: company.id,
        relativePath: relative,
        storedName: 'contrato.pdf',
        sha256: sha256Hex(bytes),
        status: 'archived',
      })

      await expect(h.invoke(IPC.files.setRoot, { path: root2 })).rejects.toThrow(
        /Troca de raiz bloqueada/,
      )
      expect(getSettings(h.db).filesRoot?.rootId).toBe(first.rootId)
    } finally {
      h.close()
      await fs.rm(root1, { recursive: true, force: true })
      await fs.rm(root2, { recursive: true, force: true })
    }
  })

  it('propaga falha de semeadura deixando claro que a raiz foi salva (P1-3)', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-'))
    try {
      const company = createClient(h.db, {
        type: 'PJ',
        name: 'Empresa Alfa LTDA',
        document: '11222333000181',
      })
      await fs.mkdir(path.join(root, company.name), { recursive: true })
      // DEPARTAMENTOS como ARQUIVO: a semeadura da subpasta FISCAL falha.
      await fs.writeFile(path.join(root, company.name, 'DEPARTAMENTOS'), 'não é pasta')
      h.db
        .insert(clientFolders)
        .values({
          clientId: company.id,
          relativePath: company.name,
          sourceName: company.name,
          updatedAt: new Date().toISOString(),
        })
        .run()

      await expect(h.invoke(IPC.files.setRoot, { path: root })).rejects.toMatchObject({
        code: 'UNAVAILABLE',
        userMessage: expect.stringContaining('raiz foi salva'),
      })
      const saved = getSettings(h.db).filesRoot
      expect(saved?.path).toBe(path.win32.resolve(root))
      expect(h.audits).toContain('files.folders_seed_failed')
      expect(h.audits).not.toContain('files.root_invalid')

      // P2: retry na MESMA raiz re-semeia (idempotente) e mantém o rootId.
      await fs.rm(path.join(root, company.name, 'DEPARTAMENTOS'))
      await fs.mkdir(path.join(root, company.name, 'DEPARTAMENTOS'))
      const retried = (await h.invoke(IPC.files.setRoot, { path: root })) as FilesRootConfig
      expect(retried.rootId).toBe(saved?.rootId)
      expect(
        (await fs.stat(path.join(root, company.name, 'DEPARTAMENTOS', 'FISCAL'))).isDirectory(),
      ).toBe(true)
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('mesma raiz em diretório pessoal apenas audita, sem bloquear (P3)', async () => {
    const protectedRoots: string[] = []
    const h = harness({ protectedRoots: () => protectedRoots })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-setroot-legacy-'))
    try {
      const first = (await h.invoke(IPC.files.setRoot, { path: root })) as FilesRootConfig
      protectedRoots.push(root)
      const second = (await h.invoke(IPC.files.setRoot, { path: root })) as FilesRootConfig
      expect(second.rootId).toBe(first.rootId)
      expect(h.audits).toContain('files.root_reviewed')
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
