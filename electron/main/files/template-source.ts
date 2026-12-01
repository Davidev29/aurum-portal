import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '../errors'
import {
  assertNotEncrypted,
  detectMagic,
  type SupportedMagic,
} from '../documents/extract-worker-client'
import {
  assertSafeRelativePath,
  resolveContainedPath,
  resolveVerified,
  sanitizeFileName,
  sha256Hex,
  writeUniqueFile,
} from './storage'

const execFileAsync = promisify(execFile)
const HIDDEN_TEMPLATE_ROOT = '.robot-templates'

function assertTemplateId(templateId: string): void {
  if (!/^[\da-f-]{36}$/i.test(templateId)) {
    throw new AppError('VALIDATION', 'Identificador de molde inválido')
  }
}

function extensionForMagic(magic: SupportedMagic): string {
  switch (magic) {
    case 'pdf':
      return 'pdf'
    case 'png':
      return 'png'
    case 'jpeg':
      return 'jpg'
    case 'tiff':
      return 'tiff'
  }
}

async function setHidden(targetPath: string): Promise<void> {
  if (process.platform !== 'win32') return
  const systemRoot = process.env.SystemRoot || 'C:\\Windows'
  const attrib = path.win32.join(systemRoot, 'System32', 'attrib.exe')
  try {
    await execFileAsync(attrib, ['+H', targetPath], { windowsHide: true })
  } catch {
    throw new AppError('UNAVAILABLE', 'Não foi possível ocultar a pasta interna dos moldes.')
  }
}

export interface PersistedTemplateSource {
  relativePath: string
  fileName: string
}

/** Copia a amostra para a pasta oculta e contida no files root. */
export async function persistTemplateSource(
  root: string,
  templateId: string,
  stagingPath: string,
  maxBytes: number,
): Promise<PersistedTemplateSource> {
  assertTemplateId(templateId)
  const source = await resolveVerified(root, assertSafeRelativePath(stagingPath))
  const info = await fs.stat(source)
  if (!info.isFile() || info.size === 0) {
    throw new AppError('VALIDATION', 'Documento-modelo ausente ou vazio')
  }
  if (info.size > maxBytes) {
    throw new AppError('VALIDATION', 'Documento-modelo excede o limite configurado')
  }

  const bytes = await fs.readFile(source)
  try {
    const magic = detectMagic(bytes)
    assertNotEncrypted(bytes)
    const sourceHash = sha256Hex(bytes)
    const hiddenRoot = assertSafeRelativePath(HIDDEN_TEMPLATE_ROOT)
    const relativeDirectory = assertSafeRelativePath(`${HIDDEN_TEMPLATE_ROOT}\\${templateId}`)
    await fs.mkdir(resolveContainedPath(root, relativeDirectory), { recursive: true })
    await setHidden(resolveContainedPath(root, hiddenRoot))
    await setHidden(resolveContainedPath(root, relativeDirectory))

    const written = await writeUniqueFile(
      root,
      relativeDirectory,
      `source-${sourceHash}.${extensionForMagic(magic)}`,
      bytes,
      { maxBytes },
    )
    await setHidden(written.absolutePath)
    return {
      relativePath: written.relativePath,
      fileName: sanitizeFileName(path.win32.basename(stagingPath)),
    }
  } finally {
    bytes.fill(0)
  }
}

/** Resolve sempre revalida containment/reparse points e o diretório do molde. */
export async function resolveTemplateSource(
  root: string,
  templateId: string,
  relativePath: string,
): Promise<string> {
  assertTemplateId(templateId)
  const safe = assertSafeRelativePath(relativePath)
  const prefix = `${HIDDEN_TEMPLATE_ROOT}\\${templateId}\\`.toLowerCase()
  if (!safe.toLowerCase().startsWith(prefix)) {
    throw new AppError('VALIDATION', 'Source visual fora da pasta interna do molde')
  }
  return resolveVerified(root, safe)
}

export async function removeTemplateSource(
  root: string,
  templateId: string,
  relativePath: string,
): Promise<void> {
  const source = await resolveTemplateSource(root, templateId, relativePath)
  await fs.unlink(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  await fs.rmdir(path.win32.dirname(source)).catch(() => undefined)
}

export function mimeForTemplateSource(relativePath: string): string {
  const extension = path.win32.extname(relativePath).toLowerCase()
  if (extension === '.pdf') return 'application/pdf'
  if (extension === '.png') return 'image/png'
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
  if (extension === '.tiff' || extension === '.tif') return 'image/tiff'
  return 'application/octet-stream'
}
