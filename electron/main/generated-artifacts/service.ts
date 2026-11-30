import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AppSettings, GeneratedArtifact } from '../../../shared/types'
import { generateTrackingCode } from '../../../shared/letterhead'
import type { AppDatabase } from '../db/database'
import { insertGeneratedArtifact } from '../db/repositories/generated-artifacts'
import { sanitizeFileName, sha256Hex, withCollisionSuffix, writeUniqueFile } from '../files/storage'
import { AppError } from '../errors'

/** Pasta dentro da raiz do módulo Arquivos onde as saídas ficam. */
export const GENERATED_DIR = '_gerados'

export interface GeneratedArtifactDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  /** Diretório local usado quando o módulo Arquivos não está configurado. */
  fallbackDir: string
  onAudit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata: Record<string, unknown>,
  ) => void
  now?: () => Date
}

export interface RegisterGeneratedInput {
  kind: 'pdf' | 'csv' | 'json'
  title: string
  fileName: string
  bytes: Buffer
  trackingCode?: string | null
  clientId?: string | null
  source: string
}

interface StoredCopy {
  relativePath: string
  fileName: string
  storage: 'files' | 'local'
}

async function writeToFallback(dir: string, fileName: string, bytes: Buffer): Promise<StoredCopy> {
  await fs.mkdir(dir, { recursive: true })
  const base = sanitizeFileName(fileName)
  for (let occurrence = 1; occurrence <= 1000; occurrence += 1) {
    const storedName = withCollisionSuffix(base, occurrence)
    let handle
    try {
      handle = await fs.open(path.join(dir, storedName), 'wx')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    return { relativePath: storedName, fileName: storedName, storage: 'local' }
  }
  throw new AppError('CONFLICT', 'Não foi possível alocar nome único para a saída gerada')
}

/**
 * Grava uma cópia da saída gerada e registra os metadados no banco.
 *
 * O destino preferencial é a raiz do módulo Arquivos (`_gerados/`), com o mesmo
 * esquema de escrita única do módulo. Se o módulo estiver desligado ou sem raiz
 * configurada, a cópia vai para um diretório local do aplicativo — o
 * rastreamento nunca depende da configuração opcional do módulo.
 */
export async function registerGeneratedArtifact(
  deps: GeneratedArtifactDeps,
  input: RegisterGeneratedInput,
): Promise<GeneratedArtifact> {
  if (input.bytes.length === 0) throw new AppError('VALIDATION', 'Saída vazia')
  const now = (deps.now ?? (() => new Date()))().toISOString()
  const trackingCode = input.trackingCode?.trim() || generateTrackingCode(new Date(now))
  const settings = deps.getSettings()
  const root = settings.filesRoot
  let stored: StoredCopy

  if (settings.filesModuleEnabled && root?.path) {
    const written = await writeUniqueFile(root.path, GENERATED_DIR, input.fileName, input.bytes)
    stored = {
      relativePath: written.relativePath,
      fileName: written.storedName,
      storage: 'files',
    }
  } else {
    stored = await writeToFallback(deps.fallbackDir, input.fileName, input.bytes)
  }

  const artifact = insertGeneratedArtifact(deps.db, {
    trackingCode,
    kind: input.kind,
    title: input.title,
    fileName: stored.fileName,
    relativePath: stored.relativePath,
    storage: stored.storage,
    sha256: sha256Hex(input.bytes),
    sizeBytes: input.bytes.length,
    clientId: input.clientId ?? null,
    source: input.source,
    createdAt: now,
  })

  deps.onAudit?.('artifact.generated', 'artifact', artifact.id, {
    trackingCode: artifact.trackingCode,
    kind: artifact.kind,
    title: artifact.title,
    sizeBytes: artifact.sizeBytes,
    source: artifact.source,
    storage: artifact.storage,
  })
  return artifact
}

/** Caminho absoluto somente no processo principal — nunca cruza o IPC. */
export function resolveArtifactPath(
  artifact: GeneratedArtifact,
  settings: AppSettings,
  fallbackDir: string,
): string {
  if (artifact.storage === 'files') {
    const root = settings.filesRoot
    if (!root?.path) throw new AppError('UNAVAILABLE', 'Raiz dos arquivos não configurada')
    return path.join(root.path, artifact.relativePath)
  }
  return path.join(fallbackDir, artifact.relativePath)
}
