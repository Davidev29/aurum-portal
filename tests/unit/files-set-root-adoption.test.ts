import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { ZodType } from 'zod'
import { IPC } from '../../shared/contracts'
import type { FileEntry, FilesRootConfig } from '../../shared/types'
import { registerFilesHandlers, type FilesHandle } from '../../electron/main/files/handlers'
import {
  createClientFoldersService,
  withRootMutationLock,
} from '../../electron/main/files/client-folders'
import { createFilesContainer } from '../../electron/main/files/container'
import { createDatabase } from '../../electron/main/db/database'
import { createClient, updateClient } from '../../electron/main/db/repositories/clients'
import {
  createDocumentFile,
  listDocumentFiles,
} from '../../electron/main/db/repositories/document-files'
import { clientFolders } from '../../electron/main/db/schema'
import { getSettings } from '../../electron/main/db/seed'
import { sha256Hex } from '../../electron/main/files/storage'

interface Captured {
  schema: ZodType<unknown> | null
  fn: (input: unknown, event: unknown) => unknown | Promise<unknown>
}

interface Broadcast {
  channel: string
  payload: unknown
}

function harness() {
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
  const broadcasts: Broadcast[] = []
  let reconciles = 0
  const container = createFilesContainer({
    db: context.db,
    getSettings: getSettingsNow,
    resource: () => 'files:root-1:abcdef0123456789',
    audit: (event) => audits.push(event.type),
  })
  const clientFoldersService = createClientFoldersService({
    db: context.db,
    getSettings: getSettingsNow,
    audit: (event) => audits.push(event.type),
    resource: () => 'files:root-1:abcdef0123456789',
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
  })
  registerFilesHandlers({
    handle,
    db: context.db,
    getSettings: getSettingsNow,
    container,
    isVaultUnlocked: () => true,
    broadcast: (channel, payload) => broadcasts.push({ channel, payload }),
    pickDirectory: async () => null,
    revealPath: () => undefined,
    clientFolders: clientFoldersService,
    protectedRoots: () => [os.homedir()],
    reconcileWatcher: () => {
      reconciles += 1
    },
  })
  return {
    db: context.db,
    service: clientFoldersService,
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

function pj(name: string, document: string) {
  return { type: 'PJ' as const, name, document }
}

describe('mutex de mutação por raiz', () => {
  it('é reentrante na mesma raiz (sem deadlock) e mantém FIFO entre chamadas', async () => {
    const root = path.join(os.tmpdir(), 'aurumbit-lock-fifo')
    const order: string[] = []
    const first = withRootMutationLock(root, async () => {
      order.push('a:in')
      // Chamada aninhada da mesma raiz: deve rodar direto, não esperar a fila.
      await withRootMutationLock(root, async () => {
        order.push('a:nested')
      })
      order.push('a:out')
    })
    // Enfileirada depois da primeira: só pode rodar quando a primeira sair.
    const second = withRootMutationLock(root, async () => {
      order.push('b')
    })
    await Promise.all([first, second])
    expect(order).toEqual(['a:in', 'a:nested', 'a:out', 'b'])
  })

  it('raízes diferentes não se serializam', async () => {
    const events: string[] = []
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const first = withRootMutationLock('C:\\RaizA', async () => {
      events.push('a:start')
      await gate
      events.push('a:end')
    })
    const second = withRootMutationLock('C:\\RaizB', async () => {
      events.push('b:start')
    })
    await second
    // Se a fila fosse global, `b` só apareceria depois de liberar `a`.
    expect(events).toEqual(['a:start', 'b:start'])
    releaseFirst()
    await first
    expect(events).toEqual(['a:start', 'b:start', 'a:end'])
  })
})

describe('files:setRoot com adoção de raiz (integração P0-2)', () => {
  it('adota a nova raiz com documento verificado, reescreve caminhos e semeia', async () => {
    const h = harness()
    const root1 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-adopt-a-'))
    const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-adopt-b-'))
    try {
      const first = (await h.invoke(IPC.files.setRoot, { path: root1 })) as FilesRootConfig
      const company = createClient(h.db, pj('Empresa Antiga LTDA', '11222333000181'))
      await h.invoke(IPC.files.ensureClientFolders, { clientId: company.id })
      const bytes = Buffer.from('%PDF-1.4\ncontrato original')
      const attached = (await h.invoke(IPC.files.attach, {
        clientId: company.id,
        relativeDir: `${company.name}\\ARMAZENAMENTO`,
        fileName: 'contrato.pdf',
        bytesBase64: bytes.toString('base64'),
      })) as FileEntry
      expect(attached.relativePath).toBe('Empresa Antiga LTDA\\ARMAZENAMENTO\\contrato.pdf')

      // Razão social mudou no cadastro e a nova raiz já tem a pasta nova com
      // o MESMO documento (sha256 idêntico) na estrutura migrada.
      updateClient(h.db, company.id, { name: 'Empresa Nova LTDA' })
      await fs.mkdir(path.join(root2, 'Empresa Nova LTDA', 'ARMAZENAMENTO'), { recursive: true })
      await fs.writeFile(
        path.join(root2, 'Empresa Nova LTDA', 'ARMAZENAMENTO', 'contrato.pdf'),
        bytes,
      )

      const second = (await h.invoke(IPC.files.setRoot, {
        path: root2,
        adopt: true,
      })) as FilesRootConfig
      expect(second.path).toBe(path.win32.resolve(root2))
      expect(second.rootId).not.toBe(first.rootId)
      expect(getSettings(h.db).filesRoot?.path).toBe(path.win32.resolve(root2))
      // O watcher foi reiniciado uma vez na primeira raiz e outra na segunda.
      expect(h.reconciles()).toBe(2)

      const mapping = h.db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, company.id))
        .get()
      expect(mapping).toMatchObject({
        relativePath: 'Empresa Nova LTDA',
        sourceName: 'Empresa Nova LTDA',
      })
      const tracked = listDocumentFiles(h.db, { clientId: company.id }).items
      expect(tracked).toHaveLength(1)
      expect(tracked[0]?.relativePath).toBe('Empresa Nova LTDA\\ARMAZENAMENTO\\contrato.pdf')
      expect(tracked[0]?.storedName).toBe('contrato.pdf')

      // Semeadura da árvore na nova raiz, sem tocar no documento existente.
      expect(
        (
          await fs.stat(path.join(root2, 'Empresa Nova LTDA', 'DEPARTAMENTOS', 'FISCAL'))
        ).isDirectory(),
      ).toBe(true)
      expect(
        await fs.readFile(
          path.join(root2, 'Empresa Nova LTDA', 'ARMAZENAMENTO', 'contrato.pdf'),
          'utf8',
        ),
      ).toBe(bytes.toString('utf8'))
      expect(h.audits).toContain('files.root_validated')
      expect(h.audits).toContain('files.folders_seeded')
    } finally {
      h.close()
      await fs.rm(root1, { recursive: true, force: true })
      await fs.rm(root2, { recursive: true, force: true })
    }
  })

  it('adota pasta existente de cliente nunca semeado (mapeamento novo, sem sobrescrever)', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-adopt-new-'))
    try {
      const company = createClient(h.db, pj('Empresa Alfa LTDA', '11222333000181'))
      await fs.mkdir(path.join(root, company.name, 'ARMAZENAMENTO'), { recursive: true })
      await fs.writeFile(
        path.join(root, company.name, 'ARMAZENAMENTO', 'existente.pdf'),
        'original',
      )

      const saved = (await h.invoke(IPC.files.setRoot, {
        path: root,
        adopt: true,
      })) as FilesRootConfig
      expect(saved.path).toBe(path.win32.resolve(root))

      const mapping = h.db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, company.id))
        .get()
      expect(mapping).toMatchObject({
        relativePath: company.name,
        sourceName: company.name,
      })
      // O conteúdo pré-existente permanece intacto e a árvore é completada.
      expect(
        await fs.readFile(path.join(root, company.name, 'ARMAZENAMENTO', 'existente.pdf'), 'utf8'),
      ).toBe('original')
      expect(
        (await fs.stat(path.join(root, company.name, 'DEPARTAMENTOS', 'CONTABIL'))).isDirectory(),
      ).toBe(true)
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('aborto por órfão não altera mapeamento nem caminhos indexados', async () => {
    const h = harness()
    const root1 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-abort-a-'))
    const root2 = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-abort-b-'))
    try {
      await h.invoke(IPC.files.setRoot, { path: root1 })
      const company = createClient(h.db, pj('Empresa Alfa LTDA', '11222333000181'))
      await h.invoke(IPC.files.ensureClientFolders, { clientId: company.id })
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

      await expect(h.invoke(IPC.files.setRoot, { path: root2, adopt: true })).rejects.toThrow(
        /Troca de raiz bloqueada/,
      )
      const mapping = h.db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, company.id))
        .get()
      expect(mapping?.relativePath).toBe(company.name)
      const tracked = listDocumentFiles(h.db, { clientId: company.id }).items
      expect(tracked[0]?.relativePath).toBe(relative)
      expect(getSettings(h.db).filesRoot?.path).toBe(path.win32.resolve(root1))
    } finally {
      h.close()
      await fs.rm(root1, { recursive: true, force: true })
      await fs.rm(root2, { recursive: true, force: true })
    }
  })
})

