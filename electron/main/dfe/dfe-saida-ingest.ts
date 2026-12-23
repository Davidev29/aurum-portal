import { inflateRawSync } from 'node:zlib'
import type { AppDatabase } from '../db/database'
import { parseEvento, parseProcNFe, type DfeEventoParseado } from './dfe-parser'
import { isCompleteDfeXml, saveRawXml } from './dfe-storage'
import {
  buildDfeFileName,
  buildDfeSubDir,
  resolveClientFolder,
  resolveDfeEventoSubDir,
} from './dfe-sync'
import { loadDfeCompanyOwnership } from './dfe-ownership'
import { DFE_INBOX_PARSER_VERSION } from './repositories/dfe-inbox'
import * as docRepo from './repositories/dfe-documents'
import { efeitoDoEvento } from './dfe-status-policy'
import { enqueuePdfJob, processPdfJobs } from './dfe-pdf-queue'
import { validarChaveDfe, validarXmlDfe, ingerirEventoDfe } from './dfe-ingestao'
import type { DfeVerifyExecutor } from './dfe-worker-client'

/**
 * Ingestão de NF-e EMITIDAS pela própria empresa (SAÍDA).
 *
 * A distribuição nacional (`NFeDistribuicaoDFe`, NT 2014.002) NÃO entrega a
 * NF-e ao emitente: na tabela de atores, NF-e/resumo para Emitente = "Não",
 * e `consChNFe` devolve rejeição 641 para o emitente. As notas emitidas chegam
 * pelo lote XML do SIGA, pelo Portal SVRS por certificado ou pelo portal
 * SEFAZ/DT-e. Este módulo é o ponto único que aceita esses XMLs,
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
  | 'assinatura_invalida'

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

/**
 * CNPJs que identificam a empresa para fins de SAÍDA: cadastro + certificados
 * com vínculo explícito (matriz/filial autorizada). NSU control e âncora de
 * consulta não entram: consultar um CNPJ (autXML) não o torna da empresa.
 * Cadastro PF (11d) sozinho não ancora; o e-CNPJ vinculado é que ancora.
 */
export function companySaidaCnpjSet(
  db: AppDatabase,
  companyId: string,
  consultaCnpj?: string | null,
): Set<string> {
  const ownership = loadDfeCompanyOwnership(db)
  const owned = ownership.byCompany.get(companyId) ?? new Set<string>()
  const set = new Set([...owned].filter((d) => d.length === 14))
  // Âncora informada só reforça quando já é CNPJ da empresa (vínculo explícito).
  const anchor = onlyDigits(consultaCnpj)
  if (anchor.length === 14 && owned.has(anchor)) set.add(anchor)
  return set
}

export function emitentePertenceAEmpresa(
  emitenteDigits: string,
  companySet: ReadonlySet<string>,
): boolean {
  if (!emitenteDigits) return false
  return companySet.has(emitenteDigits)
}

// ---------------------------------------------------------------------------
// ZIP mínimo (store/deflate) — sem nova dependência. SIGET/DT-e entrega ZIP
// de XMLs; o leitor só extrai conteúdo (nomes nunca são usados como caminho).
// ---------------------------------------------------------------------------

export interface ZipEntry {
  name: string
  data: Buffer
}

export function extractZipEntries(buffer: Buffer, inflateLimit = MAX_XML_BYTES): ZipEntry[] {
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
  let totalInflated = 0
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
      // Teto durante o inflate: o tamanho declarado no cabeçalho pode mentir
      // (zip bomb) e maxOutputLength aborta antes de estourar a memória.
      else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: inflateLimit })
      else continue
    } catch {
      // Uma entrada corrompida (ou acima do teto) não pode descartar o ZIP
      // inteiro: as demais notas do lote continuam sendo importadas.
      continue
    }
    // Teto real pós-descompressão e teto acumulado do lote.
    if (data.length > MAX_XML_BYTES) continue
    totalInflated += data.length
    if (totalInflated > MAX_ZIP_BYTES) continue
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
  // mesmo assim (a nota pode chegar depois pelo portal). A assinatura do
  // evento é verificada por `ingerirEventoDfe` (ponto único), que resolve a
  // ambiguidade de Id entre evento e retEvento pelo escopo de cada Signature.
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
  const chaveInvalida = validarChaveDfe(chave)
  if (chaveInvalida) {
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

  // Ponto único: formato/DV, DOCTYPE/limites, parse, XMLDSig e posse do
  // emitente. NF-e completa SEM assinatura válida nunca é arquivada: sem isto
  // um XML forjado (ou adulterado) entraria como COMPLETO no acervo.
  const validado = validarXmlDfe({
    db,
    companyId,
    xml: trimmed,
    posse: 'emitente',
    chaveEsperada: chave,
    // Importação local: o certificado embutido é a âncora (cadeia ICP-Brasil
    // não validada), então exigimos ao menos CNPJ no CN do signatário (A2).
    exigirCnpjNoCertificado: true,
  })
  if (!validado.ok) {
    result.rejeitados.push({
      origem,
      reason: validado.motivo === 'chave_invalida' ? 'chave_invalida' : 'assinatura_invalida',
      chaveAcesso: chave,
    })
    return
  }

  const xmlSubDir = buildDfeSubDir(
    folder,
    parsed.modelo,
    parsed.dataEmissao,
    parsed.numero,
    'XML',
    // Ingestão de emitidas pela própria empresa: sempre SAIDA.
    'SAIDA',
  )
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
  evento: DfeEventoParseado,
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
  const eventoNome = `${chave}-ev-${evento.tpEvento}`
  // Ponto único também para eventos: XMLDSig do evento (e do retEvento, quando
  // presente) + posse. Evento adulterado vai para rejeição com motivo.
  const ingerido = await ingerirEventoDfe({
    db,
    companyId,
    xml: xmlText,
    posse: 'evento',
    chaveEsperada: chave,
    rootPath,
    subDir: resolveDfeEventoSubDir(db, companyId, chave, doc, 'SAIDA'),
    fileName: `${eventoNome}.xml`,
    dfeDocumentId: doc?.id ?? null,
    // Importação local: exige CNPJ no CN do certificado (A2).
    exigirCnpjNoCertificado: true,
  })
  if (!ingerido.ok) {
    result.rejeitados.push({
      origem,
      reason: ingerido.motivo === 'chave_invalida' ? 'chave_invalida' : 'assinatura_invalida',
      chaveAcesso: chave,
    })
    return
  }
  if (ingerido.absorvido.novo) result.eventos++
  else result.duplicados++
  if (ingerido.absorvido.aplicado && efeitoDoEvento(evento.tpEvento, doc?.modelo)) {
    result.cancelamentos++
  }
}
