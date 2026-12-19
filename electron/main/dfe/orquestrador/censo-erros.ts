import { createHash } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { get, registrar } from '../repositories/dfe-erro-censo'
import { sanitizarTexto } from './sanitizar'

/**
 * Fingerprint determinístico do censo de erros.
 *
 * A normalização acontece ANTES do hash: ids, tempos, query string, documentos
 * e tokens variam a cada ocorrência e não podem separar o mesmo erro em várias
 * linhas do censo. O corpo normalizado é resumido e combinado com os campos
 * estruturais (lane, endpoint, HTTP e cStat). Mesma causa ⇒ mesmo fingerprint.
 */

export interface FingerprintInput {
  lane: string
  endpoint?: string | null
  httpStatus?: number | null
  cstat?: string | null
  corpo?: string | null
}

export interface FingerprintCampos {
  lane: string
  endpoint: string | null
  httpStatus: number | null
  cstat: string | null
  hashCorpo: string | null
}

export interface Fingerprint {
  fingerprint: string
  campos: FingerprintCampos
}

const TAMANHO_HASH = 16

/** SHA-256 curto o bastante para caber numa coluna e longo o bastante para agrupar. */
function hashCurto(texto: string): string {
  return createHash('sha256').update(texto, 'utf8').digest('hex').slice(0, TAMANHO_HASH)
}

function semQuery(endpoint: string): string {
  const cortes = [endpoint.indexOf('?'), endpoint.indexOf('#')].filter((posicao) => posicao >= 0)
  if (cortes.length === 0) return endpoint
  return endpoint.slice(0, Math.min(...cortes))
}

/**
 * Normaliza o texto antes do hash: query string, blocos PEM, timestamps, UUIDs,
 * documentos (44/14/11 dígitos, crus ou formatados), hashes hex longos e
 * números longos variáveis viram marcadores estáveis.
 */
function normalizarTexto(bruto: string): string {
  return (
    bruto
      .normalize('NFC')
      // Query string de URL absoluta.
      .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s"'<>?#]+)\?[^\s"'<>#]*/gi, '$1')
      // Query string de caminho relativo.
      .replace(/(\/[A-Za-z0-9._~\-/]+)\?[A-Za-z0-9_=&%.,+-]+/g, '$1')
      // Blocos PEM inteiros.
      .replace(/-----BEGIN [^-\r\n]+-----[\s\S]*?-----END [^-\r\n]+-----/g, '[pem]')
      // Timestamp ISO completo e data isolada.
      .replace(
        /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
        '[tempo]',
      )
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, '[data]')
      // UUID.
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[uuid]')
      // Chave de acesso formatada em grupos de 4.
      .replace(/\b(?:\d{4}[\s.]?){10}\d{4}\b/g, '[chave]')
      // CNPJ e CPF formatados.
      .replace(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[cnpj]')
      .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[cpf]')
      // Documentos crus.
      .replace(/\b\d{44}\b/g, '[chave]')
      .replace(/\b\d{14}\b/g, '[cnpj]')
      .replace(/\b\d{11}\b/g, '[cpf]')
      // Hashes hex longos.
      .replace(/\b[0-9a-f]{16,}\b/gi, '[hash]')
      // Números longos variáveis (NSU, protocolo, id numérico).
      .replace(/\b\d{6,}\b/g, '[n]')
      // Espaço em branco não separa fingerprint.
      .replace(/\s+/g, ' ')
      .trim()
  )
}

/** Calcula o fingerprint estável e os campos estruturais que o compõem. */
export function normalizarFingerprint(input: FingerprintInput): Fingerprint {
  const lane = String(input.lane ?? '').trim()
  const endpoint =
    input.endpoint == null ? null : normalizarTexto(semQuery(String(input.endpoint))) || null
  const httpStatus =
    typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)
      ? input.httpStatus
      : null
  const cstatBruto = input.cstat == null ? '' : String(input.cstat).trim()
  const cstat = cstatBruto === '' ? null : cstatBruto
  const corpo = input.corpo == null ? null : normalizarTexto(String(input.corpo))
  const hashCorpo = corpo === null ? null : hashCurto(corpo)
  const fingerprint = hashCurto(JSON.stringify([lane, endpoint, httpStatus, cstat, hashCorpo]))
  return { fingerprint, campos: { lane, endpoint, httpStatus, cstat, hashCorpo } }
}

/**
 * Registra um erro desconhecido no censo (agrupando por fingerprint) e devolve
 * o fingerprint. O exemplo é sanitizado antes de tocar o banco.
 */
export function registrarDesconhecido(
  db: AppDatabase,
  input: FingerprintInput & { classe: string; exemplo?: string | null; agoraIso: string },
): string {
  const { fingerprint, campos } = normalizarFingerprint(input)
  registrar(db, {
    fingerprint,
    lane: campos.lane,
    endpoint: campos.endpoint,
    httpStatus: campos.httpStatus,
    cstat: campos.cstat,
    classe: input.classe,
    exemplo: input.exemplo == null ? null : sanitizarTexto(String(input.exemplo)),
    agoraIso: input.agoraIso,
  })
  return fingerprint
}

/** O fingerprint ainda está sem triagem? A política estaciona o caso enquanto sim. */
export function censoAbertoParaCaso(db: AppDatabase, fingerprint: string): boolean {
  return get(db, fingerprint)?.status === 'novo'
}
