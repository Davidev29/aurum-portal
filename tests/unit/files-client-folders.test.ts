import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppSettings } from '../../shared/types'
import {
  CLIENT_FOLDER_NAMES,
  clientAttachableNodes,
  clientFolderSegments,
  type ClientFoldersProgressEvent,
} from '../../shared/client-folders'
import { createDatabase } from '../../electron/main/db/database'
import { createClient, updateClient } from '../../electron/main/db/repositories/clients'
import { linkPartner, unlinkPartner } from '../../electron/main/db/repositories/client-partners'
import {
  createDocumentFile,
  listDocumentFiles,
} from '../../electron/main/db/repositories/document-files'
import { createJob } from '../../electron/main/db/repositories/document-jobs'
import { recordProtocol } from '../../electron/main/db/repositories/protocol-records'
import {
  clientFolders,
  documentFiles,
  documentJobs,
  protocolRecords,
} from '../../electron/main/db/schema'
import {
  createClientFoldersService,
  renameWithCompensation,
  sanitizeProgressMessage,
} from '../../electron/main/files/client-folders'
import { sha256Hex } from '../../electron/main/files/storage'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aurumbit-client-folders-'))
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
      validatedAt: '2026-11-30T00:00:00.000Z',
    },
    filesMaxBytes: 50 * 1024 * 1024,
  } as AppSettings
  const audits: string[] = []
  const broadcasts: string[] = []
  const service = createClientFoldersService({
    db: context.db,
    getSettings: () => settings,
    audit: (event) => audits.push(event.type),
    resource: (relative) => `files:root-1:${relative}`,
    broadcast: (channel) => broadcasts.push(channel),
  })
  return { context, settings, service, audits, broadcasts }
}

function pj(name: string, document: string) {
  return { type: 'PJ' as const, name, document, consent: true }
}

describe('estrutura padrão de pastas — contrato compartilhado', () => {
  it('contém exatamente os segmentos exigidos e as pastos finais de anexo', () => {
    const segments = clientFolderSegments().map((parts) => parts.join('/'))
    expect(segments).toEqual([
      CLIENT_FOLDER_NAMES.armazenamento,
      CLIENT_FOLDER_NAMES.departamentos,
      `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.fiscal}`,
      `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.contabil}`,
      `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.pessoal}`,
      CLIENT_FOLDER_NAMES.documentacaoEmpresa,
      `${CLIENT_FOLDER_NAMES.documentacaoEmpresa}/${CLIENT_FOLDER_NAMES.contratosSociais}`,
      CLIENT_FOLDER_NAMES.documentacaoSocial,
      `${CLIENT_FOLDER_NAMES.documentacaoSocial}/${CLIENT_FOLDER_NAMES.socios}`,
    ])
    expect(clientAttachableNodes().map((node) => node.name)).toEqual([
      CLIENT_FOLDER_NAMES.armazenamento,
      CLIENT_FOLDER_NAMES.fiscal,
      CLIENT_FOLDER_NAMES.contabil,
      CLIENT_FOLDER_NAMES.pessoal,
      CLIENT_FOLDER_NAMES.contratosSociais,
      CLIENT_FOLDER_NAMES.socios,
    ])
  })
})

