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
  // Mesmo padrão do DF-e: EMPRESA\DEPARTAMENTOS\DEPARTAMENTO FISCAL\NOTAS
  // FISCAIS\NFS-e\<ENTRADA|SAIDA>\<AAAA>\<MM.AAAA>\<arquivo pelo número>.
  return assertSafeRelativePath(
    `${client}\\${CLIENT_FOLDER_NAMES.departamentos}\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NFS-e\\${segmento}\\${year}\\${competence}\\${fileName}`,
  )
}

export interface CanonicalNfseEventoPathInput {
  clientFolder: string
  competencia: string // YYYY-MM
  chaveNfse: string
  tpEvento?: string | null
  sequencia?: string | null
  /** Direção da nota-pai; sem nota conhecida, Entrada (conservador). */
  direcao?: NfseDirecao
}

/**
 * Caminho do XML de EVENTO no acervo. Fica em `EVENTOS/` dentro do segmento
 * de direção da nota-pai e nunca usa o nome `NFS-E N° ...` (evento não é nota).
 */
export function buildNfseEventoRelativePath(input: CanonicalNfseEventoPathInput): string {
  const client = sanitizeFileName(input.clientFolder)
  const year = input.competencia.slice(0, 4)
  const competence = formatCompetenceFolder(input.competencia) ?? input.competencia
  const direcao: NfseDirecao = input.direcao ?? 'entradas'
  const tipo = (input.tpEvento ?? 'evento').replace(/[^\w-]/g, '').slice(0, 10)
  const sequencia = (input.sequencia ?? '000').replace(/[^\w-]/g, '').slice(0, 5)
  const fileName = sanitizeFileName(`EVENTO ${tipo} ${sequencia} - ${input.chaveNfse}.xml`)
  return assertSafeRelativePath(
    `${client}\\${CLIENT_FOLDER_NAMES.departamentos}\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NFS-e\\${NFSE_DIRECAO_FOLDER[direcao]}\\${year}\\${competence}\\EVENTOS\\${fileName}`,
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
