import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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
import { listDocumentFiles } from '../../electron/main/db/repositories/document-files'
import { createClientFoldersService } from '../../electron/main/files/client-folders'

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
