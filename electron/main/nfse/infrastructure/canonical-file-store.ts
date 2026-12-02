import path from 'node:path'
import {
  assertSafeRelativePath,
  sanitizeFileName,
  formatCompetenceFolder,
  writeUniqueFile,
  type UniqueWriteResult,
} from '../../files/storage'
import { CLIENT_FOLDER_NAMES } from '../../../../shared/client-folders'

export interface CanonicalNfsePathInput {
  clientFolder: string
  competencia: string // YYYY-MM
  numero: number | string
  extension: string
}

export function buildNfseRelativePath(input: CanonicalNfsePathInput): string {
  const client = sanitizeFileName(input.clientFolder)
  const year = input.competencia.slice(0, 4)
  const competence = formatCompetenceFolder(input.competencia) ?? input.competencia
  const fileName = sanitizeFileName(
    `NFS-E N° ${input.numero}.${input.extension.replace(/^\./, '')}`,
  )
  return assertSafeRelativePath(
    `${client}\\${CLIENT_FOLDER_NAMES.departamentos}\\FISCAL\\NFS-e\\${year}\\${competence}\\${fileName}`,
  )
}

export async function storeCanonicalFile(
  root: string,
  relativePath: string,
  data: Buffer,
): Promise<UniqueWriteResult> {
  const safe = assertSafeRelativePath(relativePath)
  const dir = path.win32.dirname(safe)
  const baseName = path.win32.basename(safe)
  return writeUniqueFile(root, dir === '.' ? '' : dir, baseName, data)
}
