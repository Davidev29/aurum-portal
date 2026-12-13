import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { emitenteCnpjFromChave, parseProcNFe, parseResNFe, type DfeResumo } from './dfe-parser'
import { isCompleteDfeXml, saveRawXml } from './dfe-storage'
import { generateDfePdf, pdfLayoutIsCurrent, DFE_PDF_LAYOUT_PRODUCER } from './dfe-pdf'

/**
 * Protocolo main ↔ worker do sweep DF-e (Fase 2, `worker_threads`).
 *
 * Fronteira de segurança: o worker recebe apenas caminhos absolutos já
 * resolvidos/contidos pelo processo principal e DTOs serializáveis do
 * documento. Nunca recebe master key, PFX/senha, handle de banco ou tokens.
 * O main continua dono de SQLite, rede/SEFAZ, cofre, auditoria e IPC.
 *
 * Este módulo também concentra a fase local pura de disco+CPU
 * (`verifyDfeItemLocally` / `renderDfePdfLocally`) usada pelo entry do
 * worker E pelo caminho inline de fallback/shadow no main — uma única
 * implementação, sem importar `dfe-integrity-worker.ts` (evita ciclo:
 * integrity → protocol/client; worker → protocol).
 */

// ---------------------------------------------------------------------------
// DTOs de entrada (main → worker)
// ---------------------------------------------------------------------------

/**
 * Snapshot serializável do documento para o processor local (render de PDF)
 * e para a reconstrução canônica. É o espelho dos campos persistidos de
 * `dfe_documents` relevantes ao desenho; nenhum segredo é incluído.
 */
