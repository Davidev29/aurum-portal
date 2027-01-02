import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppSettings } from '../../shared/types'
import { CLIENT_FOLDER_NAMES } from '../../shared/client-folders'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  linkPartner,
  listPartnerClientIds,
  listPartners,
  unlinkPartner,
} from '../../electron/main/db/repositories/client-partners'
import { listDocumentFiles } from '../../electron/main/db/repositories/document-files'
import { clientFolders } from '../../electron/main/db/schema'
import { createClientFoldersService } from '../../electron/main/files/client-folders'

let root: string

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'aurumbit-partner-folders-'))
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
  const service = createClientFoldersService({
    db: context.db,
    getSettings: () => settings,
    audit: (event) => audits.push(event.type),
    resource: (relative) => `files:root-1:${relative}`,
    broadcast: () => undefined,
  })
  return { context, settings, service, audits }
}

function pj(name: string, document: string) {
  return { type: 'PJ' as const, name, document, consent: true }
}
function pf(name: string, document: string) {
  return { type: 'PF' as const, name, document, consent: true }
}

const partnerDir = (companyName: string, partnerName: string) =>
  path.join(
    root,
    companyName,
    CLIENT_FOLDER_NAMES.documentacaoSocial,
    CLIENT_FOLDER_NAMES.socios,
    partnerName,
  )

