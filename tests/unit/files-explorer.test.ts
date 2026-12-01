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
    filesRobotConcurrency: 5,
    filesDuplicateMode: 'strict',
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
    await fs.mkdir(path.join(root, '.robot-templates'))
    const result = await h.explorer.list('')

    expect(result.rootId).toBe('root-1')
    expect(result.entries.some((entry) => entry.name === client.name)).toBe(true)
    expect(result.entries.map((entry) => entry.name)).not.toContain('staging')
    expect(result.entries.map((entry) => entry.name)).not.toContain('.quarantine')
    expect(result.entries.map((entry) => entry.name)).not.toContain('.robot-templates')
    await expect(h.explorer.list('.ROBOT-TEMPLATES')).rejects.toMatchObject({ code: 'NOT_FOUND' })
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

describe('explorador unificado — busca, ordenação, leitura, corte e propriedades', () => {
  it('filtra por texto, tipo e ordena por nome/tamanho', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const dir = `${client.name}\\ARMAZENAMENTO`
    await fs.writeFile(path.join(root, `${dir}\\b.txt`), 'bb')
    await fs.writeFile(path.join(root, `${dir}\\a.txt`), 'a')
    await fs.mkdir(path.join(root, `${dir}\\PASTA`))

    const filtered = await h.explorer.list({
      dir,
      query: 'a',
      kind: 'file',
      sortBy: 'name',
      sortOrder: 'asc',
    })
    expect(filtered.total).toBe(1)
    expect(filtered.entries[0]?.name).toBe('a.txt')
    expect(filtered.entries[0]?.extension).toBe('txt')
    expect(typeof filtered.entries[0]?.modifiedAt).toBe('string')

    const dirsOnly = await h.explorer.list({ dir, kind: 'dir', sortBy: 'name', sortOrder: 'asc' })
    expect(dirsOnly.entries.every((entry) => entry.kind === 'dir')).toBe(true)

    const bySize = await h.explorer.list({ dir, kind: 'file', sortBy: 'size', sortOrder: 'desc' })
    expect(bySize.entries[0]?.name).toBe('b.txt')
    h.context.close()
  })

  it('lê arquivo para prévia e expõe propriedades sem caminho absoluto', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const relative = `${client.name}\\ARMAZENAMENTO\\nota.txt`
    await fs.writeFile(path.join(root, relative), 'conteúdo interno')
    const read = await h.explorer.read(relative)
    expect(read.mime).toBe('text/plain')
    expect(Buffer.from(read.bytesBase64, 'base64').toString('utf8')).toBe('conteúdo interno')
    expect(h.audits).toContain('file.read')

    const stat = await h.explorer.stat(relative)
    expect(stat.name).toBe('nota.txt')
    expect(stat.kind).toBe('file')
    expect(stat.clientId).toBe(client.id)
    expect(JSON.stringify(stat)).not.toContain(root)
    h.context.close()
  })

  it('cortar move sem duplicar e audita como moved', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj())
    await h.folders.ensureClient(client.id)
    const source = `${client.name}\\ARMAZENAMENTO\\mover.txt`
    await fs.writeFile(path.join(root, source), 'mover')
    const targetDir = `${client.name}\\DEPARTAMENTOS\\FISCAL`
    const result = await h.explorer.paste([source], targetDir, 'move')
    expect(result.failed).toHaveLength(0)
    expect(existsSync(path.join(root, source))).toBe(false)
    expect(existsSync(path.join(root, `${targetDir}\\mover.txt`))).toBe(true)
    expect(h.audits).toContain('file.moved')
    h.context.close()
  })
})

describe('canônico pós-protocolo e duplicidade', () => {
  it('constrói caminho canônico sanitizado sem sobrescrever', async () => {
    const { buildCanonicalRelativePath } = await import('../../electron/main/files/storage')
    const canonical = buildCanonicalRelativePath({
      clientFolder: 'Empresa Alfa LTDA',
      departmentName: 'Fiscal',
      obligationName: 'PGDAS DEC',
      competence: '2026-01',
      extension: '.pdf',
    })
    expect(canonical).toBe(
      'Empresa Alfa LTDA\\DEPARTAMENTOS\\FISCAL\\PGDAS DEC\\2026\\01.2026\\PGDAS DEC.pdf',
    )
  })

  it('mantém a extensão TXT e deixa a competência dentro da pasta do ano', async () => {
    const { buildCanonicalRelativePath } = await import('../../electron/main/files/storage')
    const canonical = buildCanonicalRelativePath({
      clientFolder: 'Empresa Alfa LTDA',
      departmentName: 'Contábil',
      obligationName: 'Declaração',
      competence: '2025-12',
      extension: '.TXT',
    })
    expect(canonical).toBe(
      'Empresa Alfa LTDA\\DEPARTAMENTOS\\CONTABIL\\Declaração\\2025\\12.2025\\Declaração.txt',
    )
  })

  it('detecta duplicidade por hash + obrigação + competência', async () => {
    const h = harness()
    const { createDocumentFile, findDuplicateDocument } =
      await import('../../electron/main/db/repositories/document-files')
    const { createDepartment, createObligation } =
      await import('../../electron/main/db/repositories/obligations')
    const client = createClient(h.context.db, pj())
    const department = createDepartment(h.context.db, { name: 'Fiscal' })
    const obligation = createObligation(h.context.db, {
      name: 'PGDAS',
      sigla: 'PGDAS',
      departmentId: department.id,
      recurrence: 'mensal',
      dueRule: 'dia_fixo',
      diaFixo: 10,
      diaUtil: null,
      mesReferencia: null,
      antecedenciaNotificacaoDias: 5,
    })
    const created = createDocumentFile(h.context.db, {
      clientId: client.id,
      obligationId: obligation.id,
      relativePath: `${client.name}\\ARMAZENAMENTO\\doc.pdf`,
      storedName: 'doc.pdf',
      competence: '2026-01',
      sha256: 'a'.repeat(64),
      status: 'archived',
    })
    const duplicate = findDuplicateDocument(h.context.db, {
      sha256: 'a'.repeat(64),
      clientId: client.id,
      obligationId: obligation.id,
      competence: '2026-01',
      excludeId: 'outro',
    })
    expect(duplicate?.id).toBe(created.id)
    const self = findDuplicateDocument(h.context.db, {
      sha256: 'a'.repeat(64),
      clientId: client.id,
      obligationId: obligation.id,
      competence: '2026-01',
      excludeId: created.id,
    })
    expect(self).toBeUndefined()
    h.context.close()
  })
})