describe('semeadura da arquitetura no diretório raiz', () => {
  it('cria a árvore completa para cada cliente cadastrado na escolha da raiz', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    createClient(h.context.db, pj('Empresa Beta LTDA', '22233344472000'))

    const report = await h.service.ensureAll()
    expect(report).toMatchObject({ clients: 2, renamed: 0, skipped: 0 })
    expect(report.created).toBe(18)

    for (const segments of clientFolderSegments()) {
      const target = path.join(root, client.name, ...segments)
      const stat = await fs.stat(target)
      expect(stat.isDirectory()).toBe(true)
    }
    expect(h.audits).toContain('files.folders_seeded')
    expect(h.broadcasts.length).toBeGreaterThan(0)
    h.context.close()
  })

  it('é idempotente: segunda chamada não cria nem apaga nada', async () => {
    const h = harness()
    const client = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureAll()
    await fs.writeFile(
      path.join(root, client.name, 'ARMAZENAMENTO', 'contrato.pdf'),
      'conteúdo original',
    )

    const second = await h.service.ensureAll()
    expect(second.created).toBe(0)
    expect(second.alreadyPresent).toBe(9)
    expect(
      readFileSync(path.join(root, client.name, 'ARMAZENAMENTO', 'contrato.pdf'), 'utf8'),
    ).toBe('conteúdo original')
    h.context.close()
  })

  it('popula pastas de sócios e nunca as apaga ao desvincular', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    const { partner } = linkPartner(h.context.db, {
      companyId: company.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })

    const first = await h.service.ensureAll()
    expect(first.created).toBe(10)
    const partnerFolder = path.join(
      root,
      company.name,
      CLIENT_FOLDER_NAMES.documentacaoSocial,
      CLIENT_FOLDER_NAMES.socios,
      'João da Silva',
    )
    expect((await fs.stat(partnerFolder)).isDirectory()).toBe(true)

    unlinkPartner(h.context.db, partner.id)
    // O CPF volta para a listagem principal e ganha sua própria pasta; a
    // pasta antiga dentro da empresa permanece (nunca apagamos sócio).
    const after = await h.service.ensureAll()
    expect(after.created).toBe(9)
    expect((await fs.stat(partnerFolder)).isDirectory()).toBe(true)
    expect((await fs.stat(path.join(root, 'João da Silva'))).isDirectory()).toBe(true)

    const view = await h.service.view(company.id)
    expect(view.folders.filter((folder) => folder.kind === 'partner')).toHaveLength(0)
    h.context.close()
  })

  it('renomeia a pasta quando a razão social muda e mantém os índices', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Antiga LTDA', '11222333000181'))
    await h.service.ensureAll()
    await h.service.attach({
      clientId: company.id,
      relativeDir: `${company.name}\\ARMAZENAMENTO`,
      fileName: 'contrato.pdf',
      bytesBase64: Buffer.from('%PDF-1.4\nconteudo').toString('base64'),
    })

    updateClient(h.context.db, company.id, { name: 'Empresa Nova LTDA' })
    const report = await h.service.ensureAll()
    expect(report.renamed).toBe(1)
    expect(
      (await fs.stat(path.join(root, 'Empresa Nova LTDA', 'ARMAZENAMENTO'))).isDirectory(),
    ).toBe(true)
    await expect(fs.stat(path.join(root, 'Empresa Antiga LTDA'))).rejects.toThrow()
    const tracked = listDocumentFiles(h.context.db, { clientId: company.id }).items
    expect(tracked[0]?.relativePath).toBe('Empresa Nova LTDA\\ARMAZENAMENTO\\contrato.pdf')
    h.context.close()
  })

  it('emite progresso por cliente e um evento final de conclusão', async () => {
    const h = harness()
    createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    createClient(h.context.db, pj('Empresa Beta LTDA', '22233344472000'))
    const events: ClientFoldersProgressEvent[] = []

    await h.service.ensureAll((event) => events.push(event))

    expect(events[0]).toMatchObject({ phase: 'start', current: 0, total: 2 })
    expect(events.filter((event) => event.phase === 'client')).toHaveLength(2)
    expect(events.at(-1)).toMatchObject({ phase: 'done', current: 2, total: 2, created: 18 })
    h.context.close()
  })

  it('devolve a árvore pronta para o explorador sem criar pastas', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureAll()
    const tree = await h.service.tree()

    expect(tree).toHaveLength(1)
    expect(tree[0]).toMatchObject({ clientId: company.id, clientName: company.name })
    expect(tree[0]?.folders).toHaveLength(9)
    h.context.close()
  })

  it('conferencia o novo diretório antes de qualquer gravação', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)

    const other = mkdtempSync(path.join(tmpdir(), 'aurumbit-preview-'))
    try {
      await fs.mkdir(path.join(other, 'Empresa Alfa LTDA', 'ARMAZENAMENTO'), { recursive: true })
      await fs.writeFile(
        path.join(other, 'Empresa Alfa LTDA', 'ARMAZENAMENTO', 'doc.pdf'),
        'original',
      )
      await fs.mkdir(path.join(other, 'OUTRA PASTA'), { recursive: true })
      await fs.mkdir(path.join(other, 'staging'), { recursive: true })
      await fs.mkdir(path.join(other, '.quarantine'), { recursive: true })
      await fs.mkdir(path.join(other, '.robot-templates'), { recursive: true })

      const report = await h.service.preview(other)
      expect(report.valid).toBe(true)
      expect(report.clients[0]).toMatchObject({ status: 'match', foundFolder: 'Empresa Alfa LTDA' })
      expect(report.untracked).toContain('OUTRA PASTA')
      expect(report.untracked).not.toContain('staging')
      expect(report.untracked).not.toContain('.quarantine')
      expect(report.untracked).not.toContain('.robot-templates')
      expect(report.totalFiles).toBe(1)
      // A prévia não grava nada no novo diretório.
      expect(await fs.readdir(other)).toHaveLength(5)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('adota pasta existente pelo nome sem sobrescrever arquivos', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    // Razão social mudou no cadastro, mas o mapeamento ainda aponta ao nome antigo.
    updateClient(h.context.db, company.id, { name: 'Empresa Nova LTDA' })

    const other = mkdtempSync(path.join(tmpdir(), 'aurumbit-adopt-'))
    try {
      await fs.mkdir(path.join(other, 'Empresa Nova LTDA', 'ARMAZENAMENTO'), { recursive: true })
      await fs.writeFile(
        path.join(other, 'Empresa Nova LTDA', 'ARMAZENAMENTO', 'doc.pdf'),
        'original',
      )
      const adopted = await h.service.adoptFromRoot(other)
      expect(adopted).toBe(1)
      h.settings.filesRoot = {
        ...h.settings.filesRoot!,
        path: other,
        canonicalPath: other,
      }
      await h.service.ensureAll()
      expect(
        readFileSync(path.join(other, 'Empresa Nova LTDA', 'ARMAZENAMENTO', 'doc.pdf'), 'utf8'),
      ).toBe('original')
      expect(existsSync(path.join(other, 'Empresa Nova LTDA', 'DEPARTAMENTOS', 'FISCAL'))).toBe(
        true,
      )
      expect(existsSync(path.join(other, 'Empresa Nova LTDA (2)'))).toBe(false)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('não cria pasta na raiz para sócios (PF vinculada)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    const { partner } = linkPartner(h.context.db, {
      companyId: company.id,
      document: '52998224725',
      name: 'Maria Souza',
      consent: true,
    })
    await h.service.ensureAll()
    const report = await h.service.ensureClient(partner.partnerId)
    expect(report.skipped).toBe(1)
    await expect(fs.stat(path.join(root, 'Maria Souza'))).rejects.toThrow()
    h.context.close()
  })
})