describe('sócio multiempresa e histórico de desvinculado', () => {
  it('permite o mesmo CPF como sócio de duas empresas', () => {
    const h = harness()
    const a = createClient(h.context.db, pj('Empresa A LTDA', '11222333000181'))
    const b = createClient(h.context.db, pj('Empresa B LTDA', '22233344472000'))
    linkPartner(h.context.db, {
      companyId: a.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    const second = linkPartner(h.context.db, {
      companyId: b.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    expect(second.partner.companyId).toBe(b.id)
    expect(listPartnerClientIds(h.context.db)).toHaveLength(1)
    h.context.close()
  })

  it('desvincular marca sócio desvinculado (nada é apagado) e revincular reativa', () => {
    const h = harness()
    const a = createClient(h.context.db, pj('Empresa A LTDA', '11222333000181'))
    const { partner } = linkPartner(h.context.db, {
      companyId: a.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })

    const unlinked = unlinkPartner(h.context.db, partner.id)
    expect(unlinked.status).toBe('unlinked')
    expect(unlinked.unlinkedAt).toBeTruthy()
    // Fora da lista ativa e da ocultação da listagem principal…
    expect(listPartners(h.context.db, a.id)).toHaveLength(0)
    expect(listPartnerClientIds(h.context.db)).toHaveLength(0)
    // …mas o histórico continua visível com a flag.
    const history = listPartners(h.context.db, a.id, { includeUnlinked: true })
    expect(history).toHaveLength(1)
    expect(history[0]?.status).toBe('unlinked')

    const relinked = linkPartner(h.context.db, {
      companyId: a.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    expect(relinked.partner.status).toBe('active')
    expect(relinked.partner.id).toBe(partner.id)
    h.context.close()
  })
})

describe('migração da pasta do sócio ao vincular', () => {
  it('move a pasta pré-existente com documentos, reescreve índices e não deixa solta', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa A LTDA', '11222333000181'))
    const person = createClient(h.context.db, pf('João da Silva', '52998224725'))
    await h.service.ensureClient(person.id)
    await h.service.attach({
      clientId: person.id,
      relativeDir: `${person.name}\\ARMAZENAMENTO`,
      fileName: 'rg.pdf',
      bytesBase64: Buffer.from('%PDF-1.4\nrg do joao').toString('base64'),
    })

    const { partner } = linkPartner(h.context.db, {
      companyId: company.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    const report = await h.service.migratePartnerFolder(company.id, partner.partnerId)

    expect(report.conflicts).toBe(0)
    expect(report.movedFiles).toBe(1)
    const moved = path.join(partnerDir(company.name, 'João da Silva'), 'ARMAZENAMENTO', 'rg.pdf')
    expect(readFileSync(moved, 'utf8')).toContain('rg do joao')
    expect(existsSync(path.join(root, 'João da Silva'))).toBe(false)
    const tracked = listDocumentFiles(h.context.db, { clientId: person.id }).items
    expect(tracked[0]?.relativePath).toContain('sócios')
    const mapping = h.context.db
      .select()
      .from(clientFolders)
      .where(eq(clientFolders.clientId, person.id))
      .get()
    expect(mapping).toBeUndefined()
    expect(h.audits).toContain('files.partner_folder_migrated')
    h.context.close()
  })

  it('nome idêntico com conteúdo diferente vira conflito pendente, sem mover nem sobrescrever', async () => {
    const h = harness()
    const company = createClient(h.context.db, pj('Empresa A LTDA', '11222333000181'))
    const person = createClient(h.context.db, pf('João da Silva', '52998224725'))
    await h.service.ensureClient(person.id)
    await h.service.attach({
      clientId: person.id,
      relativeDir: `${person.name}\\ARMAZENAMENTO`,
      fileName: 'rg.pdf',
      bytesBase64: Buffer.from('%PDF-1.4\nversao do socio').toString('base64'),
    })
    linkPartner(h.context.db, {
      companyId: company.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    await h.service.ensureClient(company.id)
    // Documento diferente, mesmo caminho relativo, já dentro da pasta do sócio na empresa.
    await fs.mkdir(path.join(partnerDir(company.name, 'João da Silva'), 'ARMAZENAMENTO'), {
      recursive: true,
    })
    await fs.writeFile(
      path.join(partnerDir(company.name, 'João da Silva'), 'ARMAZENAMENTO', 'rg.pdf'),
      '%PDF-1.4\nversao da empresa',
    )

    const { partner } = { partner: listPartners(h.context.db, company.id)[0]! }
    const report = await h.service.migratePartnerFolder(company.id, partner.partnerId)
    expect(report.movedFiles).toBe(0)
    expect(report.conflicts).toBe(1)
    // Nada foi sobrescrito nem movido: operador decide.
    expect(
      readFileSync(
        path.join(partnerDir(company.name, 'João da Silva'), 'ARMAZENAMENTO', 'rg.pdf'),
        'utf8',
      ),
    ).toContain('versao da empresa')
    expect(
      readFileSync(path.join(root, 'João da Silva', 'ARMAZENAMENTO', 'rg.pdf'), 'utf8'),
    ).toContain('versao do socio')

    const conflicts = await h.service.listPartnerFolderConflicts(company.id)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({ fileName: 'rg.pdf', status: 'pending' })

    // Manter os dois: destino ganha sufixo, origem some, trilha registrada.
    const resolved = await h.service.resolvePartnerFolderConflict(conflicts[0]!.id, 'keep-both')
    expect(resolved.status).toBe('resolved')
    const dir = path.join(partnerDir(company.name, 'João da Silva'), 'ARMAZENAMENTO')
    expect(readFileSync(path.join(dir, 'rg.pdf'), 'utf8')).toContain('versao da empresa')
    expect(readFileSync(path.join(dir, 'rg (2).pdf'), 'utf8')).toContain('versao do socio')
    expect(existsSync(path.join(root, 'João da Silva'))).toBe(false)
    expect(h.audits).toContain('files.partner_folder_conflict_resolved')
    h.context.close()
  })
})

describe('worker de espelhamento entre empresas', () => {
  it('propaga documento do sócio para a outra empresa e é idempotente', async () => {
    const h = harness()
    const a = createClient(h.context.db, pj('Empresa A LTDA', '11222333000181'))
    const b = createClient(h.context.db, pj('Empresa B LTDA', '22233344472000'))
    linkPartner(h.context.db, {
      companyId: a.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    linkPartner(h.context.db, {
      companyId: b.id,
      document: '52998224725',
      name: 'João da Silva',
      consent: true,
    })
    await h.service.ensureAll()
    await fs.writeFile(
      path.join(partnerDir(a.name, 'João da Silva'), 'cnh.pdf'),
      '%PDF-1.4\ncnh do joao',
    )

    const first = await h.service.mirrorPartnerFolders()
    expect(first.copied).toBe(1)
    expect(
      readFileSync(path.join(partnerDir(b.name, 'João da Silva'), 'cnh.pdf'), 'utf8'),
    ).toContain('cnh do joao')

    const second = await h.service.mirrorPartnerFolders()
    expect(second.copied).toBe(0)

    // Mesmo nome, conteúdo novo em A: espelhamento simétrico — cada empresa
    // termina com as duas versões, sem sobrescrever nenhuma.
    await fs.writeFile(
      path.join(partnerDir(a.name, 'João da Silva'), 'cnh.pdf'),
      '%PDF-1.4\ncnh nova',
    )
    const third = await h.service.mirrorPartnerFolders()
    expect(third.copied).toBe(2)
    expect(
      readFileSync(path.join(partnerDir(b.name, 'João da Silva'), 'cnh.pdf'), 'utf8'),
    ).toContain('cnh do joao')
    expect(
      readFileSync(path.join(partnerDir(b.name, 'João da Silva'), 'cnh (2).pdf'), 'utf8'),
    ).toContain('cnh nova')
    expect(
      readFileSync(path.join(partnerDir(a.name, 'João da Silva'), 'cnh (2).pdf'), 'utf8'),
    ).toContain('cnh do joao')
    const fourth = await h.service.mirrorPartnerFolders()
    expect(fourth.copied).toBe(0)
    h.context.close()
  })
})
