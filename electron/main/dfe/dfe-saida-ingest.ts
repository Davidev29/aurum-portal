import { inflateRawSync } from 'node:zlib'
import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { clients, dfeNsuControl } from '../db/schema'
import { parseEvento, parseProcNFe } from './dfe-parser'
import { isCompleteDfeXml, saveRawXml } from './dfe-storage'
import { buildDfeFileName, buildDfeSubDir, resolveClientFolder } from './dfe-sync'
import { certificateCnpjOf, listDfeCertificateCandidates } from './dfe-transport'
import { DFE_INBOX_PARSER_VERSION } from './repositories/dfe-inbox'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import { enqueuePdfJob, processPdfJobs } from './dfe-pdf-queue'
import type { DfeVerifyExecutor } from './dfe-worker-client'

/**
 * Ingestão de NF-e EMITIDAS pela própria empresa (SAÍDA).
 *
 * A distribuição nacional (`NFeDistribuicaoDFe`, NT 2014.002) NÃO entrega a
 * NF-e ao emitente: na tabela de atores, NF-e/resumo para Emitente = "Não",
 * e `consChNFe` devolve rejeição 641 para o emitente. As notas emitidas só
 * chegam por outra fonte: XMLs obtidos no portal SEFAZ/DT-e (SIGET) ou
 * exportados do emissor. Este módulo é o ponto único que aceita esses XMLs,
 * valida que o emitente é a própria empresa (matriz/filial do mesmo titular),
 * arquiva XML+PDF na estrutura fiscal e persiste como COMPLETO com
 * proveniência `consultaCnpj = emitente` — a mesma semântica do ramo
 * procNFe de `dfe-sync.ts`, sem cursor NSU (fonte externa não tem NSU).
 */

export type DfeSaidaRejectReason =
  | 'xml_incompleto_ou_resumo'
  | 'xml_nao_classificavel'
  | 'emitente_divergente'
  | 'empresa_sem_cnpj_vinculado'
  | 'chave_invalida'

export interface DfeSaidaRejectedItem {
  origem: string
  reason: DfeSaidaRejectReason
  chaveAcesso?: string | null
}

export interface DfeSaidaIngestResult {
  companyId: string
  arquivos: number
  xmls: number
  importados: number
  atualizados: number
  duplicados: number
  eventos: number
  cancelamentos: number
  rejeitados: DfeSaidaRejectedItem[]
  ignorados: number
  saidas: number
}

export interface DfeSaidaInputFile {
  name: string
  data: Buffer
}

const MAX_ZIP_ENTRIES = 500
const MAX_ZIP_BYTES = 200 * 1024 * 1024
const MAX_XML_BYTES = 50 * 1024 * 1024

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

function raiz8(d: string): string {
  return d.length === 14 ? d.slice(0, 8) : ''
}

/**
 * CNPJs que identificam a empresa para fins de SAÍDA: cadastro (14d),
 * âncora informada (certificado consultado), certificados vinculados e
 * linhas de controle NSU. Cadastro PF (11d) sozinho não ancora — nesse caso
 * a âncora do certificado (`consultaCnpj`) é obrigatória.
 */
export function companySaidaCnpjSet(
  db: AppDatabase,
  companyId: string,
  consultaCnpj?: string | null,
): Set<string> {
  const set = new Set<string>()
  const add = (v: string | null | undefined) => {
    const d = onlyDigits(v)
    if (d.length === 14) set.add(d)
  }
  add(consultaCnpj)
  try {
    const client = db.select().from(clients).where(eq(clients.id, companyId)).get()
    add(client?.document)
  } catch {
    /* ignore */
  }
  try {
    for (const cert of listDfeCertificateCandidates(db, companyId)) add(certificateCnpjOf(cert))
  } catch {
    /* ignore */
  }
  try {
    for (const row of db
      .select()
      .from(dfeNsuControl)
      .where(eq(dfeNsuControl.companyId, companyId))
      .all()) {
      add(row.cnpj)
    }
  } catch {
    /* ignore */
  }
  return set
}