describe('anexo manual de documento do cliente', () => {
  it('grava na pasta escolhida, indexa e audita com hash', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const tree = await h.service.view(company.id)
    const destino = tree.folders.find(
      (folder) => folder.relativeToClient === 'DOCUMENTAÇÃO DA EMPRESA\\CONTRATOS SOCIAIS',
    )
    expect(destino).toBeDefined()

    const entry = await h.service.attach({
      clientId: company.id,
      relativeDir: destino!.relativePath,
      fileName: 'contrato social.pdf',
      bytesBase64: Buffer.from('conteúdo do contrato').toString('base64'),
    })

    expect(entry.clientId).toBe(company.id)
    expect(entry.status).toBe('archived')
    expect(entry.autoProtocolEligible).toBe(false)
    expect(entry.relativePath).toBe(
      `${company.name}\\DOCUMENTAÇÃO DA EMPRESA\\CONTRATOS SOCIAIS\\contrato social.pdf`,
    )
    expect(readFileSync(path.join(root, entry.relativePath), 'utf8')).toBe('conteúdo do contrato')
    expect(h.audits).toContain('file.attached')
    h.context.close()
  })

  it('nunca sobrescreve: colisão recebe sufixo (2)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const input = {
      clientId: company.id,
      relativeDir: `${company.name}\\ARMAZENAMENTO`,
      fileName: 'doc.pdf',
      bytesBase64: Buffer.from('%PDF-1.4\nprimeiro').toString('base64'),
    }
    const first = await h.service.attach(input)
    const second = await h.service.attach({
      ...input,
      bytesBase64: Buffer.from('%PDF-1.4\nsegundo').toString('base64'),
    })
    expect(first.storedName).toBe('doc.pdf')
    expect(second.storedName).toBe('doc (2).pdf')
    expect(readFileSync(path.join(root, second.relativePath), 'utf8')).toContain('segundo')
    h.context.close()
  })

  it('rejeita destino fora da árvore semeada e PDF criptografado', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)

    await expect(
      h.service.attach({
        clientId: company.id,
        relativeDir: `${company.name}\\ARMAZENAMENTO\\..\\segredo`,
        fileName: 'x.pdf',
        bytesBase64: Buffer.from('%PDF-1.4').toString('base64'),
      }),
    ).rejects.toThrow()

    await expect(
      h.service.attach({
        clientId: company.id,
        relativeDir: `${company.name}\\ARMAZENAMENTO`,
        fileName: 'x.pdf',
        bytesBase64: Buffer.from('%PDF-1.4\n/Encrypt 1').toString('base64'),
      }),
    ).rejects.toThrow()
    h.context.close()
  })
})