describe('semeadura: desfecho de erro no progresso', () => {
  it('emite start + error (sem done) e propaga a falha, sem auditar sucesso', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-seed-error-'))
    try {
      await h.invoke(IPC.files.setRoot, { path: root })
      const company = createClient(h.db, pj('Empresa Alfa LTDA', '11222333000181'))
      await h.invoke(IPC.files.ensureClientFolders, { clientId: company.id })
      // DEPARTAMENTOS vira ARQUIVO: a criação da subpasta FISCAL falha.
      const departments = path.join(root, company.name, 'DEPARTAMENTOS')
      await fs.rm(departments, { recursive: true, force: true })
      await fs.writeFile(departments, 'não é pasta')
      // A semeadura do setRoot acima também emitiu progresso: só os eventos
      // desta operação interessam.
      const baseline = h.broadcasts.length
      const auditBaseline = h.audits.length

      await expect(h.invoke(IPC.files.ensureClientFolders, {})).rejects.toThrow()

      const after = h.broadcasts.slice(baseline)
      const events = after
        .filter((entry) => entry.channel === IPC.events.filesFoldersProgress)
        .map(
          (entry) =>
            entry.payload as {
              phase: string
              current: number
              total: number
              message?: string
            },
        )
      expect(events[0]).toMatchObject({ phase: 'start', current: 0, total: 1 })
      expect(events.at(-1)).toMatchObject({ phase: 'error', current: 0, total: 1 })
      expect(events.some((event) => event.phase === 'done')).toBe(false)
      expect(h.audits.slice(auditBaseline)).not.toContain('files.folders_seeded')
      expect(after.some((entry) => entry.channel === IPC.events.filesChanged)).toBe(false)
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe('verifyRootMigration: escopo do que bloqueia', () => {
  it('ignora arquivo com status deleted, mas bloqueia um arquivo vivo ausente', async () => {
    const h = harness()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-verify-'))
    try {
      const company = createClient(h.db, pj('Empresa Alfa LTDA', '11222333000181'))
      createDocumentFile(h.db, {
        clientId: company.id,
        relativePath: `${company.name}\\ARMAZENAMENTO\\apagado.pdf`,
        storedName: 'apagado.pdf',
        status: 'deleted',
      })
      await expect(h.service.verifyRootMigration(root, { mappings: [] })).resolves.toBeUndefined()

      createDocumentFile(h.db, {
        clientId: company.id,
        relativePath: `${company.name}\\ARMAZENAMENTO\\vivo.pdf`,
        storedName: 'vivo.pdf',
        status: 'archived',
      })
      await expect(h.service.verifyRootMigration(root, { mappings: [] })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    } finally {
      h.close()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