export function emitentePertenceAEmpresa(
  emitenteDigits: string,
  companySet: ReadonlySet<string>,
): boolean {
  if (!emitenteDigits) return false
  if (companySet.has(emitenteDigits)) return true
  const root = raiz8(emitenteDigits)
  if (!root) return false
  for (const d of companySet) {
    if (raiz8(d) === root) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// ZIP mínimo (store/deflate) — sem nova dependência. SIGET/DT-e entrega ZIP
// de XMLs; o leitor só extrai conteúdo (nomes nunca são usados como caminho).
// ---------------------------------------------------------------------------

export interface ZipEntry {
  name: string
  data: Buffer
}

export function extractZipEntries(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22) throw new Error('zip invalido (curto demais)')
  // EOCD: varredura a partir do fim (comentário pode ter até 64KB).
  let eocd = -1
  const scanStart = Math.max(0, buffer.length - 65_557)
  for (let i = buffer.length - 22; i >= scanStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('zip invalido (EOCD nao localizado)')
  const totalEntries = buffer.readUInt16LE(eocd + 10)
  if (totalEntries > MAX_ZIP_ENTRIES + 50) throw new Error('zip com entradas demais')
  const cdOffset = buffer.readUInt32LE(eocd + 16)

  const entries: ZipEntry[] = []
  let totalBytes = 0
  let pos = cdOffset
  for (let n = 0; n < totalEntries; n++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) break
    const method = buffer.readUInt16LE(pos + 10)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const nameLen = buffer.readUInt16LE(pos + 28)
    const extraLen = buffer.readUInt16LE(pos + 30)
    const commentLen = buffer.readUInt16LE(pos + 32)
    const localOffset = buffer.readUInt32LE(pos + 42)
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLen)
    pos += 46 + nameLen + extraLen + commentLen

    if (!name || name.endsWith('/') || name.startsWith('__MACOSX')) continue
    if (uncompressedSize > MAX_XML_BYTES) throw new Error('zip com XML grande demais')
    totalBytes += uncompressedSize
    if (totalBytes > MAX_ZIP_BYTES) throw new Error('zip grande demais')

    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      continue
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const raw = buffer.subarray(dataStart, dataStart + compressedSize)
    let data: Buffer
    try {
      if (method === 0) data = Buffer.from(raw)
      else if (method === 8) data = inflateRawSync(raw)
      else continue
    } catch {
      // Uma entrada corrompida não pode descartar o ZIP inteiro: as demais
      // notas do lote continuam sendo importadas.
      continue
    }
    // Teto real pós-descompressão: o tamanho declarado no cabeçalho pode
    // mentir (zip bomb).
    if (data.length > MAX_XML_BYTES) continue
    entries.push({ name, data })
  }
  return entries
}

/** Expande arquivos recebidos (XML solto ou ZIP) em entradas XML nomeadas. */
export function expandSaidaFiles(files: DfeSaidaInputFile[]): {
  xmls: Array<{ name: string; bytes: Buffer }>
  ignorados: number
} {
  const xmls: Array<{ name: string; bytes: Buffer }> = []
  let ignorados = 0
  const pushXml = (name: string, bytes: Buffer) => {
    if (bytes.length === 0 || bytes.length > MAX_XML_BYTES) {
      ignorados++
      return
    }
    xmls.push({ name, bytes })
  }
  for (const file of files) {
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.xml')) {
      pushXml(file.name, file.data)
    } else if (lower.endsWith('.zip')) {
      let entries: ZipEntry[]
      try {
        entries = extractZipEntries(file.data)
      } catch {
        ignorados++
        continue
      }
      for (const entry of entries) {
        if (entry.name.toLowerCase().endsWith('.xml')) pushXml(entry.name, entry.data)
        else ignorados++
      }
    } else {
      ignorados++
    }
  }
  return { xmls, ignorados }
}

export interface IngestEmittedOptions {
  consultaCnpj?: string | null
  pdfJobsPerBatch?: number
  /** Executor do pool DF-e para renderizar PDFs em worker (ausente = inline). */
  verifyExecutor?: DfeVerifyExecutor
}

