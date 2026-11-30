import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createDatabase } from '../../electron/main/db/database'
import {
  getGeneratedArtifact,
  listGeneratedArtifacts,
} from '../../electron/main/db/repositories/generated-artifacts'
import {
  registerGeneratedArtifact,
  resolveArtifactPath,
  type GeneratedArtifactDeps,
} from '../../electron/main/generated-artifacts/service'
import { isValidTrackingCode } from '../../shared/letterhead'
import { DEFAULT_SETTINGS } from '../../shared/settings'
import type { AppSettings } from '../../shared/types'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = path.join(os.tmpdir(), `aurumbit-artifacts-${randomUUID()}`)
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

function depsFor(settings: AppSettings): GeneratedArtifactDeps & { fallbackDir: string } {
  return {
    db: createDatabase(':memory:').db,
    getSettings: () => settings,
    fallbackDir: makeTempDir(),
  }
}

const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8')

describe('saídas geradas rastreáveis', () => {
  it('grava no módulo Arquivos, gera código PV válido e registra metadados', async () => {
    const root = makeTempDir()
    const deps = depsFor({
      ...DEFAULT_SETTINGS,
      filesModuleEnabled: true,
      filesRoot: {
        path: root,
        canonicalPath: root,
        rootId: 'test-root',
        validatedAt: new Date().toISOString(),
      },
    })

    const artifact = await registerGeneratedArtifact(deps, {
      kind: 'pdf',
      title: 'Relatorio de Clientes',
      fileName: `relatorio-clientes-${artifactCode()}.pdf`,
      bytes: pdfBytes,
      source: 'reports:savePdf',
    })

    expect(isValidTrackingCode(artifact.trackingCode)).toBe(true)
    expect(artifact.storage).toBe('files')
    expect(artifact.relativePath).toMatch(/^_gerados\\.+\.pdf$/)
    expect(artifact.sizeBytes).toBe(pdfBytes.length)
    expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
    const written = await fs.readFile(path.join(root, artifact.relativePath))
    expect(written.equals(pdfBytes)).toBe(true)
    expect(getGeneratedArtifact(deps.db, artifact.id)?.trackingCode).toBe(artifact.trackingCode)
  })

  it('usa diretório local quando o módulo Arquivos está desligado', async () => {
    const deps = depsFor({ ...DEFAULT_SETTINGS, filesModuleEnabled: false, filesRoot: null })
    const artifact = await registerGeneratedArtifact(deps, {
      kind: 'csv',
      title: 'Listagem de Clientes',
      fileName: 'clientes.csv',
      bytes: Buffer.from('Nome,Documento\nFulano,52998224725\n', 'utf8'),
      source: 'clients:exportCsv',
    })
    expect(artifact.storage).toBe('local')
    expect(artifact.kind).toBe('csv')
    const written = await fs.readFile(path.join(deps.fallbackDir, artifact.relativePath))
    expect(written.length).toBe(artifact.sizeBytes)
  })

  it('busca por código PV (cheio ou trecho), título e tipo, com paginação', async () => {
    const root = makeTempDir()
    const deps = depsFor({
      ...DEFAULT_SETTINGS,
      filesModuleEnabled: true,
      filesRoot: {
        path: root,
        canonicalPath: root,
        rootId: 'test-root',
        validatedAt: new Date().toISOString(),
      },
    })
    const codes = ['PV-202611-ABCDEFGH-00', 'PV-202611-23456789-00']
    await registerGeneratedArtifact(deps, {
      kind: 'pdf',
      title: 'Relatorio de Auditoria',
      fileName: 'auditoria.pdf',
      bytes: pdfBytes,
      trackingCode: codes[0]!,
      source: 'reports:savePdf',
    })
    await registerGeneratedArtifact(deps, {
      kind: 'csv',
      title: 'Listagem de Clientes',
      fileName: 'clientes.csv',
      bytes: Buffer.from('a,b\n1,2\n', 'utf8'),
      trackingCode: codes[1]!,
      source: 'clients:exportCsv',
    })

    expect(listGeneratedArtifacts(deps.db, { search: codes[0]!.toLowerCase() }).items).toHaveLength(
      1,
    )
    expect(listGeneratedArtifacts(deps.db, { search: 'abcde' }).items).toHaveLength(1)
    expect(listGeneratedArtifacts(deps.db, { search: 'CLIENTES' }).items).toHaveLength(1)
    expect(listGeneratedArtifacts(deps.db, { kind: 'pdf' }).total).toBe(1)
    expect(listGeneratedArtifacts(deps.db, { kind: 'csv' }).total).toBe(1)
    const page = listGeneratedArtifacts(deps.db, { limit: 1, offset: 1 })
    expect(page.total).toBe(2)
    expect(page.items).toHaveLength(1)
  })

  it('resolve o caminho somente dentro da raiz configurada', async () => {
    const root = makeTempDir()
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      filesModuleEnabled: true,
      filesRoot: {
        path: root,
        canonicalPath: root,
        rootId: 'test-root',
        validatedAt: new Date().toISOString(),
      },
    }
    const deps = depsFor(settings)
    const artifact = await registerGeneratedArtifact(deps, {
      kind: 'json',
      title: 'Listagem JSON',
      fileName: 'auditoria.json',
      bytes: Buffer.from('{}', 'utf8'),
      source: 'audit:export',
    })
    expect(resolveArtifactPath(artifact, settings, deps.fallbackDir)).toBe(
      path.join(root, artifact.relativePath),
    )
  })
})

function artifactCode(): string {
  // Nome de arquivo de teste (o código real é gerado pelo serviço).
  return 'PV-202611-ABCDEFGH-00'
}