describe('migração de raiz e reescrita de caminhos', () => {
  const nextRoot = () => mkdtempSync(path.join(tmpdir(), 'aurumbit-adopt-next-'))

  it('prévia, adoção e alocação usam a MESMA normalização (P1-4)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Antiga LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    updateClient(h.context.db, company.id, { name: 'Empresa: Alfa LTDA' })
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, 'EMPRESA_ ALFA LTDA'), { recursive: true })
      const preview = await h.service.preview(other)
      expect(preview.clients[0]).toMatchObject({
        status: 'adopt',
        foundFolder: 'EMPRESA_ ALFA LTDA',
      })
      expect(await h.service.adoptFromRoot(other)).toBe(1)
      const mapping = h.context.db
        .select()
        .from(clientFolders)
        .where(eq(clientFolders.clientId, company.id))
        .get()
      expect(mapping).toMatchObject({
        relativePath: 'EMPRESA_ ALFA LTDA',
        sourceName: 'Empresa: Alfa LTDA',
      })
      h.settings.filesRoot = { ...h.settings.filesRoot!, path: other, canonicalPath: other }
      await h.service.ensureAll()
      expect(existsSync(path.join(other, 'EMPRESA_ ALFA LTDA (2)'))).toBe(false)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('nunca atribui a mesma pasta a dois clientes (P1-5)', async () => {
    const h = harness()
    createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    createClient(h.context.db, pj('Empresa Beta LTDA', '22233344472000'))
    await h.service.ensureAll()
    // Estado legado possível: dois mapeamentos gravados no mesmo caminho.
    h.context.db.update(clientFolders).set({ relativePath: 'Compartilhada' }).run()
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, 'Compartilhada'), { recursive: true })
      const plan = await h.service.planAdoption(other)
      const targets = plan.mappings.map((change) => change.to.toUpperCase())
      expect(new Set(targets).size).toBe(targets.length)
      expect(plan.mappings.some((change) => change.to.toUpperCase() !== 'COMPARTILHADA')).toBe(true)
      h.context.db.transaction((tx) =>
        h.service.applyAdoption(tx as unknown as typeof h.context.db, plan),
      )
      const rows = h.context.db.select().from(clientFolders).all()
      const keys = rows.map((row) => row.relativePath.toUpperCase())
      expect(new Set(keys).size).toBe(keys.length)
      expect(rows.some((row) => row.relativePath === 'Compartilhada')).toBe(true)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('aborta a troca quando um documento indexado não existe na nova raiz (P0-2a)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const bytes = Buffer.from('conteudo original')
    const relative = `${company.name}\\ARMAZENAMENTO\\contrato.pdf`
    await fs.mkdir(path.join(root, path.dirname(relative)), { recursive: true })
    await fs.writeFile(path.join(root, relative), bytes)
    createDocumentFile(h.context.db, {
      clientId: company.id,
      relativePath: relative,
      storedName: 'contrato.pdf',
      sha256: sha256Hex(bytes),
      status: 'archived',
    })
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, company.name), { recursive: true })
      const plan = await h.service.planAdoption(other)
      await expect(h.service.verifyRootMigration(other, plan)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      try {
        await h.service.verifyRootMigration(other, plan)
        expect.unreachable()
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        expect(message).toContain('Troca de raiz bloqueada')
        expect(message).not.toContain(other)
        expect(message).not.toContain(root)
      }
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('aborta quando o homônimo na nova raiz tem sha256 divergente', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const relative = `${company.name}\\ARMAZENAMENTO\\contrato.pdf`
    createDocumentFile(h.context.db, {
      clientId: company.id,
      relativePath: relative,
      storedName: 'contrato.pdf',
      sha256: sha256Hex(Buffer.from('original')),
      status: 'archived',
    })
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, path.dirname(relative)), { recursive: true })
      await fs.writeFile(path.join(other, relative), 'adulterado')
      const plan = await h.service.planAdoption(other)
      await expect(h.service.verifyRootMigration(other, plan)).rejects.toThrow(/conteúdo diferente/)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('reescreve document_files, protocol_records e document_jobs na adoção (P0-2b)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const oldFolder = company.name
    const lowerRelative = `${oldFolder.toLowerCase()}\\ARMAZENAMENTO\\contrato.pdf`
    const file = createDocumentFile(h.context.db, {
      clientId: company.id,
      relativePath: lowerRelative,
      storedName: 'contrato.pdf',
      status: 'archived',
    })
    recordProtocol(h.context.db, {
      fileId: file.id,
      clientId: company.id,
      obligationId: null,
      competence: null,
      relativePath: lowerRelative,
      storedName: 'contrato.pdf',
    })
    const job = createJob(h.context.db, {
      idempotencyKey: 'job-migracao-1',
      kind: 'extract',
      clientId: company.id,
      sourcePath: lowerRelative,
      sha256: 'a'.repeat(64),
    })
    updateClient(h.context.db, company.id, { name: 'Empresa Nova LTDA' })
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, 'Empresa Nova LTDA'), { recursive: true })
      const plan = await h.service.planAdoption(other)
      expect(plan.mappings).toEqual([
        expect.objectContaining({ clientId: company.id, from: oldFolder, to: 'Empresa Nova LTDA' }),
      ])
      h.context.db.transaction((tx) =>
        h.service.applyAdoption(tx as unknown as typeof h.context.db, plan),
      )
      const expected = 'Empresa Nova LTDA\\ARMAZENAMENTO\\contrato.pdf'
      expect(
        h.context.db.select().from(documentFiles).where(eq(documentFiles.id, file.id)).get()
          ?.relativePath,
      ).toBe(expected)
      expect(
        h.context.db.select().from(protocolRecords).where(eq(protocolRecords.fileId, file.id)).get()
          ?.relativePath,
      ).toBe(expected)
      expect(
        h.context.db.select().from(documentJobs).where(eq(documentJobs.id, job.id)).get()
          ?.sourcePath,
      ).toBe(expected)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('origem ausente no disco não aborta a semeadura (P1-7)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Nome Antigo LTDA', '11222333000181'))
    h.context.db
      .insert(clientFolders)
      .values({
        clientId: company.id,
        relativePath: 'Pasta Sumida',
        sourceName: 'Nome Antigo LTDA',
        updatedAt: new Date().toISOString(),
      })
      .run()
    updateClient(h.context.db, company.id, { name: 'Nome Novo LTDA' })

    const report = await h.service.ensureClient(company.id)
    expect(report.clients).toBe(1)
    expect(existsSync(path.join(root, 'Pasta Sumida', CLIENT_FOLDER_NAMES.armazenamento))).toBe(
      true,
    )
    const mapping = h.context.db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, company.id))
      .get()
    expect(mapping?.relativePath).toBe('Pasta Sumida')
    h.context.close()
  })

  it('mapping e caminhos voltam atrás quando a transação falha (P1-2)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    await h.service.ensureClient(company.id)
    const oldPath = `${company.name}\\ARMAZENAMENTO\\x.pdf`
    const file = createDocumentFile(h.context.db, {
      clientId: company.id,
      relativePath: oldPath,
      storedName: 'x.pdf',
      status: 'archived',
    })
    updateClient(h.context.db, company.id, { name: 'Empresa Nova LTDA' })
    const other = nextRoot()
    try {
      await fs.mkdir(path.join(other, 'Empresa Nova LTDA'), { recursive: true })
      const plan = await h.service.planAdoption(other)
      expect(plan.mappings).toHaveLength(1)
      expect(() =>
        h.context.db.transaction((tx) => {
          h.service.applyAdoption(tx as unknown as typeof h.context.db, plan)
          throw new Error('boom')
        }),
      ).toThrow('boom')
      expect(
        h.context.db
          .select()
          .from(clientFolders)
          .where(eq(clientFolders.clientId, company.id))
          .get()?.relativePath,
      ).toBe('Empresa Alfa LTDA')
      expect(
        h.context.db.select().from(documentFiles).where(eq(documentFiles.id, file.id)).get()
          ?.relativePath,
      ).toBe(oldPath)
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
    h.context.close()
  })

  it('compensa o rename do disco quando o commit falha (P1-7)', async () => {
    const calls: string[] = []
    await expect(
      renameWithCompensation({
        rename: async () => {
          calls.push('rename')
        },
        renameBack: async () => {
          calls.push('rename-back')
        },
        commit: () => {
          throw new Error('db indisponível')
        },
      }),
    ).rejects.toThrow('db indisponível')
    expect(calls).toEqual(['rename', 'rename-back'])
  })

  it('propaga erro durável quando a compensação também falha (P1-7)', async () => {
    await expect(
      renameWithCompensation({
        rename: async () => undefined,
        renameBack: async () => {
          throw new Error('disco indisponível')
        },
        commit: () => {
          throw new Error('db indisponível')
        },
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('serializa ensureClient concorrente do MESMO cliente entre instâncias (P2)', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa Alfa LTDA', '11222333000181'))
    // Instância separada: o mutex é do MÓDULO/raiz, não da instância.
    const second = createClientFoldersService({
      db: h.context.db,
      getSettings: () => h.settings,
      audit: () => undefined,
      resource: () => 'files:root-1:x',
    })
    const results = await Promise.all([
      h.service.ensureClient(company.id),
      second.ensureClient(company.id),
      h.service.ensureClient(company.id),
    ])
    expect(results.every((report) => report.clients === 1)).toBe(true)
    const mappings = h.context.db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, company.id))
      .all()
    expect(mappings).toHaveLength(1)
    h.context.close()
  })

  it('dois clientes com o mesmo nome sanitizado recebem pastas distintas (P2)', async () => {
    const h = harness()
    const first = createClient(h.context.db, pj('Empresa: Alfa LTDA', '11222333000181'))
    const second = createClient(h.context.db, pj('Empresa? Alfa LTDA', '22233344472000'))
    await Promise.all([h.service.ensureClient(first.id), h.service.ensureClient(second.id)])
    const rows = h.context.db.select().from(clientFolders).all()
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((row) => row.relativePath.toUpperCase())).size).toBe(2)
    h.context.close()
  })

  it('sanitiza a mensagem do evento de progresso error (P3)', () => {
    expect(sanitizeProgressMessage('ENOENT: C:\\Users\\david\\Arquivos\\x.pdf não existe')).toBe(
      'ENOENT: <caminho> não existe',
    )
    expect(sanitizeProgressMessage('falha em \\\\servidor\\share\\x.pdf')).toBe(
      'falha em <caminho>',
    )
    // Espaço faz parte do caminho: não pode sobrar o resto após o 1º espaço.
    expect(sanitizeProgressMessage('EACCES: C:\\Program Files\\App\\x.pdf negado')).toBe(
      'EACCES: <caminho> negado',
    )
    expect(sanitizeProgressMessage('erro "D:\\Minha Pasta\\y.pdf": ENOENT')).toBe(
      'erro "<caminho>": ENOENT',
    )
    expect(sanitizeProgressMessage('x'.repeat(400))).toHaveLength(300)
  })
})
