import path from 'node:path'
import {
  assertSafeRelativePath,
  sanitizeFileName,
  formatCompetenceFolder,
  writeUniqueFile,
  type UniqueWriteResult,
} from '../../files/storage'
import { CLIENT_FOLDER_NAMES } from '../../../../shared/client-folders'

export type NfseDirecao = 'entradas' | 'saidas'

export const NFSE_DIRECAO_FOLDER: Record<NfseDirecao, string> = {
  entradas: 'ENTRADA',
  saidas: 'SAIDA',
} as const

/** Rótulo de exibição (com acento) — o disco usa `NFSE_DIRECAO_FOLDER` (ASCII-safe). */
export const NFSE_DIRECAO_LABEL: Record<NfseDirecao, string> = {
  entradas: 'Entradas',
  saidas: 'Saídas',
} as const

export interface CanonicalNfsePathInput {
  clientFolder: string
  competencia: string // YYYY-MM
  numero: number | string
  extension: string
  /**
   * Direção fiscal do documento.
   * - `saidas`: NFS-e prestadas/emitidas pelo cliente (emissor).
   * - `entradas`: NFS-e tomadas/recebidas onde o cliente é tomador.
   * Default `saidas` por compatibilidade com o acervo legado
   * (`NFS-e/ANO/COMPETENCIA/...` sem segmento de direção).
   */
  direcao?: NfseDirecao
}

export function buildNfseRelativePath(input: CanonicalNfsePathInput): string {
  const client = sanitizeFileName(input.clientFolder)
  const year = input.competencia.slice(0, 4)
  const competence = formatCompetenceFolder(input.competencia) ?? input.competencia
  const direcao: NfseDirecao = input.direcao ?? 'saidas'
  const segmento = NFSE_DIRECAO_FOLDER[direcao]
  const fileName = sanitizeFileName(
    `NFS-E N° ${input.numero}.${input.extension.replace(/^\./, '')}`,
  )
  return assertSafeRelativePath(
    `${client}\\${CLIENT_FOLDER_NAMES.departamentos}\\FISCAL\\NFS-e\\${year}\\${competence}\\${segmento}\\${fileName}`,
  )
}

/**
 * Detecta a direção a partir de um `relativePath` do acervo.
 * Retorna `null` para o layout legado (sem `ENTRADA/`/`SAIDA/` nem `Entradas/`/`Saidas/`).
 */
export function parseNfseDirecaoFromPath(
  relativePath: string | null | undefined,
): NfseDirecao | null {
  if (!relativePath) return null
  const normalized = relativePath.replace(/\//g, '\\').toLowerCase()
  if (normalized.includes('\\entrada\\') || normalized.includes('\\entradas\\')) return 'entradas'
  if (
    normalized.includes('\\saida\\') ||
    normalized.includes('\\saidas\\') ||
    normalized.includes('\\saída\\') ||
    normalized.includes('\\saídas\\')
  )
    return 'saidas'
  return null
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
