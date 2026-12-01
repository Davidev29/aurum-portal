import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  persistTemplateSource,
  removeTemplateSource,
  resolveTemplateSource,
} from '../../electron/main/files/template-source'

const temporaryRoots: string[] = []

async function setupRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aurumbit-template-source-'))
  temporaryRoots.push(root)
  await fs.mkdir(path.join(root, 'staging'), { recursive: true })
  return root
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  )
})

describe('persistência visual dos moldes', () => {
  it('copia o documento para a pasta oculta e remove apenas o source do molde', async () => {
    const root = await setupRoot()
    const templateId = 'c0ffee00-0000-4000-8000-000000000001'
    const bytes = Buffer.from('%PDF-1.4\nsource visual de teste')
    await fs.writeFile(path.join(root, 'staging', 'certidao-iss.pdf'), bytes)

    const saved = await persistTemplateSource(
      root,
      templateId,
      'staging\\certidao-iss.pdf',
      1024 * 1024,
    )
    expect(saved.fileName).toBe('certidao-iss.pdf')
    expect(saved.relativePath.startsWith(`.robot-templates\\${templateId}\\source-`)).toBe(true)
    expect(path.isAbsolute(saved.relativePath)).toBe(false)

    const absolute = await resolveTemplateSource(root, templateId, saved.relativePath)
    expect(await fs.readFile(absolute)).toEqual(bytes)
    await removeTemplateSource(root, templateId, saved.relativePath)
    await expect(fs.stat(absolute)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('não resolve source fora da pasta interna do molde', async () => {
    const root = await setupRoot()
    await expect(
      resolveTemplateSource(root, 'c0ffee00-0000-4000-8000-000000000001', 'clients\\source.pdf'),
    ).rejects.toMatchObject({ code: 'VALIDATION' })
  })
})