export interface DfeVerifyDocumentSnapshot {
  id: string
  companyId: string
  chaveAcesso: string
  modelo: string | null
  tipo?: string | null
  nsu?: string | null
  status: string | null
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  tomadorCnpj: string | null
  tomadorNome: string | null
  cfop: string | null
  numero: string | null
  serie: string | null
  valorTotal: string | null
  dataEmissao: string | null
  xmlPath: string | null
  xmlHash: string | null
  rawResumoJson: string | null
  remetenteCnpj?: string | null
  remetenteNome?: string | null
  expedidorCnpj?: string | null
  expedidorNome?: string | null
  recebedorCnpj?: string | null
  recebedorNome?: string | null
  consultaCnpj?: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

/**
 * Minimização da fronteira: projeta explicitamente só os campos que o
 * processor/render consomem (sem `searchBlob`/índices de listagem nem
 * campos futuros por acidente — sem index signature aberta).
 */
export function pickDfeVerifyDocumentSnapshot(
  row: Record<string, unknown>,
): DfeVerifyDocumentSnapshot {
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
  return {
    id: str(row.id) ?? '',
    companyId: str(row.companyId) ?? '',
    chaveAcesso: str(row.chaveAcesso) ?? '',
    modelo: str(row.modelo),
    tipo: str(row.tipo),
    nsu: str(row.nsu),
    status: str(row.status),
    emitenteCnpj: str(row.emitenteCnpj),
    emitenteNome: str(row.emitenteNome),
    destinatarioCnpj: str(row.destinatarioCnpj),
    destinatarioNome: str(row.destinatarioNome),
    tomadorCnpj: str(row.tomadorCnpj),
    tomadorNome: str(row.tomadorNome),
    cfop: str(row.cfop),
    numero: str(row.numero),
    serie: str(row.serie),
    valorTotal: str(row.valorTotal),
    dataEmissao: str(row.dataEmissao),
    xmlPath: str(row.xmlPath),
    xmlHash: str(row.xmlHash),
    rawResumoJson: str(row.rawResumoJson),
    remetenteCnpj: str(row.remetenteCnpj),
    remetenteNome: str(row.remetenteNome),
    expedidorCnpj: str(row.expedidorCnpj),
    expedidorNome: str(row.expedidorNome),
    recebedorCnpj: str(row.recebedorCnpj),
    recebedorNome: str(row.recebedorNome),
    consultaCnpj: str(row.consultaCnpj),
    createdAt: str(row.createdAt),
    updatedAt: str(row.updatedAt),
  }
}

/** Entrada mínima (pura) para reconstruir um `<resNFe>` canônico. */
export interface DfeCanonicalResNFeInput {
  chaveAcesso: string
  emitenteCnpj?: string | null
  emitenteNome?: string | null
  valorTotal?: string | null
  dataEmissao?: string | null
  status?: string | null
  rawResumoJson?: string | null
}

/**
 * Item de verificação (lote A). Todos os caminhos absolutos são calculados
 * no main com os helpers atuais (`resolveClientFolder`/`buildDfeSubDir`/
 * `buildDfeFileName`) — o worker não monta estrutura de pastas por conta
 * própria, apenas executa o fs nos caminhos recebidos.
 */
export interface DfeVerifyJobItem {
  /** Id do documento (`dfe_documents.id`) — chave de correlação na ordem. */
  id: string
  rootPath: string
  chaveAcesso: string
  /** Caminho absoluto do XML gravado (ou canônico quando `xmlPath` é nulo). */
  xmlPathAbsoluto: string
  /** Alias EN de `xmlPathAbsoluto` (compatibilidade de chamadores). */
  xmlPathAbsolute?: string
  /** Caminho absoluto canônico `dfe/<companyId>/<chave>.xml` (fallback de leitura/deslink). */
  fallbackAbsoluto?: string | null
  /** Caminho relativo canônico tal como persistido quando ausente. */
  canonicalRelPath: string
  /** Hash esperado (banco); `null` = sem hash para conferir. */
  xmlHashEsperado: string | null
  /** Modelo efetivo (`modeloFromChave || row.modelo`). */
  modelo: string | null
  /** Valor atual de `xmlPath` no banco (relativo ou absoluto), para preservar a semântica. */
  currentXmlPath: string | null
  /** Caminho absoluto desejado na pasta estruturada do cliente (arquivamento). */
  desiredXmlAbsoluto: string | null
  desiredXmlAbsolute?: string | null
  /** Caminho relativo desejado (valor que passa a ser persistido após arquivar). */
  desiredXmlRelPath: string | null
  /** Caminho absoluto do PDF irmão desejado. */
  desiredPdfAbsoluto: string | null
  desiredPdfAbsolute?: string | null
  /** Pasta do cliente (relativa à raiz), apenas para rastreabilidade. */
  ownerFolderRel?: string | null
  /** Subpasta relativa de reparo para `saveRawXml` (estruturada, calculada no main). */
  repairSubDirRelPath?: string | null
  repairFileName?: string | null
  /** CompanyId usado por `saveRawXml` (o do registro, como no loop original). */
  storageCompanyId: string
  /**
   * Ownership mudou: a cópia na pasta da empresa anterior deve ser removida
   * DEPOIS que o main persiste o UPDATE (ver `archivedFromAbs` no resultado) —
   * o worker nunca apaga arquivo antes da confirmação no banco.
   */
  ownershipChanged?: boolean
  /** Snapshot serializável do documento (render/reparo). */
  document: DfeVerifyDocumentSnapshot
  /** Campos para `buildCanonicalResNFeXml` quando o reparo for necessário. */
  canonicalDoc: DfeCanonicalResNFeInput
  /**
   * `false` = dry-run (shadow): lê/hash/parseia e simula reparo/arquivamento/
   * estado do PDF sem escrever nada. Default `true` quando ausente.
   */
  writes?: boolean
}

/** Item de renderização de PDF (lote B, subconjunto já aprovado pelo main). */
export interface DfeRenderPdfJobItem {
  id: string
  rootPath: string
  chaveAcesso: string
  modelo: string | null
  /** XML fonte (absoluto, já arquivado) — lido pelo worker; ou `xmlContent`. */
  xmlPathAbsoluto: string
  xmlPathAbsolute?: string
  xmlContent?: string | null
  /** Destino absoluto do PDF; o worker escreve o arquivo (sem trafegar bytes). */
  pdfPathAbsoluto: string
  pdfPathAbsolute?: string
  document: DfeVerifyDocumentSnapshot
}

// ---------------------------------------------------------------------------
// DTOs de saída (worker → main)
// ---------------------------------------------------------------------------

export type DfePdfState = 'atual' | 'ausente' | 'desatualizado' | 'gerado' | 'erro-pulo'

export interface DfePdfVerifyInfo {
  state: DfePdfState
  bytesLength?: number
  producer?: string
}

/** Projeção serializável dos campos parseados usados no backfill. */
export interface DfeParsedResumo {
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  tomadorCnpj: string | null
  tomadorNome: string | null
  cfop: string | null
  numero: string | null
  serie: string | null
  valorTotal: string | null
  dataEmissao: string | null
  status: string
}

export type DfeVerifyErrorStage = 'read' | 'repair' | 'archive' | 'pdf'

export interface DfeVerifyItemResult {
  id: string
  /** SHA-256 do XML tal como encontrado em disco (antes de qualquer reparo). */
  diskHash: string | null
  intacto: boolean
  /** Alias EN de `intacto`. */
  intact?: boolean
  /** Disco inicial parseável (`parseProcNFe || parseResNFe`). */
  parseable: boolean
  /** Completude do XML final (após reparo simulado/efetivo, quando houve). */
  completo: boolean
  /** Alias EN de `completo`. */
  complete?: boolean
  /** Parse do XML final, na mesma seleção do backfill original. */
  parsed: DfeParsedResumo | null
  /** Parse do resumo presente no XML final (regra de rebaixamento de status). */
  resParseable?: boolean
  /** Há XML final (disco ou reconstruído) para as regras de backfill. */
  hasFinalXml?: boolean
  /** O ramo de verificação conta como íntegro (intacto, parseável c/ hash divergente ou reparado). */
  verified?: boolean
  /** Reparo efetivamente gravado em disco. */
  repaired?: boolean
  /** O ramo de reparo foi tomado (efetivo em `repaired` ou simulado em dry-run). */
  wouldRepair?: boolean
  /** Arquivamento efetivamente gravado na pasta do cliente. */
  archived?: boolean
  /**
   * Cópia anterior (pasta da empresa errada) a remover pelo MAIN após
   * persistir o UPDATE — só presente quando `ownershipChanged` e o
   * arquivamento gravou no destino estruturado.
   */
  archivedFromAbs?: string | null
  /** O arquivo mudaria de lugar para a pasta estruturada do cliente. */
  wouldArchive?: boolean
  /** CT-e/MDF-e/GTV-e ausente/corrompido: nunca fabricar resumo sintético. */
  missingServico?: boolean
  /** Valor de `xmlPath` a persistir (relativo estruturado/canônico ou o atual). */
  currentXmlPath: string | null
  currentXmlHash: string | null
  pdf: DfePdfVerifyInfo
  errorStage?: DfeVerifyErrorStage
  errorMessage?: string
}

export interface DfeRenderPdfItemResult {
  id: string
  generated: boolean
  pdf: DfePdfVerifyInfo
  errorStage?: DfeVerifyErrorStage
  errorMessage?: string
}

// ---------------------------------------------------------------------------
// Mensagens main ↔ worker
// ---------------------------------------------------------------------------

export type DfeWorkerBatchMode = 'verify' | 'render-pdf'

export type DfeWorkerMainMessage =
  | { type: 'batch'; batchId: string; mode: 'verify'; items: DfeVerifyJobItem[] }
  | { type: 'batch'; batchId: string; mode: 'render-pdf'; items: DfeRenderPdfJobItem[] }
  | { type: 'batch'; batchId: string; mode?: DfeWorkerBatchMode; items: DfeVerifyJobItem[] }
  | { type: 'cancel'; batchId: string }
  | { type: 'ping'; batchId?: string }
  | { type: 'shutdown' }

export type DfeWorkerResultMessage =
  | { type: 'result'; batchId: string; mode: 'verify'; results: DfeVerifyItemResult[] }
  | { type: 'result'; batchId: string; mode: 'render-pdf'; results: DfeRenderPdfItemResult[] }
  | {
      type: 'result'
      batchId: string
      mode?: DfeWorkerBatchMode
      results: DfeVerifyItemResult[] | DfeRenderPdfItemResult[]
    }

export type DfeWorkerMessage =
  | DfeWorkerResultMessage
  | { type: 'progress'; batchId: string; done: number; total: number }
  | { type: 'error'; batchId: string; message: string }
  | { type: 'pong'; batchId?: string }

// ---------------------------------------------------------------------------
// Reconstrução canônica (movida de dfe-integrity-worker.ts — função pura)
// ---------------------------------------------------------------------------

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function escapeXml(value: string | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function pickStr(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

/**
 * Reconstrói um XML canônico `<resNFe>...</resNFe>` a partir de `rawResumoJson`
 * e/ou dos campos persistidos quando o arquivo em disco está ausente/corrompido.
 * (Mesma lógica que vivia em `dfe-integrity-worker.ts`; movida para cá para o
 * worker de verificação poder reutilizá-la sem ciclo de imports.)
 */
export function buildCanonicalResNFeXml(doc: DfeCanonicalResNFeInput): string {
  let rawObj: Record<string, unknown> | null = null
  if (doc.rawResumoJson) {
    const trimmed = doc.rawResumoJson.trim()
    if (trimmed.startsWith('<') && (parseProcNFe(trimmed) || parseResNFe(trimmed))) {
      return trimmed
    }
    try {
      rawObj = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      rawObj = null
    }
  }

  const chNFe = pickStr(rawObj?.chNFe) ?? pickStr(rawObj?.chaveAcesso) ?? doc.chaveAcesso
  const cnpj =
    pickStr(rawObj?.cnpj) ??
    pickStr(rawObj?.CNPJ) ??
    pickStr(rawObj?.emitenteCnpj) ??
    doc.emitenteCnpj ??
    emitenteCnpjFromChave(chNFe)
  const xNome =
    pickStr(rawObj?.xNome) ??
    pickStr(rawObj?.emitenteNome) ??
    doc.emitenteNome ??
    'EMITENTE NAO IDENTIFICADO'
  const dhEmi =
    pickStr(rawObj?.dhEmi) ??
    pickStr(rawObj?.dEmi) ??
    pickStr(rawObj?.dataEmissao) ??
    doc.dataEmissao ??
    new Date().toISOString()
  const vNF = pickStr(rawObj?.vNF) ?? pickStr(rawObj?.valorTotal) ?? doc.valorTotal ?? '0.00'
  const tpNF = pickStr(rawObj?.tpNF) ?? '1'
  const cSit =
    pickStr(rawObj?.cSitNFe) ?? pickStr(rawObj?.cSit) ?? (doc.status === 'CANCELADO' ? '3' : '1')

  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">',
    `  <chNFe>${escapeXml(chNFe)}</chNFe>`,
    cnpj ? `  <CNPJ>${escapeXml(onlyDigits(cnpj) || cnpj)}</CNPJ>` : null,
    xNome ? `  <xNome>${escapeXml(xNome)}</xNome>` : null,
    dhEmi ? `  <dhEmi>${escapeXml(dhEmi)}</dhEmi>` : null,
    `  <tpNF>${escapeXml(tpNF)}</tpNF>`,
    vNF ? `  <vNF>${escapeXml(vNF)}</vNF>` : null,
    `  <cSitNFe>${escapeXml(cSit)}</cSitNFe>`,
    '</resNFe>',
  ].filter((line): line is string => Boolean(line))

  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Processor local compartilhado (worker + fallback inline)
// ---------------------------------------------------------------------------

const SERVICO_MODELOS = new Set(['57', '67', '58', '64'])

function sha256Hex(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * Sanitiza mensagens de erro antes de log/status/fila: remove caminhos
 * absolutos (raiz e qualquer caminho Windows remanescente viram basename/
 * [PATH]) e sequências de 44/14 dígitos. Logs do app são compartilháveis
 * em suporte — nunca devem carregar perfil/caminho completo do cliente.
 */
export function sanitizeDfeErrorMessage(message: string, rootPath?: string): string {
  let out = message
  if (rootPath) {
    out = out.split(rootPath).join('[PATH]')
    const resolved = path.resolve(rootPath)
    if (resolved !== rootPath) out = out.split(resolved).join('[PATH]')
  }
  out = out
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, (m) => path.basename(m))
    .replace(/\b\d{44}\b/g, '[CHAVE]')
    .replace(/\b\d{14}\b/g, '[REDACTED]')
  return out.slice(0, 1000)
}

function errorMessageOf(error: unknown, rootPath?: string): string {
  const raw = error instanceof Error ? error.message : String(error)
  return sanitizeDfeErrorMessage(raw, rootPath)
}

// ---------------------------------------------------------------------------
// Contenção de caminhos + anti-reparse (defesa em profundidade do worker).
// Escritas/unlinks: caminho DEVE estar sob rootPath (lexical) e nenhum
// componente existente pode ser symlink/junction, e o ancestral existente
// mais próximo deve estar contido na raiz real (realpath). Leituras de XML
// legado absoluto fora da raiz continuam permitidas (somente leitura,
// extensão .xml) — comportamento pré-existente de raízes antigas; todo
// caminho RELATIVO que escapa da raiz é ignorado/tratado como ausente.
// ---------------------------------------------------------------------------

export const DFE_MAX_XML_BYTES = 10 * 1024 * 1024
export const DFE_MAX_PDF_BYTES = 20 * 1024 * 1024

/** Contenção lexical: `absPath` resolvido está sob `rootPath` resolvido? */
export function isDfePathContained(rootPath: string, absPath: string): boolean {
  const root = path.resolve(rootPath)
  const target = path.resolve(absPath)
  return target === root || target.startsWith(`${root}${path.sep}`)
}

/**
 * Caminho estruturado do layout ANTERIOR à separação por direção: remove o
 * segmento ENTRADA/SAIDA (ex.: `...\2026-12\ENTRADA\XML\a.xml` →
 * `...\2026-12\XML\a.xml`). Usado só como candidato de LEITURA da migração.
 */
export function legacyDfePathWithoutDirecao(absPath: string): string | null {
  if (!absPath) return null
  const sep = absPath.includes('\\') ? '\\' : '/'
  const parts = absPath.split(/[\\/]+/)
  const idx = parts.findIndex((p) => p === 'ENTRADA' || p === 'SAIDA')
  if (idx < 0) return null
  parts.splice(idx, 1)
  return parts.join(sep)
}

async function assertSafeExistingComponents(rootPath: string, absPath: string): Promise<void> {
  const root = path.resolve(rootPath)
  const target = path.resolve(absPath)
  const rel = path.relative(root, target)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('caminho fora da raiz de armazenamento DF-e')
  }
  let realRoot: string
  try {
    realRoot = await fs.realpath(root)
  } catch {
    return // raiz ainda não existe: nenhum componente pode existir
  }
  let current = root
  let deepestExisting = root
  for (const segment of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    let stat
    try {
      stat = await fs.lstat(current)
    } catch {
      break // componente inexistente: os seguintes também não existem
    }
    if (stat.isSymbolicLink()) {
      throw new Error('componente de caminho e symlink/junction na raiz DF-e')
    }
    deepestExisting = current
  }
  const realDeepest = await fs.realpath(deepestExisting).catch(() => deepestExisting)
  if (realDeepest !== realRoot && !realDeepest.startsWith(`${realRoot}${path.sep}`)) {
    throw new Error('caminho real fora da raiz de armazenamento DF-e')
  }
}

/** Valida um destino de ESCRITA/UNLINK: contido + sem reparse nos componentes. */
export async function assertSafeDfeWritePath(rootPath: string, absPath: string): Promise<void> {
  if (!isDfePathContained(rootPath, absPath)) {
    throw new Error('destino fora da raiz de armazenamento DF-e')
  }
  await assertSafeExistingComponents(rootPath, absPath)
}

/** Escrita atômica (tmp no mesmo diretório + rename) com checagem de segurança. */
export async function writeDfeFileAtomicSafe(
  rootPath: string,
  absPath: string,
  data: string | Uint8Array,
): Promise<void> {
  await assertSafeDfeWritePath(rootPath, absPath)
  await fs.mkdir(path.dirname(absPath), { recursive: true })
  await assertSafeDfeWritePath(rootPath, absPath)
  const tmp = `${absPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`
  try {
    await fs.writeFile(tmp, data)
    await fs.rename(tmp, absPath)
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined)
    throw err
  }
}

async function readTextLimited(absPath: string, maxBytes: number): Promise<string> {
  const stat = await fs.stat(absPath)
  if (stat.size > maxBytes) {
    throw new Error(`arquivo excede o limite de ${maxBytes} bytes`)
  }
  return fs.readFile(absPath, 'utf8')
}

async function readBytesLimited(absPath: string, maxBytes: number): Promise<Buffer> {
  const stat = await fs.stat(absPath)
  if (stat.size > maxBytes) {
    throw new Error(`arquivo excede o limite de ${maxBytes} bytes`)
  }
  return fs.readFile(absPath)
}

/**
 * Leitura de candidato a XML: respeita contenção para caminhos relativos/
 * estruturados; absoluto legado `.xml` fora da raiz é legível (somente
 * leitura, comportamento pré-existente). Reparse é rejeitado quando o
 * caminho está contido (componentes existentes verificados).
 */
async function readXmlCandidate(rootPath: string, candidate: string): Promise<string | null> {
  if (!candidate) return null
  const resolved = path.resolve(candidate)
  const contained = isDfePathContained(rootPath, resolved)
  if (!contained) {
    if (!(path.isAbsolute(candidate) && /\.xml$/i.test(candidate))) return null
  } else {
    try {
      await assertSafeExistingComponents(rootPath, resolved)
    } catch {
      return null
    }
  }
  try {
    return await readTextLimited(resolved, DFE_MAX_XML_BYTES)
  } catch {
    return null
  }
}

function projectParsed(parsed: DfeResumo | null): DfeParsedResumo | null {
  if (!parsed) return null
  return {
    emitenteCnpj: parsed.emitenteCnpj ?? null,
    emitenteNome: parsed.emitenteNome ?? null,
    destinatarioCnpj: parsed.destinatarioCnpj ?? null,
    destinatarioNome: parsed.destinatarioNome ?? null,
    tomadorCnpj: parsed.tomadorCnpj ?? null,
    tomadorNome: parsed.tomadorNome ?? null,
    cfop: parsed.cfop ?? null,
    numero: parsed.numero ?? null,
    serie: parsed.serie ?? null,
    valorTotal: parsed.valorTotal ?? null,
    dataEmissao: parsed.dataEmissao ?? null,
    status: parsed.status,
  }
}

function xmlPathOf(item: DfeVerifyJobItem): string {
  return item.xmlPathAbsoluto || item.xmlPathAbsolute || ''
}

function desiredXmlOf(item: DfeVerifyJobItem): string | null {
  return item.desiredXmlAbsoluto ?? item.desiredXmlAbsolute ?? null
}

function desiredPdfOf(item: DfeVerifyJobItem): string | null {
  return item.desiredPdfAbsoluto ?? item.desiredPdfAbsolute ?? null
}

/**
 * Fase local de UM documento (lote A): leitura (com fallback canônico),
 * hash SHA-256, parse/completude, reparo quando o disco não está íntegro
 * (nunca para CT-e/MDF-e/GTV-e), arquivamento na pasta do cliente e estado
 * do PDF irmão — SEM gerar o PDF (a decisão gerar-vs-enfileirar, com o teto
 * inline da ronda, é do main no lote B).
 *
 * Com `writes: false` (dry-run/shadow) nada é escrito: reparo e
 * arquivamento são simulados (`wouldRepair`/`wouldArchive`) e o estado do
 * PDF é conferido por leitura. Nunca lança: falha vira resultado com
 * `errorStage`/`errorMessage` para o main aplicar o prefixo de erro de hoje
 * (`xml-repair:` / `archive:`).
 */
export async function verifyDfeItemLocally(
  item: DfeVerifyJobItem,
  options?: { writes?: boolean },
): Promise<DfeVerifyItemResult> {
  const writes = options?.writes ?? item.writes ?? true
  let stage: DfeVerifyErrorStage = 'read'
  let diskHash: string | null = null
  let intacto = false
  let parseable = false
  let repaired = false
  let wouldRepair = false
  let archived = false
  let archivedFromAbs: string | null = null
  let wouldArchive = false
  let missingServico = false
  let verified = false
  let currentXmlPath: string | null = item.currentXmlPath ?? null
  let currentXmlHash: string | null = item.xmlHashEsperado ?? null
  let errorStage: DfeVerifyErrorStage | undefined
  let errorMessage: string | undefined

  // Escritas só com chave/companyId bem-formados (segmentos de caminho
  // seguros): dado legado/adulterado nunca vira caminho de escrita.
  const chaveValida = /^\d{44}$/.test(item.chaveAcesso ?? '')
  const companyValido = /^[A-Za-z0-9_-]+$/.test(
    item.storageCompanyId || item.document?.companyId || '',
  )
  const podeEscrever = writes && chaveValida && companyValido

  try {
    const xmlAbs = xmlPathOf(item)
    let diskXml: string | null = null
    let readFromAbs: string | null = null
    // Candidatos na ordem histórica + destino estruturado (retry após crash
    // pós-arquivamento encontra o XML já movido, sem cair no reparo) + layout
    // anterior sem direção (migração de acervo já salvo, inclusive xmlPath nulo).
    const desiredAbs = desiredXmlOf(item)
    const readCandidates = [
      xmlAbs,
      item.fallbackAbsoluto ?? null,
      desiredAbs,
      desiredAbs ? legacyDfePathWithoutDirecao(desiredAbs) : null,
    ]
    const seenCandidates = new Set<string>()
    for (let candidateIndex = 0; candidateIndex < readCandidates.length; candidateIndex += 1) {
      const candidate = readCandidates[candidateIndex]
      if (!candidate || seenCandidates.has(candidate)) continue
      seenCandidates.add(candidate)
      const content = await readXmlCandidate(item.rootPath, candidate)
      if (content === null) continue
      // Destinos estruturados são derivados de número/modelo (não da chave):
      // só valem como leitura deste documento se o XML for DELE (evita ler
      // o XML de outro emitente com o mesmo número arquivado ali).
      if (candidateIndex >= 2 && item.chaveAcesso && !content.includes(item.chaveAcesso)) {
        continue
      }
      diskXml = content
      readFromAbs = candidate
      break
    }
    // Caminho relativo do arquivo que realmente forneceu o XML (pode ser o
    // layout legado sem direção): o banco passa a apontar para ele.
    const readSourceRelPath = (): string | null => {
      if (!readFromAbs) return null
      const abs = path.resolve(readFromAbs)
      const root = path.resolve(item.rootPath)
      if (abs !== root && !abs.startsWith(`${root}${path.sep}`)) return null
      return path.relative(root, abs)
    }

    diskHash = diskXml !== null && diskXml.trim().length > 0 ? sha256Hex(diskXml) : null
    parseable =
      diskXml !== null &&
      diskXml.trim().length > 0 &&
      Boolean(parseProcNFe(diskXml) || parseResNFe(diskXml))

    const hashMatches =
      !item.xmlHashEsperado || (diskHash !== null && diskHash === item.xmlHashEsperado)
    intacto = diskXml !== null && parseable && hashMatches

    let finalXml: string | null = diskXml

    if (!intacto) {
      if (diskXml !== null && parseable) {
        // Parseável com hash divergente: NÃO sobrescrever com resNFe sintético.
        verified = true
        if (!currentXmlPath) currentXmlPath = readSourceRelPath() ?? item.canonicalRelPath
        currentXmlHash = diskHash ?? currentXmlHash
      } else if (SERVICO_MODELOS.has(item.modelo ?? '')) {
        missingServico = true
      } else {
        wouldRepair = true
        stage = 'repair'
        const reconstructedXml = buildCanonicalResNFeXml(
          item.canonicalDoc ?? (item.document as DfeCanonicalResNFeInput),
        )
        if (podeEscrever) {
          try {
            // O saveRawXml não sobrescreve arquivo existente não-completo
            // com o resNFe sintético do reparo — por isso as cópias
            // corrompidas são removidas antes, SOMENTE se contidas na raiz
            // e sem reparse points (nunca apagamos fora da raiz).
            for (const stale of [xmlAbs, item.fallbackAbsoluto ?? null]) {
              if (!stale || !isDfePathContained(item.rootPath, stale)) continue
              try {
                await assertSafeExistingComponents(item.rootPath, stale)
                await fs.unlink(stale)
              } catch {
                /* cópia corrompida residual não bloqueia o reparo */
              }
            }
            const stored = await saveRawXml(
              item.rootPath,
              item.storageCompanyId || item.document.companyId,
              item.chaveAcesso,
              reconstructedXml,
              {
                subDir: item.repairSubDirRelPath ?? undefined,
                fileName: item.repairFileName ?? undefined,
              },
            )
            finalXml = reconstructedXml
            repaired = true
            verified = true
            currentXmlPath = stored.relativePath
            currentXmlHash = stored.hash
          } catch (err) {
            errorStage = 'repair'
            errorMessage = errorMessageOf(err, item.rootPath)
          }
        } else if (!chaveValida || !companyValido) {
          errorStage = 'repair'
          errorMessage = sanitizeDfeErrorMessage(
            'chave de acesso ou empresa invalida para escrita do reparo',
            item.rootPath,
          )
          finalXml = reconstructedXml
          verified = true
          currentXmlHash = sha256Hex(reconstructedXml)
        } else {
          finalXml = reconstructedXml
          verified = true
          if (item.repairSubDirRelPath && item.repairFileName) {
            currentXmlPath = path.join(item.repairSubDirRelPath, item.repairFileName)
          }
          currentXmlHash = sha256Hex(reconstructedXml)
        }
      }
    } else {
      verified = true
      if (!currentXmlPath) currentXmlPath = readSourceRelPath() ?? item.canonicalRelPath
      if (!currentXmlHash && diskHash) currentXmlHash = diskHash
    }

    const completo = finalXml !== null ? isCompleteDfeXml(finalXml) : false
    let parsed: DfeParsedResumo | null = null
    let resParseable = false
    if (finalXml) {
      const proc = parseProcNFe(finalXml)
      const res = parseResNFe(finalXml)
      resParseable = res !== null
      parsed = projectParsed((completo ? proc : res) ?? proc ?? res)
    }

    // Arquivamento estruturado + conferência do PDF irmão (sem gerar).
    let pdfState: DfePdfState = 'erro-pulo'
    const desiredXmlAbs = desiredXmlOf(item)
    const archiveEligible = finalXml !== null && (parseable || repaired || (!writes && wouldRepair))
    if (archiveEligible && finalXml !== null && desiredXmlAbs) {
      stage = 'archive'
      const currentAbs = currentXmlPath
        ? path.isAbsolute(currentXmlPath)
          ? currentXmlPath
          : path.join(item.rootPath, currentXmlPath)
        : null
      wouldArchive = currentAbs !== desiredXmlAbs
      if (wouldArchive) {
        if (podeEscrever) {
          try {
            // Escrita atômica contida (tmp+rename, anti-reparse). A cópia
            // anterior NÃO é apagada aqui: o main a remove após persistir o
            // UPDATE (archivedFromAbs), eliminando a janela FS≠BD do unlink.
            await writeDfeFileAtomicSafe(item.rootPath, desiredXmlAbs, finalXml)
            archived = true
            // Origem da cópia: o main remove depois do UPDATE persistido,
            // conferindo que nenhuma outra linha ainda referencia o arquivo.
            // Prefere o caminho do banco; sem ele (xmlPath nulo), usa o
            // arquivo que foi realmente lido (ex.: layout legado sem direção).
            if (currentAbs && currentAbs !== desiredXmlAbs) {
              archivedFromAbs = currentAbs
            } else if (readFromAbs && readFromAbs !== desiredXmlAbs) {
              archivedFromAbs = readFromAbs
            }
            currentXmlPath = item.desiredXmlRelPath ?? path.relative(item.rootPath, desiredXmlAbs)
            currentXmlHash = sha256Hex(finalXml)
          } catch (err) {
            errorStage = 'archive'
            errorMessage = errorMessageOf(err, item.rootPath)
          }
        } else if (!chaveValida || !companyValido) {
          errorStage = 'archive'
          errorMessage = sanitizeDfeErrorMessage(
            'chave de acesso ou empresa invalida para arquivamento',
            item.rootPath,
          )
        } else {
          currentXmlPath = item.desiredXmlRelPath ?? path.relative(item.rootPath, desiredXmlAbs)
          currentXmlHash = sha256Hex(finalXml)
        }
      }
      if (!errorStage) {
        stage = 'pdf'
        const desiredPdfAbs = desiredPdfOf(item)
        if (desiredPdfAbs) {
          if (!isDfePathContained(item.rootPath, desiredPdfAbs)) {
            pdfState = 'erro-pulo'
            errorStage = 'pdf'
            errorMessage = sanitizeDfeErrorMessage(
              'destino do PDF fora da raiz de armazenamento DF-e',
              item.rootPath,
            )
          } else {
            try {
              await assertSafeExistingComponents(item.rootPath, desiredPdfAbs)
              const existingPdf = await readBytesLimited(desiredPdfAbs, DFE_MAX_PDF_BYTES)
              pdfState = (await pdfLayoutIsCurrent(existingPdf)) ? 'atual' : 'desatualizado'
            } catch {
              pdfState = 'ausente'
            }
          }
        }
      }
    }

    return {
      id: item.id,
      diskHash,
      intacto,
      intact: intacto,
      parseable,
      completo,
      complete: completo,
      parsed,
      resParseable,
      hasFinalXml: finalXml !== null,
      verified,
      repaired,
      wouldRepair,
      archived,
      archivedFromAbs,
      wouldArchive,
      missingServico,
      currentXmlPath,
      currentXmlHash,
      pdf: { state: pdfState },
      ...(errorStage ? { errorStage, errorMessage } : {}),
    }
  } catch (err) {
    // Falha inesperada por item: devolve resultado de erro (nunca lança).
    const mappedStage: DfeVerifyErrorStage = stage === 'pdf' ? 'archive' : stage
    return {
      id: item.id,
      diskHash,
      intacto: false,
      intact: false,
      parseable: false,
      completo: false,
      complete: false,
      parsed: null,
      resParseable: false,
      hasFinalXml: false,
      verified: false,
      repaired,
      wouldRepair,
      archived,
      archivedFromAbs,
      wouldArchive,
      missingServico,
      currentXmlPath,
      currentXmlHash,
      pdf: { state: 'erro-pulo' },
      errorStage: mappedStage,
      errorMessage: errorMessageOf(err, item.rootPath),
    }
  }
}

/**
 * Lote B: gera o PDF de UM documento aprovado pelo main e escreve no caminho
 * dado (sem devolver os bytes — só produtor/comprimento). Nunca lança.
 */
export async function renderDfePdfLocally(
  item: DfeRenderPdfJobItem,
): Promise<DfeRenderPdfItemResult> {
  try {
    let xmlContent: string | null = null
    if (item.xmlContent && item.xmlContent.trim().length > 0) {
      xmlContent = item.xmlContent
    } else {
      const xmlAbs = item.xmlPathAbsoluto || item.xmlPathAbsolute || ''
      if (xmlAbs) {
        const contained = isDfePathContained(item.rootPath, xmlAbs)
        const legacyXml = path.isAbsolute(xmlAbs) && /\.xml$/i.test(xmlAbs)
        if (contained || legacyXml) {
          if (contained) await assertSafeExistingComponents(item.rootPath, xmlAbs)
          xmlContent = await readTextLimited(xmlAbs, DFE_MAX_XML_BYTES)
        }
      }
    }
    if (!xmlContent || xmlContent.trim().length === 0) {
      throw new Error('XML do documento nao encontrado para gerar o PDF')
    }
    const pdfBytes = await generateDfePdf(
      item.document as unknown as Parameters<typeof generateDfePdf>[0],
      xmlContent,
    )
    const pdfAbs = item.pdfPathAbsoluto || item.pdfPathAbsolute || ''
    if (!pdfAbs) throw new Error('Destino do PDF nao informado')
    await writeDfeFileAtomicSafe(item.rootPath, pdfAbs, Buffer.from(pdfBytes))
    return {
      id: item.id,
      generated: true,
      pdf: {
        state: 'gerado',
        bytesLength: pdfBytes.length,
        producer: DFE_PDF_LAYOUT_PRODUCER,
      },
    }
  } catch (err) {
    return {
      id: item.id,
      generated: false,
      pdf: { state: 'erro-pulo', producer: DFE_PDF_LAYOUT_PRODUCER },
      errorStage: 'pdf',
      errorMessage: errorMessageOf(err, item.rootPath),
    }
  }
}
