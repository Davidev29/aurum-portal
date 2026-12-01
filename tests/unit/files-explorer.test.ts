import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppSettings } from '../../shared/types'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { listDocumentFiles } from '../../electron/main/db/repositories/document-files'
import { createClientFoldersService } from '../../electron/main/files/client-folders'
import {
  assertExplorerPathRevealed,
  createExplorerService,
} from '../../electron/main/files/explorer'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aurumbit-explorer-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function harness() {
  const context = createDatabase(':memory:')
  const settings = {
    filesModuleEnabled: true,
    filesRoot: {
      path: root,
      canonicalPath: root,
      rootId: 'root-1',
      validatedAt: '2026-12-01T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
  } as AppSettings
  const audits: string[] = []
  const common = {
    db: context.db,
    getSettings: () => settings,
    audit: (event: { type: string }) => audits.push(event.type),
    resource: (relative: string) => `files:root-1:${relative}`,
  }
  const folders = createClientFoldersService(common)
  const revealed: string[] = []
  const explorer = createExplorerService({
    ...common,
    revealPath: (absolute) => {
      revealed.push(absolute)
    },
  })
  return { context, settings, folders, explorer, audits, revealed }
}

function pj(name = 'Empresa Alfa LTDA', document = '11222333000181') {
  return { type: 'PJ' as const, name, document, consent: true }
}

describe('explorador de disco — permissões e contenção', () => {
  it('lista a raiz sem permissões de escrita', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    await fs.mkdir(path.join(root, 'staging'))
    await fs.mkdir(path.join(root, '.quarantine'))
    const result = await h.explorer.list('')

    expect(result.rootId).toBe('root-1')
    expect(result.entries.some((entry) => entry.name === client.name)).toBe(true)
    expect(result.entries.find((entry) => entry.name === 'staging')?.canCreateFolder).toBe(false)
    expect(result.entries.find((entry) => entry.name === '.quarantine')?.canPaste).toBe(false)
    h.context.close()
  })

  it('cria pasta dentro do cliente, mas bloqueia raiz, staging e duplicata', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const dir = `${client.name}\\DEPARTAMENTOS`

    const created = await h.explorer.createFolder(dir, 'NOVA')
    expect(created.relativePath).toBe(`${dir}\\NOVA`)
    expect(existsSync(path.join(root, created.relativePath))).toBe(true)
    await expect(h.explorer.createFolder(dir, 'nova')).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(h.explorer.createFolder('', 'NAO')).rejects.toThrow()
    await expect(h.explorer.createFolder('staging', 'NAO')).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(h.audits).toContain('file.folder_created')
    h.context.close()
  })
})

describe('copiar/colar, renomear e quarentena', () => {
  it('copia arquivo com sufixo, sem sobrescrever, e indexa a cópia como manual', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const source = `${client.name}\\ARMAZENAMENTO\\doc.pdf`
    writeFileSync(path.join(root, source), 'conteúdo original')
    const targetDir = `${client.name}\\DEPARTAMENTOS\\FISCAL`

    const first = await h.explorer.paste([source], targetDir)
    expect(first.failed).toHaveLength(0)
    const second = await h.explorer.paste([source], targetDir)
    expect(second.failed).toHaveLength(0)

    expect(first.done.map((item) => path.win32.basename(item))).toContain('doc.pdf')
    expect(second.done.map((item) => path.win32.basename(item))).toContain('doc (2).pdf')
    expect(readFileSync(path.join(root, source), 'utf8')).toBe('conteúdo original')
    const copies = listDocumentFiles(h.context.db, { clientId: client.id }).items
    expect(copies.length).toBe(2)
    expect(
      copies.every((item) => item.documentType === 'manual' && !item.autoProtocolEligible),
    ).toBe(true)
    expect(h.audits).toContain('file.pasted')
    h.context.close()
  })

  it('copia pastas recursivamente e bloqueia copiar para dentro de si', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const source = `${client.name}\\ARMAZENAMENTO\\ORIGEM`
    await fs.mkdir(path.join(root, source, 'VAZIA'), { recursive: true })
    await fs.writeFile(path.join(root, source, 'arquivo.txt'), 'conteúdo')

    const targetDir = `${client.name}\\DEPARTAMENTOS\\CONTABIL`
    const result = await h.explorer.paste([source], targetDir)
    expect(result.failed).toHaveLength(0)
    expect(existsSync(path.join(root, targetDir, 'ORIGEM', 'VAZIA'))).toBe(true)
    expect(readFileSync(path.join(root, targetDir, 'ORIGEM', 'arquivo.txt'), 'utf8')).toBe(
      'conteúdo',
    )

    const cycle = await h.explorer.paste([source], `${source}\\ORIGEM2`)
    expect(cycle.failed.some((item) => item.errorCode === 'CYCLE')).toBe(true)
    h.context.close()
  })

  it('renomeia sem sobrescrever e move para quarentena', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const first = `${client.name}\\ARMAZENAMENTO\\a.txt`
    const second = `${client.name}\\ARMAZENAMENTO\\a (2).txt`
    await fs.writeFile(path.join(root, first), 'a')
    await fs.writeFile(path.join(root, second), 'b')

    const renamed = await h.explorer.rename(first, 'a (2).txt')
    expect(path.win32.basename(renamed.relativePath)).toBe('a (3).txt')

    const removed = await h.explorer.remove([second])
    expect(removed.moved).toHaveLength(1)
    expect(existsSync(path.join(root, removed.moved[0]!))).toBe(true)
    await expect(h.explorer.remove([removed.moved[0]!])).rejects.toThrow()
    expect(h.audits).toContain('file.explorer_renamed')
    expect(h.audits).toContain('file.explorer_quarantined')
    h.context.close()
  })

  it('revelação usa allowlist de consumo único', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const relative = `${client.name}\\ARMAZENAMENTO`
    await h.explorer.reveal(relative)
    const absolute = path.resolve(h.revealed[0]!)
    expect(() => assertExplorerPathRevealed(absolute)).not.toThrow()
    expect(() => assertExplorerPathRevealed(absolute)).toThrow()
    h.context.close()
  })
})