function emptyResult(companyId: string, arquivos: number): DfeSaidaIngestResult {
  return {
    companyId,
    arquivos,
    xmls: 0,
    importados: 0,
    atualizados: 0,
    duplicados: 0,
    eventos: 0,
    cancelamentos: 0,
    rejeitados: [],
    ignorados: 0,
    saidas: 0,
  }
}

/**
 * Ingere um lote de arquivos (XML/ZIP) de notas emitidas para UMA empresa.
 * Nunca lança por documento individual: cada XML vira importado, duplicado,
 * evento ou rejeição com motivo — o lote continua.
 */
export async function ingestEmittedBatch(
  db: AppDatabase,
  rootPath: string,
  companyId: string,
  files: DfeSaidaInputFile[],
  options: IngestEmittedOptions = {},
): Promise<DfeSaidaIngestResult> {
  const result = emptyResult(companyId, files.length)
  const companySet = companySaidaCnpjSet(db, companyId, options.consultaCnpj)
  const { xmls, ignorados } = expandSaidaFiles(files)
  result.xmls = xmls.length
  result.ignorados = ignorados

  const folder = resolveClientFolder(db, companyId)
  const seenInBatch = new Set<string>()

  let xmlIndex = 0
  for (const item of xmls) {
    // Cede o loop a cada 20 XMLs: parsing/escrita por documento é síncrono e
    // lotes grandes (centenas de XMLs) não podem prender o IPC do main.
    if ((xmlIndex += 1) % 20 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
    const xmlText = item.bytes.toString('utf8')
    try {
      await ingestOneXml(
        db,
        rootPath,
        companyId,
        folder,
        companySet,
        item.name,
        xmlText,
        result,
        seenInBatch,
      )
    } catch {
      result.rejeitados.push({ origem: item.name, reason: 'xml_nao_classificavel' })
    }
  }

  if (result.importados > 0 || result.atualizados > 0) {
    try {
      await processPdfJobs(db, rootPath, {
        companyId,
        limit: options.pdfJobsPerBatch ?? 100,
        verifyExecutor: options.verifyExecutor,
      })
    } catch {
      /* fila drena no Worker Bot */
    }
  }
  return result
}

async function ingestOneXml(
  db: AppDatabase,
  rootPath: string,
  companyId: string,
  folder: string,
  companySet: ReadonlySet<string>,
  origem: string,
  xmlText: string,
  result: DfeSaidaIngestResult,
  seenInBatch: Set<string>,
): Promise<void> {
  const trimmed = xmlText.trim()
  if (!trimmed.startsWith('<')) {
    result.rejeitados.push({ origem, reason: 'xml_nao_classificavel' })
    return
  }

  // Evento (cancelamento/carta de correção) de nota própria: aplica sobre o
  // documento já arquivado; evento sem documento correspondente é registrado
  // mesmo assim (a nota pode chegar depois pelo portal).
  const evento = /<(?:\w+:)?procEventoNFe\b|<evento\b/.test(trimmed) ? parseEvento(trimmed) : null
  if (evento) {
    await ingestEvent(db, rootPath, companyId, companySet, origem, xmlText, evento, result)
    return
  }

  // Resumo <resNFe> NÃO é nota emitida completa: nunca promover a COMPLETO.
  if (!isCompleteDfeXml(trimmed)) {
    result.rejeitados.push({ origem, reason: 'xml_incompleto_ou_resumo' })
    return
  }
  const parsed = parseProcNFe(trimmed)
  if (!parsed?.chaveAcesso) {
    result.rejeitados.push({ origem, reason: 'xml_nao_classificavel' })
    return
  }
  const chave = parsed.chaveAcesso
  if (!/^\d{44}$/.test(chave)) {
    result.rejeitados.push({ origem, reason: 'chave_invalida', chaveAcesso: chave })
    return
  }
  if (seenInBatch.has(chave)) {
    result.duplicados++
    return
  }
  seenInBatch.add(chave)

  if (companySet.size === 0) {
    result.rejeitados.push({ origem, reason: 'empresa_sem_cnpj_vinculado', chaveAcesso: chave })
    return
  }
  const emitD = onlyDigits(parsed.emitenteCnpj)
  if (!emitentePertenceAEmpresa(emitD, companySet)) {
    result.rejeitados.push({ origem, reason: 'emitente_divergente', chaveAcesso: chave })
    return
  }

  const xmlSubDir = buildDfeSubDir(folder, parsed.modelo, parsed.dataEmissao, parsed.numero, 'XML')
  const xmlFileName = buildDfeFileName(parsed.numero, 'xml')
  const stored = await saveRawXml(rootPath, companyId, chave, trimmed, {
    overwriteIfComplete: true,
    subDir: xmlSubDir,
    fileName: xmlFileName,
  })
  const existing = docRepo.getByChave(db, companyId, chave)
  const isUpgrade = Boolean(
    existing && existing.status !== 'COMPLETO' && existing.status !== 'CANCELADO',
  )
  docRepo.upsert(
    db,
    {
      companyId,
      chaveAcesso: chave,
      modelo: parsed.modelo,
      tipo: parsed.tipo,
      nsu: existing?.nsu ?? null,
      status: parsed.status === 'CANCELADO' ? 'CANCELADO' : 'COMPLETO',
      emitenteCnpj: parsed.emitenteCnpj,
      emitenteNome: parsed.emitenteNome,
      destinatarioCnpj: parsed.destinatarioCnpj,
      destinatarioNome: parsed.destinatarioNome,
      tomadorCnpj: parsed.tomadorCnpj,
      tomadorNome: parsed.tomadorNome,
      cfop: parsed.cfop,
      numero: parsed.numero,
      serie: parsed.serie,
      valorTotal: parsed.valorTotal,
      dataEmissao: parsed.dataEmissao,
      xmlPath: stored.relativePath,
      xmlHash: stored.hash,
      // Proveniência de emissão própria: a "consulta" é o próprio emitente.
      consultaCnpj: emitD,
      parserVersion: DFE_INBOX_PARSER_VERSION,
      pdfStatus: existing?.pdfStatus === 'ok' ? 'ok' : 'pendente',
      rawResumoJson: existing?.rawResumoJson ?? JSON.stringify(parsed.raw),
    },
    { fast: true },
  )
  const saved = docRepo.getByChave(db, companyId, chave)
  if (saved) {
    enqueuePdfJob(db, saved, { service: 'nfe', ambiente: 'producao', priority: 100 })
  }
  if (isUpgrade) result.atualizados++
  else if (existing) result.duplicados++
  else result.importados++
  result.saidas++
}

async function ingestEvent(
  db: AppDatabase,
  rootPath: string,
  companyId: string,
  companySet: ReadonlySet<string>,
  origem: string,
  xmlText: string,
  evento: { chaveAcesso: string; tpEvento: string; descricao: string | null },
  result: DfeSaidaIngestResult,
): Promise<void> {
  const chave = evento.chaveAcesso
  const doc = docRepo.getByChave(db, companyId, chave)
  // Evento de nota de terceiro não pertence a esta empresa: só aplica quando
  // o documento já está arquivado aqui ou o emitente embutido na chave é da
  // empresa (posições 7–20).
  const emitenteDaChave = chave.length === 44 ? chave.slice(6, 20) : ''
  const pertence =
    Boolean(doc) || (companySet.size > 0 && emitentePertenceAEmpresa(emitenteDaChave, companySet))
  if (!pertence) {
    result.rejeitados.push({ origem, reason: 'emitente_divergente', chaveAcesso: chave })
    return
  }
  const already = eventRepo.listByChave(db, chave).some((e) => e.tpEvento === evento.tpEvento)
  if (already) {
    result.duplicados++
    return
  }
  const stored = await saveRawXml(rootPath, companyId, `${chave}-ev-${evento.tpEvento}`, xmlText)
  eventRepo.create(db, {
    dfeDocumentId: doc?.id ?? null,
    chaveAcesso: chave,
    tpEvento: evento.tpEvento,
    descricaoEvento: evento.descricao,
    nsu: null,
    xmlPath: stored.relativePath,
    dataEvento: null,
  })
  result.eventos++
  if (doc && evento.tpEvento === '110111') {
    docRepo.updateStatus(db, doc.id, 'CANCELADO')
    result.cancelamentos++
  }
}
