import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import { consultarDistribuicao, consultarPorChave } from './dfe-distribuicao-client'
import { parseResNFe, parseEvento, parseProcNFe, modeloFromChave, raizXmlDfe } from './dfe-parser'
import { saveRawXml, saveInboxRawXml, isCompleteDfeXml } from './dfe-storage'
import * as inboxRepo from './repositories/dfe-inbox'
import * as jobsRepo from './repositories/dfe-jobs'
import { enqueuePdfJob, processPdfJobs } from './dfe-pdf-queue'
import type { DfeVerifyExecutor } from './dfe-worker-client'
import {
  certificateCnpjOf,
  listDfeCertificateCandidates,
  resolveDfeTransportsAsync,
  type DfeTransport,
} from './dfe-transport'
import { processarCiencia, isCienciaEligibleDoc } from './dfe-manifestacao-job'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as docRepo from './repositories/dfe-documents'
import * as logRepo from './repositories/dfe-sync-logs'
import { reconciliarEventosPendentesDfe } from './dfe-eventos'
import {
  ingerirEventoDfe,
  motivoQuarentenaDfe,
  persistirDocumentoDfe,
  registrarQuarentenaDfe,
  validarChaveDfe,
  validarXmlDfe,
} from './dfe-ingestao'
import type { AppDatabase } from '../db/database'
import { eq } from 'drizzle-orm'
import { clients, clientFolders } from '../db/schema'
import {
  loadDfeCompanyOwnership,
  resolveDfeOwnerCompanyId,
  type DfeCompanyOwnership,
} from './dfe-ownership'

import type { DfeDirecao, DfeDirecaoPasta } from '../../../shared/dfe-direcao'
import { resolveDfeDirecaoPasta, emitenteCnpjFromChaveDigits } from '../../../shared/dfe-direcao'
import { sanitizeFileName } from '../files/storage'
import { ufCodigoIbgeOuNulo } from './dfe-uf'
import {
  classifySefazOutcome,
  type DfeSefazOutcomeCode,
  type DfeSefazRetry,
} from './dfe-sync-outcome'

export interface SyncResult {
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  erro?: string
  /** XML bruto do último lote — apenas em memória/temporário, nunca em log. */
  raw?: string
  /** Contabilidade do inbox: recebidos = docsNovos+docsUpgrade+eventosNovos+duplicados+quarentena. */
  qtdRecebidos?: number
  qtdDocsNovos?: number
  qtdDocsUpgrade?: number
  qtdDuplicados?: number
  qtdQuarentena?: number
  /** Contadores por direção nesta consulta (AMBAS entra nos dois totais). */
  qtdEntradas?: number
  qtdSaidas?: number
  /** `true` quando a fatia (`maxBatches`) terminou com lote cheio pendente. */
  hasMoreBatches?: boolean
  batchesProcessed?: number
}

/** Erro determinístico de classificação: o item vai para quarentena (raw preservado) e o NSU avança. */
export class DfeQuarantineError extends Error {
  readonly reasonCode: string
  readonly chaveAcesso: string | null
  constructor(reasonCode: string, message: string, chaveAcesso?: string | null) {
    super(message)
    this.name = 'DfeQuarantineError'
    this.reasonCode = reasonCode
    this.chaveAcesso = chaveAcesso ?? null
  }
}

export interface SyncOptions {
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  backoffMs?: number
  onBatchLocated?: (count: number, cStat: string) => void
  /** Cursor NSU real após cada lote: base da % e do ETA verdadeiros na UI. */
  onNsuProgress?: (nsu: { ultNsu: string; maxNsu: string; startNsu: string }) => void
  onDocumentSaved?: (doc: docRepo.DfeDocument) => void
  onQuarantined?: (item: inboxRepo.DfeInboxItem, reasonCode: string) => void
  /** Teto de lotes `distNSU` nesta invocação (0/undefined = drenar tudo). Fatias permitem retomada justa. */
  maxBatches?: number
  /** Jobs de PDF processados ao fim do sync (default 100). */
  pdfJobsPerSync?: number
  /**
   * Executor do pool DF-e para renderizar os PDFs do fim do sync em worker
   * (ausente = inline atual, fallback permanente). Quem orquestra (Worker
   * Bot) passa o pool; ações manuais seguem inline e a fila é drenada depois.
   */
  verifyExecutor?: DfeVerifyExecutor
  /**
   * Origem da coleta p/ trilha em `dfe_sync_logs` (ex.: 'manual', 'manual-all',
   * 'worker', 'boot'). Retrocompatível/opcional: quem chama decide; o núcleo
   * só usa 'desconhecida' quando ninguém passa.
   */
  origem?: string
}

export interface DfeProgressEvent {
  phase: 'locating' | 'saving' | 'completed' | 'throttled' | 'error'
  locatedCount: number
  savedCount: number
  /** Cursor NSU real da empresa atual (base da % verdadeira, não heurística). */
  ultNsu?: string
  maxNsu?: string
  startNsu?: string
  currentCompanyId?: string
  currentCompanyName: string
  currentCnpj: string
  processedCompanies: number
  totalCompanies: number
  currentCompanyIndex?: number
  cStat?: string
  message: string
}

export interface SyncAllCompanyItemResult {
  companyId: string
  companyName: string
  cnpj: string
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  status: 'completed' | 'throttled' | 'no_certificate' | 'error'
  erro?: string
  /** Classificação determinística do desfecho deste CNPJ (ver dfe-sync-outcome). */
  outcome?: DfeSefazOutcomeCode
  retry?: DfeSefazRetry
  /** Motivo curto/sanitizado — nunca confundir pulo local com 656 real. */
  detalhe?: string
}

export interface SyncAllResult {
  totalCompanies: number
  processedCompanies: number
  locatedCount: number
  savedCount: number
  eventosCount: number
  throttledCount: number
  results: SyncAllCompanyItemResult[]
}

export interface SyncAllOptions {
  companyId?: string | null
  ambiente?: 'producao' | 'homologacao'
  rootPath?: string
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  companyDelayMs?: number
  onProgress?: (event: DfeProgressEvent) => void
  onCompanyChanged?: (companyId: string) => void
  /** Test seam / vault-wide: resolve todos os transports por empresa. */
  resolveTransports?: (companyId: string) => DfeTransport[] | Promise<DfeTransport[]>
  /** Fatia por empresa nesta ronda (lotes `distNSU`); o restante continua nas rondas seguintes. */
  maxBatchesPerCompany?: number
  pdfJobsPerSync?: number
  /** Executor do pool DF-e propagado a cada `syncCompany` (ausente = inline). */
  verifyExecutor?: DfeVerifyExecutor
  /** Origem propagada a cada `syncCompany` e aos logs de desfecho (ex.: 'manual-all'). Default 'desconhecida'. */
  origem?: string
}

const RUNNING_LOCKS = new Set<string>()

export function sanitizeError(err: unknown, cnpj: string): string {
  let msg = err instanceof Error ? err.message : String(err)
  const digits = (cnpj ?? '').replace(/\D/g, '')
  if (digits) msg = msg.split(digits).join('[REDACTED]')
  // F1: mesma máscara do sanitizador do portal/serviço para chave de acesso.
  msg = msg.replace(/\b\d{44}\b/g, '[REDACTED]').replace(/\b\d{14}\b/g, '[REDACTED]')
  return msg.slice(0, 1000)
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

/** NSU normalizado para comparação numérica (pad-15). */
function padNsu15(v: string | null | undefined): string {
  return onlyDigits(v).padStart(15, '0')
}

function cmpNsu(a: string | null | undefined, b: string | null | undefined): number {
  const x = BigInt(padNsu15(a))
  const y = BigInt(padNsu15(b))
  return x < y ? -1 : x > y ? 1 : 0
}

/** Raiz-8 de um CNPJ (14 dígitos) — identifica o titular (matriz/filiais). */
function raiz8Cnpj(digits: string): string | null {
  return digits.length === 14 ? digits.slice(0, 8) : null
}

/**
 * Direção usada SOMENTE para contar a coleta (qtdEntradas/qtdSaidas do log):
 * 1) se o upsert retornou `savedDoc.direcao` enriquecida, ela prevalece;
 * 2) sem direção enriquecida no retorno, deduz dos polos parseados + CNPJ
 *    consultado: emitente == consultado, emitente filial (mesma raiz-8) do
 *    consultado ou emitente ∈ CNPJs da empresa ⇒ polo de SAÍDA;
 *    destinatário/tomador/autXML == consultado/empresa (ou mesma raiz-8)
 *    ⇒ polo de ENTRADA; emitente-empresa sem polo de entrada ⇒ SAÍDA;
 *    nos demais casos alcançados após a guarda de atribuição o vínculo é de
 *    ENTRADA (inclusive resumo sem `<dest>`: entrada inferida pela consulta).
 */
function direcaoParaContagem(args: {
  direcao?: string | null
  emitenteD: string
  destinatarioD: string
  tomadorD: string
  autXmlD: string[]
  consultedDigits: string
  companyCnpjs: Set<string>
}): DfeDirecao {
  const d = args.direcao
  if (d === 'ENTRADA' || d === 'SAIDA' || d === 'AMBAS' || d === 'INDETERMINADA') return d
  const mesmoTitular = (a: string, b: string): boolean => {
    const ra = raiz8Cnpj(a)
    const rb = raiz8Cnpj(b)
    return Boolean(ra && rb && ra === rb)
  }
  const emitenteEhEmpresa = Boolean(
    args.emitenteD &&
    (args.emitenteD === args.consultedDigits ||
      args.companyCnpjs.has(args.emitenteD) ||
      mesmoTitular(args.emitenteD, args.consultedDigits)),
  )
  const entradaD = args.destinatarioD || args.tomadorD
  const entradaEhEmpresa = Boolean(
    (entradaD &&
      (entradaD === args.consultedDigits ||
        args.companyCnpjs.has(entradaD) ||
        mesmoTitular(entradaD, args.consultedDigits))) ||
    args.autXmlD.some(
      (x) =>
        x === args.consultedDigits ||
        args.companyCnpjs.has(x) ||
        mesmoTitular(x, args.consultedDigits),
    ),
  )
  if (emitenteEhEmpresa && entradaEhEmpresa) return 'AMBAS'
  if (emitenteEhEmpresa) return 'SAIDA'
  return 'ENTRADA'
}

/**
 * Direção da PASTA de arquivamento (ENTRADA/SAIDA) pela perspectiva da
 * empresa: recebida (tomador/destinatária) ⇒ ENTRADA; emitida ⇒ SAIDA.
 * Usa a mesma regra compartilhada da Central (`resolveDfeDirecaoPasta`).
 */
function direcaoPastaParaArquivamento(args: {
  chaveAcesso: string
  emitenteD: string
  destinatarioD: string
  tomadorD: string
  autXmlD: string[]
  consultedDigits: string
  companyCnpjs: Set<string>
}): DfeDirecaoPasta {
  return resolveDfeDirecaoPasta(
    {
      chaveAcesso: args.chaveAcesso,
      emitenteCnpj: args.emitenteD,
      destinatarioCnpj: args.destinatarioD,
      tomadorCnpj: args.tomadorD,
      companyCnpj: args.consultedDigits,
      consultaCnpj: args.consultedDigits,
      autXmlCnpjs: args.autXmlD,
    },
    undefined,
    args.companyCnpjs,
  )
}

/**
 * Terceiros autorizados (`<autXML>` CNPJ/CPF) extraídos do XML por regex —
 * sem depender do parser. O bloco pode trazer o texto direto (CT-e/MDF-e) ou
 * `<CNPJ>/<CPF>` dentro (NF-e).
 */
function extractAutXmlDigits(xml: string): string[] {
  const out = new Set<string>()
  const re = /<(?:\w+:)?autXML\b[^>]*>([\s\S]*?)<\/(?:\w+:)?autXML>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    const d = onlyDigits(m[1] ?? '')
    if (d.length === 11 || d.length === 14) out.add(d)
  }
  return [...out]
}

/**
 * CNPJs da empresa: cadastro + certificados com vínculo explícito
 * (matriz/filial autorizada). Não inclui NSU control nem autXML: ter
 * consultado um CNPJ não torna a empresa dona de documento nenhum.
 */
export function companyCnpjSet(
  db: AppDatabase,
  companyId: string,
  ownership: DfeCompanyOwnership = loadDfeCompanyOwnership(db),
): Set<string> {
  return new Set(ownership.byCompany.get(companyId) ?? [])
}

/**
 * Empresa dona do documento pelos polos reais. `<autXML>` não é polo e a
 * raiz-8 sem vínculo explícito não conta: o documento pertence a quem é
 * emitente, destinatário, tomador, remetente, expedidor ou recebedor.
 * Prefere a empresa da consulta quando ela é dona de um polo; senão devolve a
 * empresa cadastrada dona do primeiro polo (nunca arquiva em quem só consultou).
 */
function resolveDocOwner(args: {
  ownership: DfeCompanyOwnership
  companyId: string
  emitenteD: string
  destinatarioD: string
  tomadorD: string
  remetenteD?: string
  expedidorD?: string
  recebedorD?: string
}): string | null {
  return resolveDfeOwnerCompanyId(
    args.ownership,
    [
      args.emitenteD,
      args.destinatarioD,
      args.tomadorD,
      args.remetenteD,
      args.expedidorD,
      args.recebedorD,
    ],
    args.companyId,
  )
}

/** Máscara de chave para logs (nunca a chave completa). */
function maskChave(chaveAcesso: string): string {
  const d = onlyDigits(chaveAcesso)
  if (d.length < 8) return '[CHAVE]'
  return `${d.slice(0, 6)}...${d.slice(-4)}`
}

const URLS = {
  producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
}

/**
 * Código IBGE da UF do cliente para o `cUFAutor`. `null` quando o cadastro não
 * tem UF: o campo é opcional e é melhor omiti-lo do que afirmar SP.
 */
export function companyUfCode(db: AppDatabase, companyId: string): string | null {
  try {
    const row = db.select({ uf: clients.uf }).from(clients).where(eq(clients.id, companyId)).get()
    return ufCodigoIbgeOuNulo(row?.uf)
  } catch {
    return null
  }
}

function nowMs(now: SyncOptions['now']): number {
  if (typeof now === 'function') return (now as () => number)()
  if (typeof now === 'number') return now
  return Date.now()
}

export function resolveClientFolder(db: AppDatabase, companyId: string): string {
  try {
    const row = db.select().from(clientFolders).where(eq(clientFolders.clientId, companyId)).get()
    if (row?.relativePath) return row.relativePath
  } catch {
    /* ignore */
  }
  try {
    const client = db.select().from(clients).where(eq(clients.id, companyId)).get()
    if (client?.name) return sanitizeFileName(client.name)
  } catch {
    /* ignore */
  }
  return companyId
}

export function buildDfeSubDir(
  clientFolder: string,
  modelo: string,
  dataEmissao: string | null,
  numero: string | null,
  ext: 'PDF' | 'XML',
  direcao: DfeDirecaoPasta,
): string {
  void dataEmissao
  void numero
  // NF-e mantém o rótulo `NF <modelo>`; CT-e/MDF-e/GTV-e usam o nome do modelo.
  const modeloLabel =
    modelo === '57'
      ? 'CT-e 57'
      : modelo === '67'
        ? 'CT-e OS 67'
        : modelo === '58'
          ? 'MDF-e 58'
          : modelo === '64'
            ? 'GTV-e 64'
            : `NF ${modelo || '55'}`
  // Padrão de arquivamento (decisão do dono, 2027-01-02):
  // EMPRESA\DEPARTAMENTOS\DEPARTAMENTO FISCAL\NOTAS FISCAIS\<MODELO>\<ENTRADA|SAIDA>\<XML|PDF>
  // com o arquivo nomeado pelo número da nota (`NF N°<numero>.xml|pdf`).
  return [
    clientFolder,
    'DEPARTAMENTOS',
    'DEPARTAMENTO FISCAL',
    'NOTAS FISCAIS',
    modeloLabel,
    // Direção fiscal: nota recebida (empresa tomadora/destinatária) em
    // ENTRADA; emitida pela empresa em SAIDA.
    direcao,
    ext,
  ].join('\\\\')
}

/**
 * Subpasta canônica do XML de um EVENTO: a mesma árvore do documento
 * (`<modelo>\<AAAA>\<AAAA-MM>\<ENTRADA|SAIDA>\XML`). Usa o xmlPath do documento
 * quando já existe (o evento acompanha o documento, inclusive em layout
 * legado durante a migração); senão monta pelo modelo da chave, emissão e
 * direção resolvida pelos polos da empresa.
 *
 * Sem isso os eventos caíam em `dfe/<companyId>/` (raiz legada), recriando o
 * layout antigo a cada coleta.
 */
export function resolveDfeEventoSubDir(
  db: AppDatabase,
  companyId: string,
  chaveAcesso: string,
  doc:
    | {
        xmlPath?: string | null
        modelo?: string | null
        dataEmissao?: string | null
        emitenteCnpj?: string | null
        destinatarioCnpj?: string | null
        tomadorCnpj?: string | null
        consultaCnpj?: string | null
      }
    | null
    | undefined,
  direcaoPadrao: DfeDirecaoPasta = 'ENTRADA',
): string {
  const xmlPath = doc?.xmlPath
  if (xmlPath) {
    const dir = path.dirname(xmlPath)
    if (/(?:^|[\\/])XML$/i.test(dir)) return dir
  }
  const companyCnpjs = companyCnpjSet(db, companyId)
  const consulta = onlyDigits(doc?.consultaCnpj) || [...companyCnpjs][0] || ''
  const direcao = doc
    ? resolveDfeDirecaoPasta(
        {
          chaveAcesso,
          emitenteCnpj: doc.emitenteCnpj,
          destinatarioCnpj: doc.destinatarioCnpj,
          tomadorCnpj: doc.tomadorCnpj,
          companyCnpj: consulta,
          consultaCnpj: consulta,
        },
        undefined,
        companyCnpjs,
      )
    : direcaoPadrao
  return buildDfeSubDir(
    resolveClientFolder(db, companyId),
    doc?.modelo || modeloFromChave(chaveAcesso) || '55',
    doc?.dataEmissao ?? new Date().toISOString(),
    null,
    'XML',
    direcao,
  )
}

export function buildDfeFileName(
  numero: string | null,
  ext: 'pdf' | 'xml',
  modelo?: string,
): string {
  const num = (numero ?? '0').replace(/\D/g, '') || '0'
  const prefix =
    modelo === '57' || modelo === '67'
      ? 'CT-e'
      : modelo === '58'
        ? 'MDF-e'
        : modelo === '64'
          ? 'GTV-e'
          : 'NF'
  return `${prefix} N°${num}.${ext}`
}

/** Enfileira os follow-ups duráveis de um documento recém-aplicado (PDF/ciência/completude). */
export function enqueueFollowupJobs(
  db: AppDatabase,
  doc: docRepo.DfeDocument,
  ambiente: 'producao' | 'homologacao',
): void {
  enqueuePdfJob(db, doc, { service: 'nfe', ambiente, priority: 100 })
  const isResumoLike = doc.status === 'RESUMO' || doc.status === 'AGUARDANDO_CIENCIA'
  if (isResumoLike && doc.modelo === '55') {
    jobsRepo.enqueue(db, {
      jobType: 'completude_chave',
      companyId: doc.companyId,
      dedupeKey: jobsRepo.completudeJobDedupeKey(doc.companyId, doc.chaveAcesso),
      chaveAcesso: doc.chaveAcesso,
      dfeDocumentId: doc.id,
      service: 'nfe',
      ambiente,
      priority: 60,
    })
  }
  // Ciência só para destinatário/tomador/autorizado (nunca resumo de SAÍDA:
  // esse vai direto à completude por chave, enfileirada acima).
  if (
    doc.status === 'RESUMO' &&
    doc.modelo === '55' &&
    isCienciaEligibleDoc(doc, doc.consultaCnpj ?? '')
  ) {
    const issuedMs = doc.dataEmissao ? Date.parse(doc.dataEmissao) : NaN
    const ageDays = Number.isFinite(issuedMs)
      ? (Date.now() - issuedMs) / 86_400_000
      : Number.POSITIVE_INFINITY
    jobsRepo.enqueue(db, {
      jobType: 'ciencia',
      companyId: doc.companyId,
      dedupeKey: jobsRepo.cienciaJobDedupeKey(doc.companyId, doc.chaveAcesso, '210210'),
      chaveAcesso: doc.chaveAcesso,
      dfeDocumentId: doc.id,
      service: 'nfe',
      ambiente,
      // Dentro da janela de 10 dias a ciência libera o XML pela distribuição (barato).
      priority: ageDays <= 10 ? 10 : 50,
    })
  }
}

export async function syncCompany(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
  options?: SyncOptions,
): Promise<SyncResult> {
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const intervalMs = options?.intervalMs ?? 1000
  const backoffMs = options?.backoffMs ?? 60 * 60_000
  const now = () => nowMs(options?.now)
  // Origem da trilha: decisão do chamador (handlers/worker); o núcleo nunca
  // inventa outra além deste default quando ninguém passa.
  const origemColeta = options?.origem ?? 'desconhecida'
  const cnpjConsultaLog = onlyDigits(cnpj) || cnpj
  const key = `${companyId}::${cnpj}`

  if (RUNNING_LOCKS.has(key)) {
    return {
      cStat: '999',
      qtdDocumentos: 0,
      qtdEventos: 0,
      erro: 'sync already running for this cnpj',
    }
  }
  RUNNING_LOCKS.add(key)
  try {
    // Eventos que chegaram antes da nota (ou de rodadas antigas) convergem o
    // status antes de buscar mais. Best-effort: nunca bloqueia a consulta.
    try {
      reconciliarEventosPendentesDfe(db, 200)
    } catch {
      /* reconciliação é acessória */
    }
    await Promise.resolve()
    const started = now()
    // Garante a linha de controle (no ambiente DESTA coleta) antes do claim.
    if (!nsuRepo.get(db, companyId, cnpj, ambiente)) {
      nsuRepo.upsert(db, companyId, cnpj, { status: 'idle' }, ambiente)
    }
    const ctrl = nsuRepo.get(db, companyId, cnpj, ambiente)!
    if (ctrl.status === 'running') {
      // Cura lock preso se estiver velho (TTL 10 min) — antes de desistir.
      const updatedMs = Date.parse(ctrl.updatedAt)
      const ttl = 10 * 60 * 1000
      if (!Number.isFinite(updatedMs) || now() - updatedMs >= ttl) {
        nsuRepo.upsert(
          db,
          companyId,
          cnpj,
          {
            status: 'idle',
            lastError: 'lock orfao curado no syncCompany',
          },
          ambiente,
        )
      } else {
        return {
          cStat: '999',
          qtdDocumentos: 0,
          qtdEventos: 0,
          erro: 'sync already running for this cnpj',
        }
      }
    }
    if (ctrl.status === 'backoff') {
      const until = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
      if (ctrl.backoffUntil && Number.isFinite(until) && until > now()) {
        return { cStat: '', qtdDocumentos: 0, qtdEventos: 0, erro: 'backoff' }
      }
    }

    nsuRepo.upsert(db, companyId, cnpj, { status: 'running' }, ambiente)

    const ultInicio = ctrl.ultNsu
    let ultNsu = ctrl.ultNsu
    let maxNsu = ctrl.maxNsu
    let qtdDocs = 0
    let qtdEv = 0
    let failedDocs = 0
    let qtdRecebidos = 0
    let qtdDocsNovos = 0
    let qtdDocsUpgrade = 0
    let qtdDuplicados = 0
    let qtdQuarentena = 0
    let batchesProcessed = 0
    let hasMoreBatches = false
    // Contadores por direção da coleta (eventos NÃO contam). ENTRADA→entradas,
    // SAIDA→saidas, AMBAS→ambos (contador próprio), INDETERMINADA→nenhum.
    // Os campos persistidos qtdEntradas/qtdSaidas incluem AMBAS nos DOIS
    // totais (espelha matchesDfeDirecao/entradaCount/saidaCount: AMBAS cai no
    // filtro de entrada e no de saída), mas o documento continua 1 distinto
    // em qtdDocumentos — ver qtdsDirecaoLog().
    let qtdEntradas = 0
    let qtdSaidas = 0
    let qtdAmbas = 0
    const contarDirecaoColeta = (direcao: DfeDirecao): void => {
      if (direcao === 'ENTRADA') qtdEntradas++
      else if (direcao === 'SAIDA') qtdSaidas++
      else if (direcao === 'AMBAS') qtdAmbas++
      // INDETERMINADA: nenhum contador
    }
    const qtdsDirecaoLog = () => ({
      qtdEntradas: qtdEntradas + qtdAmbas,
      qtdSaidas: qtdSaidas + qtdAmbas,
    })
    // Drenagem: `drainedViaPending` = já continuou uma rodada por ultNSU<maxNSU;
    // `confirmationDone` = a consulta final de confirmação (esperando 137) já foi feita.
    let drainedViaPending = false
    let confirmationDone = false
    let infraError: string | undefined
    let lastCStat = ''
    let lastRaw: string | undefined
    let erro: string | undefined
    const accounting = () => ({
      recebidos: qtdRecebidos,
      docsNovos: qtdDocsNovos,
      docsUpgrade: qtdDocsUpgrade,
      duplicados: qtdDuplicados,
      quarentena: qtdQuarentena,
    })
    const syncResultAccounting = () => ({
      qtdRecebidos,
      qtdDocsNovos,
      qtdDocsUpgrade,
      qtdDuplicados,
      qtdQuarentena,
      hasMoreBatches,
      batchesProcessed,
    })

    // Pasta do cliente resolvida uma vez por invocação (caminho quente por documento).
    const clientFolderCached = resolveClientFolder(db, companyId)
    // Propriedade por empresa (cadastro + certificados com vínculo explícito):
    // documentos recebidos são atribuídos à empresa dona de um polo, nunca a
    // quem apenas consultou.
    const ownership = loadDfeCompanyOwnership(db)
    const companyCnpjs = companyCnpjSet(db, companyId, ownership)
    const folderCache = new Map<string, string>([[companyId, clientFolderCached]])
    const folderFor = (id: string): string => {
      const hit = folderCache.get(id)
      if (hit !== undefined) return hit
      const folder = resolveClientFolder(db, id)
      folderCache.set(id, folder)
      return folder
    }
    const cnpjSetCache = new Map<string, Set<string>>([[companyId, companyCnpjs]])
    const cnpjSetFor = (id: string): Set<string> => {
      const hit = cnpjSetCache.get(id)
      if (hit) return hit
      const set = companyCnpjSet(db, id, ownership)
      cnpjSetCache.set(id, set)
      return set
    }
    try {
      let loop = true
      while (loop) {
        const sentUltNsu = ultNsu
        const res = await consultarDistribuicao(
          URLS[ambiente],
          cnpj,
          ultNsu,
          fetchImpl,
          ambiente === 'producao' ? '1' : '2',
          companyUfCode(db, companyId),
        )
        lastCStat = res.cStat
        lastRaw = res.raw
        if (res.cStat === '656') {
          // consumo indevido -> backoff (padrão NT 2014.002: 60 min), não avançar.
          // O xMotivo da SEFAZ distingue as três regras (intervalo de 1h,
          // ultNSU fora de sequência, >20 consultas por hora): guardá-lo é o
          // que permite escolher a ação correta em vez de "reenviar".
          const motivo656 = sanitizeError(res.xMotivo || 'consumo indevido', cnpj).slice(0, 240)
          const erro656 = `656 consumo indevido: ${motivo656}`
          // Não regredir ultNSU/maxNSU: persiste só os valores efetivos atuais.
          nsuRepo.upsert(
            db,
            companyId,
            cnpj,
            {
              ultNsu,
              maxNsu,
              lastError: erro656,
              status: 'backoff',
              backoffUntil: new Date(now() + backoffMs).toISOString(),
            },
            ambiente,
          )
          logRepo.create(db, {
            companyId,
            ambiente,
            cnpjConsulta: cnpjConsultaLog,
            origem: origemColeta,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...qtdsDirecaoLog(),
            ...accounting(),
            cstat: res.cStat,
            erro: erro656,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: erro656,
            ...syncResultAccounting(),
            ...qtdsDirecaoLog(),
          }
        }
        if (res.cStat === '730') {
          // ultNSU anterior à janela disponível: espelha o recovery do CT-e/MDF-e
          // (dfe-sync-servico.ts: reposiciona para NSUMin-1), mas retorna após
          // reposicionar — a próxima ronda retoma do cursor reposicionado, sem
          // martelar a SEFAZ na mesma invocação. Nunca avança além do reposicionado.
          const minDigits = onlyDigits(res.nsuMin ?? '')
          const target =
            minDigits && BigInt(minDigits) > 0n
              ? (BigInt(minDigits) - 1n).toString().padStart(15, '0')
              : '000000000000000'
          const effMax730 = cmpNsu(maxNsu, res.maxNsu) >= 0 ? maxNsu : res.maxNsu
          const msg730 = sanitizeError(
            new Error(
              `cStat 730: reset NSU para ${target} (NSUMin-1${minDigits ? '' : ', sem NSUMin na resposta: faixa inicial'}): ${res.xMotivo || 'ultNSU anterior à janela disponível'}`,
            ),
            cnpj,
          )
          nsuRepo.upsert(
            db,
            companyId,
            cnpj,
            {
              ultNsu: target,
              maxNsu: effMax730,
              lastError: msg730,
              status: 'error',
            },
            ambiente,
          )
          logRepo.create(db, {
            companyId,
            ambiente,
            cnpjConsulta: cnpjConsultaLog,
            origem: origemColeta,
            ultNsuInicio: ultInicio,
            ultNsuFim: target,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...qtdsDirecaoLog(),
            ...accounting(),
            cstat: res.cStat,
            erro: msg730,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg730,
            ...syncResultAccounting(),
          }
        }
        if (res.cStat === '137') {
          // sem documentos — guarda anti-regressão ANTES de persistir:
          // ultNsu efetivo = max(atual, resposta); idem maxNsu.
          const effUlt137 = cmpNsu(res.ultNsu, ultNsu) >= 0 ? res.ultNsu : ultNsu
          const effMax137 = cmpNsu(res.maxNsu, maxNsu) >= 0 ? res.maxNsu : maxNsu
          ultNsu = effUlt137
          maxNsu = effMax137
          nsuRepo.upsert(
            db,
            companyId,
            cnpj,
            {
              ultNsu: effUlt137,
              maxNsu: effMax137,
              lastSyncAt: new Date(now()).toISOString(),
              lastError: null,
              status: 'idle',
              backoffUntil: null,
            },
            ambiente,
          )
          logRepo.create(db, {
            companyId,
            ambiente,
            cnpjConsulta: cnpjConsultaLog,
            origem: origemColeta,
            ultNsuInicio: ultInicio,
            ultNsuFim: effUlt137,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...qtdsDirecaoLog(),
            ...accounting(),
            cstat: res.cStat,
            erro: null,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            raw: lastRaw,
            ...syncResultAccounting(),
          }
        }

        if (res.cStat !== '138' && res.documentos.length === 0) {
          // Rejeição da SEFAZ (ex.: 472 certificado divergente) NÃO é sucesso:
          // não avança o NSU, registra o erro e permite retry na próxima ronda.
          const msg = `SEFAZ rejeitou a consulta (cStat ${res.cStat || 'sem-cStat'}): ${res.xMotivo || 'sem detalhe'}`
          nsuRepo.upsert(db, companyId, cnpj, { lastError: msg, status: 'error' }, ambiente)
          logRepo.create(db, {
            companyId,
            ambiente,
            cnpjConsulta: cnpjConsultaLog,
            origem: origemColeta,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...qtdsDirecaoLog(),
            ...accounting(),
            cstat: res.cStat,
            erro: msg,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            ...syncResultAccounting(),
          }
        }

        if (res.ultNsu && ultNsu && cmpNsu(res.ultNsu, ultNsu) < 0) {
          // NSU regressivo/poison da SEFAZ: nunca retroceder o cursor (espelha o serviço).
          const msg = `ultNSU regressivo ignorado (${res.ultNsu} < ${ultNsu}) na consulta NF-e`
          nsuRepo.upsert(db, companyId, cnpj, { lastError: msg, status: 'error' }, ambiente)
          logRepo.create(db, {
            companyId,
            ambiente,
            cnpjConsulta: cnpjConsultaLog,
            origem: origemColeta,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            ...qtdsDirecaoLog(),
            ...accounting(),
            cstat: res.cStat,
            erro: msg,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            qtdRecebidos,
            qtdDocsNovos,
            qtdDocsUpgrade,
            qtdDuplicados,
            qtdQuarentena,
            hasMoreBatches,
            batchesProcessed,
          }
        }

        if (res.documentos.length > 0) {
          options?.onBatchLocated?.(res.documentos.length, res.cStat)
        }

        // Inbox durável: grava o raw de cada item e registra ANTES de aplicar.
        // Falha aqui é de infra (disco/DB) e segura o cursor; a reentrega do
        // lote reutiliza os itens já registrados (idempotente por NSU+hash).
        const stagedItems: inboxRepo.DfeInboxItem[] = []
        for (const d of res.documentos) {
          const stored = await saveInboxRawXml(rootPath, {
            companyId,
            service: 'nfe',
            ambiente,
            cnpjConsulta: cnpj,
            nsu: d.nsu || null,
            xml: d.xml,
          })
          stagedItems.push(
            inboxRepo.stage(db, {
              companyId,
              cnpjConsulta: cnpj.replace(/\D/g, ''),
              service: 'nfe',
              ambiente,
              nsu: d.nsu || null,
              schemaName: d.schema || null,
              xmlHash: stored.hash,
              xmlPath: stored.relativePath,
            }),
          )
        }

        // cStat 138 ou docs
        qtdRecebidos += res.documentos.length
        for (let docIdx = 0; docIdx < res.documentos.length; docIdx++) {
          const d = res.documentos[docIdx]!
          const inboxItem = stagedItems[docIdx]!
          if (inboxItem.status === 'applied') {
            qtdDuplicados++
            continue
          }
          if (
            inboxItem.status === 'quarantined' &&
            inboxItem.parserVersion === inboxRepo.DFE_INBOX_PARSER_VERSION
          ) {
            qtdDuplicados++
            continue
          }
          try {
            const nsuDoc = d.nsu
            // Classificação robusta: schema do docZip OU conteúdo do XML.
            // Schema vazio/desconhecido NÃO pode descartar o documento em silêncio.
            const isEventSchema =
              /evento/i.test(d.schema) || /<(?:\w+:)?(?:procEvento|resEvento)\b/i.test(d.xml)
            const isProcSchema =
              /^(?:procNFe|nfeProc|procCTe|cteProc|procCTeOS|cteOSProc|procMDFe|mdfeProc)/i.test(
                d.schema,
              ) || isCompleteDfeXml(d.xml)
            const isResumoSchema = /^(?:resNFe|resNFCe|resCTe|resCTeOS|resMDFe)/i.test(d.schema)
            if (
              !isEventSchema &&
              (isResumoSchema || (!isProcSchema && parseResNFe(d.xml) !== null))
            ) {
              const parsed = parseResNFe(d.xml)
              if (!parsed) {
                throw new DfeQuarantineError(
                  'parse_resumo_null',
                  'resumo ilegível (parse nulo)',
                  null,
                )
              }
              // Formato + DV módulo-11 da chave também para resumo (não assina,
              // mas a chave é a identidade do documento em todo o pipeline).
              const dvResumo = validarChaveDfe(parsed.chaveAcesso)
              if (dvResumo) {
                throw new DfeQuarantineError(
                  dvResumo.motivo,
                  dvResumo.detalhe,
                  dvResumo.chaveAcesso,
                )
              }
              if (parsed) {
                // Atribuição (resumo): a empresa dona vem dos polos reais.
                // Sem <dest>, confia no certificado da própria empresa (o
                // vínculo do certificado é explícito), mas ainda roteia pelo
                // emitente quando ele é de outra empresa cadastrada. autXML
                // não dá posse e raiz-8 sem vínculo não conta.
                const consultedDigits = cnpj.replace(/\D/g, '')
                const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
                const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
                const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
                const autXmlD = [
                  ...extractAutXmlDigits(d.xml),
                  ...((parsed as { autXmlCnpjs?: string[] | null }).autXmlCnpjs ?? []).map(
                    onlyDigits,
                  ),
                ]
                const ownerCompanyId = destD
                  ? resolveDocOwner({
                      ownership,
                      companyId,
                      emitenteD: emitD,
                      destinatarioD: destD,
                      tomadorD: tomD,
                    })
                  : (resolveDocOwner({
                      ownership,
                      companyId,
                      emitenteD: emitD,
                      destinatarioD: '',
                      tomadorD: '',
                    }) ?? companyId)
                if (!ownerCompanyId) {
                  throw new DfeQuarantineError(
                    'attribution_mismatch',
                    'documento sem vínculo com o CNPJ consultado (resumo)',
                    parsed.chaveAcesso,
                  )
                }
                const ownerCnpjs = cnpjSetFor(ownerCompanyId)
                const clientFolder = folderFor(ownerCompanyId)
                const xmlSubDir = buildDfeSubDir(
                  clientFolder,
                  parsed.modelo,
                  parsed.dataEmissao,
                  parsed.numero,
                  'XML',
                  direcaoPastaParaArquivamento({
                    chaveAcesso: parsed.chaveAcesso,
                    emitenteD: emitD,
                    destinatarioD: destD,
                    tomadorD: tomD,
                    autXmlD,
                    consultedDigits,
                    companyCnpjs: ownerCnpjs,
                  }),
                )
                const xmlFileName = buildDfeFileName(parsed.numero, 'xml')
                const stored = await saveRawXml(
                  rootPath,
                  ownerCompanyId,
                  parsed.chaveAcesso,
                  d.xml,
                  {
                    subDir: xmlSubDir,
                    fileName: xmlFileName,
                  },
                )
                // PDF fora do caminho crítico: enfileirado para a fila de PDF
                // (processada ao fim do sync com limite e nas rondas do worker).
                const existedBefore = docRepo.getByChaveRaw(db, ownerCompanyId, parsed.chaveAcesso)
                const savedDoc = docRepo.upsert(
                  db,
                  {
                    companyId: ownerCompanyId,
                    chaveAcesso: parsed.chaveAcesso,
                    modelo: parsed.modelo,
                    tipo: parsed.tipo,
                    nsu: nsuDoc,
                    status: parsed.status,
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
                    consultaCnpj: consultedDigits,
                    parserVersion: inboxRepo.DFE_INBOX_PARSER_VERSION,
                    pdfStatus: existedBefore?.pdfStatus === 'ok' ? 'ok' : 'pendente',
                    rawResumoJson: JSON.stringify(parsed.raw),
                  },
                  { fast: true },
                )
                inboxRepo.markApplied(db, inboxItem.id)
                qtdDocs++
                if (existedBefore) qtdDocsUpgrade++
                else qtdDocsNovos++
                // O log de direção é da consulta; documento roteado para outra
                // empresa não infla ENTRADA/SAÍDA desta.
                if (ownerCompanyId === companyId) {
                  contarDirecaoColeta(
                    direcaoParaContagem({
                      direcao: savedDoc.direcao,
                      emitenteD: emitD,
                      destinatarioD: destD,
                      tomadorD: tomD,
                      autXmlD,
                      consultedDigits,
                      companyCnpjs: ownerCnpjs,
                    }),
                  )
                }
                enqueueFollowupJobs(db, savedDoc, ambiente)
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (!isEventSchema && isProcSchema) {
              // Ponto único: formato/DV, DOCTYPE/limites, parse, XMLDSig e posse.
              // Documento completo sem assinatura válida vai para quarentena.
              const validado = validarXmlDfe({
                db,
                companyId,
                xml: d.xml,
                posse: 'polos',
                posseEmpresa: 'qualquer',
              })
              if (!validado.ok || validado.tipo !== 'documento') {
                throw validado.ok
                  ? new DfeQuarantineError('nao_classificavel', 'documento completo esperado', null)
                  : new DfeQuarantineError(
                      motivoQuarentenaDfe(validado.motivo),
                      validado.detalhe,
                      validado.chaveAcesso,
                    )
              }
              const parsed = validado.resumo
              if (parsed) {
                // Guarda de atribuição (completo): algum polo (emitente/
                // destinatário/tomador/autXML) precisa casar com o consultado,
                // o emitente precisa ser CNPJ da empresa ou filial (raiz-8);
                // senão o documento é de terceiro total e NÃO pode ser
                // arquivado na empresa consultada (quarentena).
                const consultedDigits = cnpj.replace(/\D/g, '')
                const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
                const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
                const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
                const autXmlD = [
                  ...extractAutXmlDigits(d.xml),
                  ...((parsed as { autXmlCnpjs?: string[] | null }).autXmlCnpjs ?? []).map(
                    onlyDigits,
                  ),
                ]
                const ownerCompanyId = resolveDocOwner({
                  ownership,
                  companyId,
                  emitenteD: emitD,
                  destinatarioD: destD,
                  tomadorD: tomD,
                  remetenteD: onlyDigits(parsed.remetenteCnpj),
                  expedidorD: onlyDigits(parsed.expedidorCnpj),
                  recebedorD: onlyDigits(parsed.recebedorCnpj),
                })
                if (!ownerCompanyId) {
                  throw new DfeQuarantineError(
                    'attribution_mismatch',
                    'documento sem vínculo com o CNPJ consultado (completo)',
                    parsed.chaveAcesso,
                  )
                }
                const ownerCnpjs = cnpjSetFor(ownerCompanyId)
                const clientFolder2 = folderFor(ownerCompanyId)
                const xmlSubDir2 = buildDfeSubDir(
                  clientFolder2,
                  parsed.modelo,
                  parsed.dataEmissao,
                  parsed.numero,
                  'XML',
                  direcaoPastaParaArquivamento({
                    chaveAcesso: parsed.chaveAcesso,
                    emitenteD: emitD,
                    destinatarioD: destD,
                    tomadorD: tomD,
                    autXmlD,
                    consultedDigits,
                    companyCnpjs: ownerCnpjs,
                  }),
                )
                const xmlFileName2 = buildDfeFileName(parsed.numero, 'xml')
                // PDF fora do caminho crítico: fila de PDF ao fim do sync/worker.
                const existing = docRepo.getByChaveRaw(db, ownerCompanyId, parsed.chaveAcesso)
                // Gravação por repositório (XML+hash) e status pela política.
                const { doc: savedDoc } = await persistirDocumentoDfe({
                  db,
                  rootPath,
                  companyId: ownerCompanyId,
                  xml: d.xml,
                  validado,
                  subDir: xmlSubDir2,
                  fileName: xmlFileName2,
                  nsu: nsuDoc,
                  consultaCnpj: consultedDigits,
                })
                inboxRepo.markApplied(db, inboxItem.id)
                qtdDocs++
                if (existing) qtdDocsUpgrade++
                else qtdDocsNovos++
                if (ownerCompanyId === companyId) {
                  contarDirecaoColeta(
                    direcaoParaContagem({
                      direcao: savedDoc.direcao,
                      emitenteD: emitD,
                      destinatarioD: destD,
                      tomadorD: tomD,
                      autXmlD,
                      consultedDigits,
                      companyCnpjs: ownerCnpjs,
                    }),
                  )
                }
                enqueueFollowupJobs(db, savedDoc, ambiente)
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (isEventSchema) {
              const ev = parseEvento(d.xml)
              if (!ev) {
                throw new DfeQuarantineError(
                  'parse_evento_null',
                  'evento ilegível (parse nulo)',
                  null,
                )
              }
              const safeEvName = `${ev.chaveAcesso}-ev-${ev.tpEvento}-${(nsuDoc || '1').replace(/\D/g, '') || '1'}`
              // Evento segue o dono do documento (ou o emitente da chave),
              // nunca a empresa do certificado que só consultou.
              const docDaChave = docRepo.getByChaveAnyCompany(db, ev.chaveAcesso)
              const emitenteDaChave = emitenteCnpjFromChaveDigits(ev.chaveAcesso)
              const eventCompanyId =
                docDaChave?.companyId ??
                resolveDfeOwnerCompanyId(ownership, [emitenteDaChave], companyId) ??
                companyId
              const ddoc = docRepo.getByChave(db, eventCompanyId, ev.chaveAcesso)
              // Absorção única via ponto de ingestão: XMLDSig do evento,
              // dedupe (chave|tipo|sequência), XML arquivado uma vez, vínculo
              // com a nota e status atualizado pela política (cancelamento).
              // Evento sem nota fica pendente e é reaplicado quando ela chegar.
              const ingestao = await ingerirEventoDfe({
                db,
                companyId: eventCompanyId,
                xml: d.xml,
                posse: 'evento',
                chaveEsperada: ev.chaveAcesso,
                rootPath,
                subDir: resolveDfeEventoSubDir(db, eventCompanyId, ev.chaveAcesso, ddoc),
                fileName: `${safeEvName}.xml`,
                nsu: nsuDoc,
                dfeDocumentId: ddoc?.id ?? null,
              })
              if (!ingestao.ok) {
                throw new DfeQuarantineError(
                  motivoQuarentenaDfe(ingestao.motivo),
                  ingestao.detalhe,
                  ingestao.chaveAcesso,
                )
              }
              if (ingestao.absorvido.novo) qtdEv++
              else qtdDuplicados++
              inboxRepo.markApplied(db, inboxItem.id)
            } else {
              // Documento não classificável (schema/XML desconhecidos): quarentena
              // com o raw preservado no inbox — nunca descartar em silêncio nem
              // travar a fila inteira atrás de um item ilegível.
              throw new DfeQuarantineError(
                'unclassified_document',
                `documento não classificável (schema=${d.schema || 'vazio'})`,
                null,
              )
            }
          } catch (err) {
            if (err instanceof DfeQuarantineError) {
              inboxRepo.markQuarantined(db, inboxItem, {
                reasonCode: err.reasonCode,
                reasonMessage: err.message,
                chaveAcesso: err.chaveAcesso,
              })
              qtdQuarentena++
              options?.onQuarantined?.(inboxItem, err.reasonCode)
            } else {
              // Falha de infra (disco/DB): NÃO quarentena silenciosa — o item
              // fica `received` no inbox, o NSU é retido e a reentrega do lote
              // reaplica apenas o que faltou.
              failedDocs++
              infraError = sanitizeError(err, cnpj)
              inboxRepo.recordAttemptFailure(db, inboxItem.id, infraError)
            }
          }
        }

        // Avançar NSU apenas após o lote aplicado (ou em quarentena com raw
        // preservado). Falha de infra retém o cursor para a reentrega reaplicar
        // somente os itens ainda `received` no inbox.
        if (failedDocs > 0) {
          infraError =
            infraError ?? `${failedDocs} documento(s) falharam (infra); NSU mantido para retry`
          nsuRepo.upsert(
            db,
            companyId,
            cnpj,
            {
              lastError: infraError,
              status: 'error',
            },
            ambiente,
          )
          loop = false
        } else {
          ultNsu = res.ultNsu || ultNsu
          maxNsu = res.maxNsu || maxNsu
          nsuRepo.upsert(db, companyId, cnpj, { ultNsu, maxNsu }, ambiente)
          batchesProcessed++
          options?.onNsuProgress?.({ ultNsu, maxNsu, startNsu: ultInicio })

          // controle de requisição: pequeno intervalo para não sobrecarregar SEFAZ
          await sleep(intervalMs)
          // Drenagem por NSU (não por tamanho de lote): continua enquanto
          // ultNSU < maxNSU (comparação numérica pad-15), qualquer que seja o
          // tamanho do lote (lote pequeno com ult<max ainda tem pendentes;
          // lote cheio com ult==max é fim de fila). Para em 137 (acima), em
          // ult>=max ou em lote vazio sem progresso.
          const reachedEnd = cmpNsu(ultNsu, maxNsu) >= 0
          // Sem progresso de ultNSU: lote vazio travado ou reentrega idêntica —
          // parar em vez de redesenhar a mesma consulta para sempre.
          const noProgress = cmpNsu(ultNsu, sentUltNsu) <= 0
          const sliceCeilingHit =
            (options?.maxBatches ?? 0) > 0 && batchesProcessed >= (options?.maxBatches ?? 0)
          if (noProgress) {
            loop = false
          } else if (!reachedEnd) {
            if (sliceCeilingHit) {
              // Teto da fatia com ult<max: há mais lotes — sinaliza retomada
              // sem marcar fim de fila.
              hasMoreBatches = true
              loop = false
            } else {
              drainedViaPending = true
            }
          } else if (drainedViaPending && !confirmationDone) {
            // Drenagem multi-lote chegou ao fim nesta invocação: uma última
            // consulta para obter o cStat 137 final (zera o erro no ramo 137).
            // Não é lote de dados: o teto da fatia não se aplica a ela.
            confirmationDone = true
          } else {
            loop = false
          }
        }
      }

      if (failedDocs > 0) {
        infraError =
          infraError ?? `${failedDocs} documento(s) falharam (infra); NSU mantido para retry`
        nsuRepo.upsert(
          db,
          companyId,
          cnpj,
          {
            lastError: infraError,
            status: 'error',
          },
          ambiente,
        )
      } else {
        nsuRepo.upsert(
          db,
          companyId,
          cnpj,
          {
            ultNsu,
            maxNsu,
            lastSyncAt: new Date(now()).toISOString(),
            lastError: null,
            status: 'idle',
            backoffUntil: null,
          },
          ambiente,
        )
      }
      logRepo.create(db, {
        companyId,
        ambiente,
        cnpjConsulta: cnpjConsultaLog,
        origem: origemColeta,
        ultNsuInicio: ultInicio,
        ultNsuFim: ultNsu,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        ...qtdsDirecaoLog(),
        ...accounting(),
        cstat: lastCStat || '138',
        erro: failedDocs > 0 ? (infraError ?? 'failed_docs') : null,
        duracaoMs: now() - started,
      })
      if (failedDocs === 0) {
        // PDF é fila separada: processa um lote limitado ao fim do sync
        // (contrato de volumes pequenos) sem bloquear a ingestão em massa.
        try {
          await processPdfJobs(db, rootPath, {
            companyId,
            limit: options?.pdfJobsPerSync ?? 100,
            verifyExecutor: options?.verifyExecutor,
          })
        } catch {
          /* jobs pendentes são drenados pelo Worker Bot */
        }
      }
      return {
        cStat: lastCStat || '138',
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        ...(failedDocs > 0 ? { erro: infraError ?? 'failed_docs' } : {}),
        raw: lastRaw,
        qtdRecebidos,
        qtdDocsNovos,
        qtdDocsUpgrade,
        qtdDuplicados,
        qtdQuarentena,
        ...qtdsDirecaoLog(),
        hasMoreBatches,
        batchesProcessed,
      }
    } catch (e) {
      erro = sanitizeError(e, cnpj)
      try {
        nsuRepo.upsert(db, companyId, cnpj, { lastError: erro, status: 'error' }, ambiente)
      } catch {
        /* ignore */
      }
      try {
        logRepo.create(db, {
          companyId,
          ambiente,
          cnpjConsulta: cnpjConsultaLog,
          origem: origemColeta,
          ultNsuInicio: ultInicio,
          ultNsuFim: ultNsu,
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          ...qtdsDirecaoLog(),
          ...accounting(),
          cstat: lastCStat,
          erro,
          duracaoMs: now() - started,
        })
      } catch {
        /* ignore */
      }
      return {
        cStat: lastCStat,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        erro,
        qtdRecebidos,
        qtdDocsNovos,
        qtdDocsUpgrade,
        qtdDuplicados,
        qtdQuarentena,
        ...qtdsDirecaoLog(),
        hasMoreBatches,
        batchesProcessed,
      }
    }
  } finally {
    RUNNING_LOCKS.delete(key)
  }
}

/**
 * Baixa o XML COMPLETO de um documento pela chave (consChNFe) e o arquiva na
 * pasta estruturada do cliente (XML + PDF). Usado para notas ainda em resumo
 * (ex.: ciência fora do prazo de 10 dias, onde a distribuição só entrega resumo).
 * Retorna true se salvou/atualizou um documento completo.
 */
export type DfeChaveXmlOutcome =
  | 'baixado'
  | 'resumo'
  | 'evento'
  | 'sem-acesso'
  | 'nao-distribuivel'
  | 'consumo-indevido'
  | 'nao-encontrado'
  | 'erro'

export interface FetchCompleteXmlByChaveResult {
  saved: boolean
  cStat: string
  xMotivo?: string
  reason?: string
  documentId?: string
  /** Classificação estável para a fila decidir retry × terminal × backoff. */
  outcome?: DfeChaveXmlOutcome
  /** SEFAZ devolveu só resumo: a nota existe, mas depende de manifestação. */
  resumo?: boolean
  /** SEFAZ devolveu evento (cancelamento/CC-e) em vez da nota. */
  evento?: boolean
}

/**
 * Baixa o XML COMPLETO de um documento pela chave (consChNFe) e o arquiva na
 * pasta estruturada do cliente (XML + PDF). Versão detalhada: devolve o cStat
 * da SEFAZ e o motivo, usada pela recuperação por chave (641 = nota emitida,
 * indisponível pela distribuição; 656 = consumo indevido, backoff).
 */
export interface IngerirXmlCompletoDfeInput {
  db: AppDatabase
  companyId: string
  /** CNPJ do certificado usado na consulta (proveniência). */
  cnpjConsulta: string
  /** Chave pedida: o XML devolvido tem de ser exatamente dela. */
  chaveSolicitada: string
  xml: string
  nsu?: string | null
  rootPath: string
  ambiente: 'producao' | 'homologacao'
}

export interface IngerirXmlCompletoDfeResult {
  saved: boolean
  documentId?: string
  reason?: string
  /** Falha determinística do XML: registrada em quarentena, não é retry cego. */
  quarentena?: boolean
  motivo?: string
}

/**
 * Ponto ÚNICO de arquivamento de um XML completo vindo por chave (Distribuição
 * DF-e): valida chave/DV, limites, parse, XMLDSig e posse pelos
 * polos reais pelo módulo `dfe-ingestao`; grava XML+hash na pasta estruturada
 * por repositório, projeta o documento (status pela política) e enfileira o
 * PDF. Idempotente: upsert por (empresa, chave) e hash do arquivo.
 */
export async function ingerirXmlCompletoDfe(
  input: IngerirXmlCompletoDfeInput,
): Promise<IngerirXmlCompletoDfeResult> {
  const { db, companyId, xml, rootPath, ambiente } = input
  const chaveAcesso = input.chaveSolicitada.replace(/\D/g, '')
  const consulted = input.cnpjConsulta.replace(/\D/g, '')
  // Ponto único: formato + DV, DOCTYPE/limites, parse seguro, XMLDSig do
  // documento e posse pelos polos reais.
  const validado = validarXmlDfe({
    db,
    companyId,
    xml,
    posse: 'polos',
    chaveEsperada: chaveAcesso,
  })
  if (!validado.ok || validado.tipo !== 'documento') {
    const falha = validado.ok
      ? {
          ok: false as const,
          motivo: 'nao_classificavel' as const,
          detalhe: 'documento completo esperado',
          chaveAcesso,
          quarentena: true,
        }
      : validado
    // Falha de verificação nunca é terminal silenciosa: o XML cru fica em
    // quarentena durável com motivo e pode ser retomado (replay/reabertura).
    await registrarQuarentenaDfe({
      db,
      rootPath,
      companyId,
      service: 'nfe',
      ambiente,
      cnpjConsulta: consulted || chaveAcesso.slice(6, 20),
      nsu: input.nsu ?? null,
      xml,
      falha,
    })
    return {
      saved: false,
      quarentena: true,
      motivo: falha.motivo,
      reason: `${falha.motivo}: ${falha.detalhe}`,
    }
  }
  const parsed = validado.resumo
  const emitD = (parsed.emitenteCnpj ?? '').replace(/\D/g, '')
  const destD = (parsed.destinatarioCnpj ?? '').replace(/\D/g, '')
  const tomD = (parsed.tomadorCnpj ?? '').replace(/\D/g, '')
  const autXmlD = [
    ...extractAutXmlDigits(xml),
    ...((parsed as { autXmlCnpjs?: string[] | null }).autXmlCnpjs ?? []).map(onlyDigits),
  ]
  const ownershipChave = loadDfeCompanyOwnership(db)
  const companyCnpjsChave = companyCnpjSet(db, companyId, ownershipChave)
  const ownerChave = resolveDocOwner({
    ownership: ownershipChave,
    companyId,
    emitenteD: emitD,
    destinatarioD: destD,
    tomadorD: tomD,
    remetenteD: onlyDigits(parsed.remetenteCnpj),
    expedidorD: onlyDigits(parsed.expedidorCnpj),
    recebedorD: onlyDigits(parsed.recebedorCnpj),
  })
  if (ownerChave !== companyId) {
    const falha = {
      ok: false as const,
      motivo: 'documento_de_terceiro' as const,
      detalhe: 'documento de terceiro sem vínculo com o CNPJ consultado',
      chaveAcesso,
      quarentena: true,
    }
    await registrarQuarentenaDfe({
      db,
      rootPath,
      companyId,
      service: 'nfe',
      ambiente,
      cnpjConsulta: consulted || chaveAcesso.slice(6, 20),
      nsu: input.nsu ?? null,
      xml,
      falha,
    })
    return { saved: false, quarentena: true, motivo: falha.motivo, reason: falha.detalhe }
  }
  const clientFolder = resolveClientFolder(db, companyId)
  const xmlSubDir = buildDfeSubDir(
    clientFolder,
    parsed.modelo,
    parsed.dataEmissao,
    parsed.numero,
    'XML',
    direcaoPastaParaArquivamento({
      chaveAcesso: parsed.chaveAcesso,
      emitenteD: emitD,
      destinatarioD: destD,
      tomadorD: tomD,
      autXmlD,
      consultedDigits: consulted,
      companyCnpjs: companyCnpjsChave,
    }),
  )
  const xmlFileName = buildDfeFileName(parsed.numero, 'xml')
  // Gravação por repositório e status pela política (terminal nunca regride).
  const { doc: savedDoc } = await persistirDocumentoDfe({
    db,
    rootPath,
    companyId,
    xml,
    validado,
    subDir: xmlSubDir,
    fileName: xmlFileName,
    nsu: input.nsu || null,
    consultaCnpj: consulted,
  })
  // PDF pela fila (prioridade alta: foi busca dirigida) + completude concluída.
  const pdfService =
    parsed.modelo === '58'
      ? 'mdfe'
      : parsed.modelo === '57' || parsed.modelo === '67'
        ? 'cte'
        : 'nfe'
  enqueuePdfJob(db, savedDoc, { service: pdfService, ambiente, priority: 10 })
  jobsRepo.completeByDedupeKey(db, jobsRepo.completudeJobDedupeKey(companyId, parsed.chaveAcesso))
  try {
    await processPdfJobs(db, rootPath, { companyId, limit: 5 })
  } catch {
    /* PDF pendente é drenado pelo Worker Bot */
  }
  return { saved: true, documentId: savedDoc.id }
}

export interface RetomarQuarentenaResultado {
  ok: boolean
  motivo?: string
  documentId?: string
  /** Houve absorção de evento (novo ou já existente). */
  evento?: boolean
  quarentenaResolvida?: boolean
}

/**
 * RETOMADA de UM item em quarentena (E1): lê o XML cru preservado em
 * `dfe_quarantine.xml_path`, revalida pelo ponto único e, se agora passar,
 * persiste o documento/evento, marca o inbox como aplicado e resolve a
 * quarentena. Em nova falha mantém a quarentena aberta e registra a tentativa
 * (o XML continua durável; nada é apagado).
 *
 * Sem IPC próprio nesta missão: o ponto de ligação é o handler de quarentena
 * (ver relatório) chamando esta função com o id do item.
 */
export async function retomarQuarentenaDfe(
  db: AppDatabase,
  rootPath: string,
  quarantineId: string,
): Promise<RetomarQuarentenaResultado> {
  const q = inboxRepo.getQuarantineById(db, quarantineId)
  if (!q) return { ok: false, motivo: 'quarentena_nao_encontrada' }
  if (q.status !== 'open') return { ok: false, motivo: 'quarentena_ja_resolvida' }

  // Caminho contido na raiz (nunca lê arquivo arbitrário apontado pelo banco).
  const raiz = path.resolve(rootPath)
  const abs = path.isAbsolute(q.xmlPath) ? path.resolve(q.xmlPath) : path.resolve(raiz, q.xmlPath)
  const rel = path.relative(raiz, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, motivo: 'xml_path_fora_da_raiz' }
  }
  let xml: string
  try {
    xml = await fs.readFile(abs, 'utf8')
  } catch {
    return { ok: false, motivo: 'xml_ausente_no_disco' }
  }
  if (!xml.trim()) return { ok: false, motivo: 'xml_vazio_no_disco' }

  const ambiente: 'producao' | 'homologacao' =
    q.ambiente === 'homologacao' ? 'homologacao' : 'producao'
  const raizXml = raizXmlDfe(xml)
  const ehEvento =
    raizXml !== null &&
    /^(?:proceventonfe|proceventocte|proceventocteos|proceventomdfe|evento|eventocte|eventocteos|eventomdfe|envevento|retevento|resevento)$/.test(
      raizXml,
    )

  try {
    if (ehEvento) {
      const ev = parseEvento(xml)
      if (!ev) {
        inboxRepo.recordAttemptFailure(db, q.inboxItemId, 'evento ilegível na retomada')
        return { ok: false, motivo: 'evento_ilegivel' }
      }
      const docDaChave = docRepo.getByChaveAnyCompany(db, ev.chaveAcesso)
      const doc = docDaChave ? docRepo.getById(db, docDaChave.id) : null
      const eventCompanyId =
        doc?.companyId ??
        resolveDfeOwnerCompanyId(
          loadDfeCompanyOwnership(db),
          [emitenteCnpjFromChaveDigits(ev.chaveAcesso)],
          q.companyId,
        ) ??
        q.companyId
      const ing = await ingerirEventoDfe({
        db,
        companyId: eventCompanyId,
        xml,
        posse: 'evento',
        chaveEsperada: ev.chaveAcesso,
        rootPath,
        subDir: resolveDfeEventoSubDir(db, eventCompanyId, ev.chaveAcesso, doc),
        fileName: `${ev.chaveAcesso}-ev-${ev.tpEvento}-retomado.xml`,
        nsu: q.nsu,
        dfeDocumentId: doc?.id ?? null,
      })
      if (!ing.ok) {
        inboxRepo.recordAttemptFailure(db, q.inboxItemId, `${ing.motivo}: ${ing.detalhe}`)
        return { ok: false, motivo: ing.motivo }
      }
      inboxRepo.markApplied(db, q.inboxItemId)
      inboxRepo.resolveQuarantine(db, q.inboxItemId)
      return { ok: true, evento: true, quarentenaResolvida: true }
    }

    const chave = (q.chaveAcesso ?? parseProcNFe(xml)?.chaveAcesso ?? '').replace(/\D/g, '')
    if (!chave) {
      inboxRepo.recordAttemptFailure(db, q.inboxItemId, 'chave ausente na retomada')
      return { ok: false, motivo: 'chave_ausente' }
    }
    const ing = await ingerirXmlCompletoDfe({
      db,
      companyId: q.companyId,
      cnpjConsulta: q.cnpjConsulta,
      chaveSolicitada: chave,
      xml,
      nsu: q.nsu,
      rootPath,
      ambiente,
    })
    if (!ing.saved) {
      inboxRepo.recordAttemptFailure(
        db,
        q.inboxItemId,
        ing.reason ?? ing.motivo ?? 'retomada falhou',
      )
      return { ok: false, motivo: ing.motivo ?? ing.reason ?? 'retomada_falhou' }
    }
    inboxRepo.markApplied(db, q.inboxItemId)
    inboxRepo.resolveQuarantine(db, q.inboxItemId)
    return { ok: true, documentId: ing.documentId, quarentenaResolvida: true }
  } catch (err) {
    const msg = sanitizeError(err, q.cnpjConsulta)
    inboxRepo.recordAttemptFailure(db, q.inboxItemId, msg)
    return { ok: false, motivo: msg.slice(0, 240) }
  }
}

export async function fetchCompleteXmlByChaveDetailed(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  chaveAcesso: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
): Promise<FetchCompleteXmlByChaveResult> {
  const consulted = cnpj.replace(/\D/g, '')
  const modeloDaChave = chaveAcesso.slice(20, 22)
  // consChNFe valida modelo 55 (H122): NFC-e por chave é rejeitada com 618.
  // O XML de NFC-e só entra no acervo por importação.
  if (modeloDaChave !== '55') {
    return {
      saved: false,
      cStat: '',
      outcome: 'nao-distribuivel',
      reason: 'A distribuição por chave (consChNFe) só aceita NF-e modelo 55.',
    }
  }
  // H172: a NF-e nunca é disponibilizada ao emitente. Consultar com o próprio
  // CNPJ emitente só gasta cota e devolve 641.
  if (consulted === chaveAcesso.slice(6, 20)) {
    return {
      saved: false,
      cStat: '641',
      outcome: 'sem-acesso',
      reason:
        'NF-e indisponível para o emitente (641): a distribuição nunca entrega a nota ao próprio emitente.',
    }
  }
  const bloqueio = nsuRepo.emBackoff(db, companyId, consulted, ambiente)
  if (bloqueio) {
    return {
      saved: false,
      cStat: '656',
      outcome: 'consumo-indevido',
      reason: `Backoff de consumo indevido ativo até ${bloqueio}.`,
    }
  }
  const quota = nsuRepo.consumirConsulta(db, companyId, consulted, ambiente)
  if (!quota.permitido) {
    return {
      saved: false,
      cStat: '',
      outcome: 'consumo-indevido',
      reason: 'Orçamento horário de consultas à SEFAZ esgotado para este CNPJ.',
    }
  }
  const res = await consultarPorChave(
    URLS[ambiente],
    cnpj,
    chaveAcesso,
    fetchImpl,
    ambiente === 'producao' ? '1' : '2',
    companyUfCode(db, companyId),
  )
  if (res.cStat === '656') {
    // Backoff compartilhado por CNPJ: nova tentativa antes da hora zeraria a
    // contagem na SEFAZ e reiniciaria o bloqueio (NT 2014.002 §3.11.4.2).
    const until = nsuRepo.registrarBackoff(
      db,
      companyId,
      consulted,
      ambiente,
      Date.now(),
      60 * 60_000,
      `656 consumo indevido (consulta por chave): ${res.xMotivo ?? ''}`,
    )
    return {
      saved: false,
      cStat: '656',
      xMotivo: res.xMotivo,
      outcome: 'consumo-indevido',
      reason: `Consumo indevido (656): aguardando até ${until}.`,
    }
  }
  if (res.cStat === '641') {
    return {
      saved: false,
      cStat: '641',
      xMotivo: res.xMotivo,
      outcome: 'sem-acesso',
      reason:
        'NF-e indisponível para o emitente (641): a distribuição nunca entrega a nota ao próprio emitente.',
    }
  }
  if (res.cStat === '618') {
    return {
      saved: false,
      cStat: '618',
      xMotivo: res.xMotivo,
      outcome: 'nao-distribuivel',
      reason: 'Chave recusada pela distribuição de NF-e (618): modelo diferente de 55.',
    }
  }
  // Sem acesso permanente ou de longo prazo: fora da janela de 90 dias (632),
  // CNPJ sem permissão (640), nota cancelada/denegada (653/654). Insistir só
  // gasta cota; a fila aplica espera longa e a verificação de status cobre o
  // estado fiscal.
  if (['632', '640', '653', '654'].includes(res.cStat)) {
    return {
      saved: false,
      cStat: res.cStat,
      xMotivo: res.xMotivo,
      outcome: 'sem-acesso',
      reason: `Distribuição sem acesso à chave (${res.cStat}): ${res.xMotivo ?? ''}`.trim(),
    }
  }
  if (res.documentos.length === 0) {
    return {
      saved: false,
      cStat: res.cStat,
      xMotivo: res.xMotivo,
      outcome: res.cStat === '137' ? 'nao-encontrado' : 'erro',
      reason:
        res.cStat === '137'
          ? 'Nenhum documento localizado na distribuição.'
          : 'sem documento para a chave',
    }
  }
  let lastReason: string | undefined
  const logCompletudeFalha = (erro: string) => {
    lastReason = erro
    try {
      logRepo.create(db, {
        companyId,
        ambiente,
        cnpjConsulta: consulted,
        // Origem não chega a esta função (completude dirigida por chave):
        // default honesto do núcleo, sem inventar manual/worker aqui.
        origem: 'desconhecida',
        ultNsuFim: null,
        qtdDocumentos: 0,
        qtdEventos: 0,
        qtdEntradas: 0,
        qtdSaidas: 0,
        cstat: res.cStat || null,
        erro: erro.slice(0, 1000),
        duracaoMs: null,
      })
    } catch {
      /* log nunca bloqueia o retorno */
    }
  }
  let saved = false
  let savedDocumentId: string | undefined
  let sawResumo = false
  let sawEvento = false
  for (const d of res.documentos) {
    try {
      // NUNCA promover um <resNFe> devolvido por consChNFe para status COMPLETO:
      // somente documentos com XML completo real (nfeProc/procNFe/cteProc/mdfeProc)
      // são aceitos aqui.
      if (!isCompleteDfeXml(d.xml)) {
        // Evento (cancelamento/CC-e): o XML da nota não veio, mas o fato fiscal
        // sim. Só absorve se o documento já existe NESTA empresa (o vínculo
        // nunca atravessa empresas por causa de uma chave repetida).
        const evento = /<(?:\w+:)?procEventoNFe\b|<(?:\w+:)?evento\b/i.test(d.xml)
          ? parseEvento(d.xml)
          : null
        const docEvento = docRepo.getByChave(db, companyId, chaveAcesso)
        if (evento && docEvento) {
          const nome = `${evento.chaveAcesso}-ev-${evento.tpEvento}`
          // Ponto único também no caminho por chave: XMLDSig do evento antes
          // de absorver (evento adulterado não muda status).
          const ingestao = await ingerirEventoDfe({
            db,
            companyId,
            xml: d.xml,
            posse: 'evento',
            chaveEsperada: evento.chaveAcesso,
            rootPath,
            subDir: resolveDfeEventoSubDir(db, companyId, evento.chaveAcesso, docEvento, 'ENTRADA'),
            fileName: `${nome}.xml`,
            nsu: d.nsu || null,
            dfeDocumentId: docEvento.id,
          })
          if (!ingestao.ok) {
            logCompletudeFalha(
              `completude por chave: evento em quarentena (${ingestao.motivo}: ${ingestao.detalhe})`,
            )
            continue
          }
          sawEvento = true
          continue
        }
        if (/<(?:\w+:)?resNFe\b/i.test(d.xml)) sawResumo = true
        continue
      }
      const ing = await ingerirXmlCompletoDfe({
        db,
        companyId,
        cnpjConsulta: cnpj,
        chaveSolicitada: chaveAcesso,
        xml: d.xml,
        nsu: d.nsu || null,
        rootPath,
        ambiente,
      })
      if (!ing.saved) {
        logCompletudeFalha(`completude por chave: ${ing.reason ?? 'não arquivado'}`)
        continue
      }
      saved = true
      savedDocumentId = ing.documentId
    } catch (err) {
      logCompletudeFalha(
        `completude por chave falhou (chave ${maskChave(chaveAcesso)}): ${sanitizeError(err, cnpj)}`,
      )
      continue
    }
  }
  if (saved) {
    return {
      saved: true,
      cStat: res.cStat,
      xMotivo: res.xMotivo,
      documentId: savedDocumentId,
      outcome: 'baixado',
    }
  }
  if (sawEvento) {
    return {
      saved: false,
      cStat: res.cStat,
      xMotivo: res.xMotivo,
      outcome: 'evento',
      evento: true,
      reason: 'evento fiscal absorvido (sem XML completo da nota)',
    }
  }
  if (sawResumo) {
    return {
      saved: false,
      cStat: res.cStat,
      xMotivo: res.xMotivo,
      outcome: 'resumo',
      resumo: true,
      reason:
        'Documento disponível apenas como resumo: a manifestação (ciência/confirmação) libera o XML completo.',
    }
  }
  return {
    saved: false,
    cStat: res.cStat,
    xMotivo: res.xMotivo,
    outcome: res.cStat === '137' ? 'nao-encontrado' : 'erro',
    reason: lastReason ?? 'documento não classificável',
  }
}

/**
 * Baixa o XML COMPLETO de um documento pela chave (consChNFe) e o arquiva na
 * pasta estruturada do cliente (XML + PDF). Usado para notas ainda em resumo
 * (ex.: ciência fora do prazo de 10 dias, onde a distribuição só entrega resumo).
 * Retorna true se salvou/atualizou um documento completo.
 */
export async function fetchCompleteXmlByChave(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  chaveAcesso: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
): Promise<boolean> {
  const result = await fetchCompleteXmlByChaveDetailed(
    db,
    companyId,
    cnpj,
    chaveAcesso,
    ambiente,
    fetchImpl,
    rootPath,
  )
  return result.saved
}

export async function syncAllCompanies(
  db: AppDatabase,
  vault: unknown,
  options?: SyncAllOptions,
): Promise<SyncAllResult> {
  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const now = () => nowMs(options?.now)
  const ambiente = options?.ambiente ?? 'producao'
  const origemSyncAll = options?.origem ?? 'desconhecida'
  const rootPath = options?.rootPath ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const intervalMs = options?.intervalMs ?? 1000
  const companyDelayMs = options?.companyDelayMs ?? 2000

  // Eventos pendentes convergem antes da varredura (best-effort).
  try {
    reconciliarEventosPendentesDfe(db, 200)
  } catch {
    /* reconciliação é acessória */
  }

  const allClients = db
    .select()
    .from(clients)
    .all()
    .filter((c) => {
      if (c.status !== 'active') return false
      if (options?.companyId && options.companyId !== 'all') {
        return c.id === options.companyId
      }
      return true
    })

  // Resolve TODOS os transportes (certificados e-CNPJ) de cada empresa ativa
  // (inclui PJ de 14 dígitos e MEI/Empresário Individual cadastrado como PF
  // cujo certificado e-CNPJ possui CNPJ de 14 dígitos no CN).
  // NUNCA descartar empresas PJ sem certificado resolvido: elas continuam no lote e
  // são reportadas com status 'no_certificate'.
  const resolveTransports =
    options?.resolveTransports ??
    ((cid: string) => resolveDfeTransportsAsync(db, vault, cid, now()))
  const evaluated: Array<{
    client: (typeof allClients)[number]
    cnpj: string
    transports: DfeTransport[]
  }> = []
  for (const client of allClients) {
    const rawDigits = (client.document ?? '').replace(/\D/g, '')
    let transports: DfeTransport[] = []
    if (options?.fetchImpl) {
      if (rawDigits.length === 14) {
        transports = [{ fetchImpl: options.fetchImpl, certificateId: 'injected', cnpj: rawDigits }]
      }
    } else if (
      client.type === 'PJ' ||
      rawDigits.length === 14 ||
      listDfeCertificateCandidates(db, client.id, now()).length > 0
    ) {
      try {
        transports = await resolveTransports(client.id)
      } catch {
        transports = []
      }
    }
    const cnpj =
      rawDigits.length === 14
        ? rawDigits
        : (transports[0]?.cnpj ??
          certificateCnpjOf(listDfeCertificateCandidates(db, client.id, now())[0] ?? {}) ??
          rawDigits)
    evaluated.push({ client, cnpj, transports })
  }

  // Inclui SEMPRE todas as empresas PJ ativas com CNPJ de 14 dígitos (mesmo as
  // que não possuem certificado resolvido no cofre) e clientes com e-CNPJ vinculado.
  const targets = evaluated.filter((item) => item.cnpj.length === 14 || item.transports.length > 0)

  const totalCompanies = targets.length
  // Limite anti-consumo-indevido da SEFAZ: ~20 consultas por sessão.
  // Excedente fica para a próxima ronda/manual (sem martelar a SEFAZ).
  const MAX_CONSULTAS_SESSAO = 19
  let consultasSessao = 0
  let processedCompanies = 0
  let locatedCount = 0
  let savedCount = 0
  let eventosCount = 0
  let throttledCount = 0
  const results: SyncAllCompanyItemResult[] = []

  if (totalCompanies === 0) {
    options?.onProgress?.({
      phase: 'completed',
      locatedCount: 0,
      savedCount: 0,
      currentCompanyName: '',
      currentCnpj: '',
      processedCompanies: 0,
      totalCompanies: 0,
      message: 'Nenhuma empresa PJ ativa com e-CNPJ encontrada para consulta.',
    })
    return {
      totalCompanies: 0,
      processedCompanies: 0,
      locatedCount: 0,
      savedCount: 0,
      eventosCount: 0,
      throttledCount: 0,
      results: [],
    }
  }

  for (let idx = 0; idx < targets.length; idx++) {
    const { client, cnpj, transports } = targets[idx]!
    const consultationCnpjs = transports.length > 0 ? transports.map((t) => t.cnpj) : [cnpj]
    const primaryCnpj = consultationCnpjs[0] ?? cnpj

    let companySaved = 0
    let companyEvents = 0
    let companyThrottled = false
    let companyHadError = false
    let companyLastError: string | undefined
    let companyCStat = ''
    let companyNoCert = transports.length === 0
    let companyOutcome: DfeSefazOutcomeCode | undefined
    let companyRetry: DfeSefazRetry | undefined
    let companyDetalhe: string | undefined

    // Consulta TODOS os e-CNPJ (certificados) desta empresa — emitidos e recebidos.
    for (let ti = 0; ti < transports.length; ti++) {
      const transport = transports[ti]!
      const transportCnpj = transport.cnpj
      const ctrl = nsuRepo.get(db, client.id, transportCnpj, ambiente)
      if (ctrl?.status === 'backoff' && ctrl.backoffUntil) {
        const until = Date.parse(ctrl.backoffUntil)
        if (Number.isFinite(until) && until > now()) {
          companyThrottled = true
          // Backoff é estado local: não atribuir cStat 656 à SEFAZ.
          companyCStat = ''
          companyLastError = 'throttled: backoff'
          companyOutcome = 'backoff-local'
          companyRetry = 'proxima-janela'
          continue
        }
      }
      // Intervalo mínimo de 1h por CNPJ (NT 2014.002): só bloqueia se a última
      // consulta já esgotou a fila na SEFAZ (ultNsu >= maxNsu). Quando há lotes
      // pendentes (ultNsu < maxNsu), a SEFAZ permite continuar drenando imediatamente.
      if (!options?.fetchImpl && ctrl?.lastSyncAt) {
        const lastSyncMs = Date.parse(ctrl.lastSyncAt)
        const hasPendingBatches =
          Boolean(ctrl.maxNsu) && ctrl.maxNsu !== '000000000000000' && ctrl.ultNsu < ctrl.maxNsu
        if (!hasPendingBatches && Number.isFinite(lastSyncMs) && now() - lastSyncMs < 60 * 60_000) {
          companyThrottled = true
          companyCStat = ''
          companyLastError =
            'throttled: cooldown-1h (intervalo mínimo SEFAZ entre consultas ao mesmo CNPJ)'
          companyOutcome = 'cooldown-local'
          companyRetry = 'proxima-janela'
          continue
        }
      }

      if (!options?.fetchImpl && consultasSessao >= MAX_CONSULTAS_SESSAO) {
        companyThrottled = true
        companyCStat = ''
        companyLastError =
          'throttled: session-limit (máx. 19 consultas por sessão SEFAZ — restante na próxima ronda)'
        companyOutcome = 'orcamento-sessao'
        companyRetry = 'proxima-janela'
        continue
      }
      consultasSessao++

      options?.onProgress?.({
        phase: 'locating',
        locatedCount,
        savedCount,
        currentCompanyId: client.id,
        currentCompanyName: client.name,
        currentCnpj: transportCnpj,
        currentCompanyIndex: idx + 1,
        processedCompanies,
        totalCompanies,
        message: `Consultando SEFAZ (${idx + 1}/${totalCompanies}) · e-CNPJ ${transportCnpj}: ${client.name}...`,
      })

      // Isolamento por CNPJ: uma exceção aqui não pode encerrar o laço das
      // demais empresas. O desfecho é classificado e devolvido no resultado.
      let nsuAtual: { ultNsu: string; maxNsu: string; startNsu: string } | undefined
      let res: SyncResult
      let syncException: string | undefined
      try {
        res = await syncCompany(
          db,
          client.id,
          transportCnpj,
          ambiente,
          transport.fetchImpl,
          rootPath,
          {
            sleep,
            now,
            intervalMs,
            maxBatches: options?.maxBatchesPerCompany ?? 0,
            pdfJobsPerSync: options?.pdfJobsPerSync ?? 100,
            verifyExecutor: options?.verifyExecutor,
            origem: origemSyncAll,
            onNsuProgress: (nsu) => {
              nsuAtual = nsu
            },
            onBatchLocated: (batchCount, cStat) => {
              locatedCount += batchCount
              options?.onProgress?.({
                phase: 'locating',
                locatedCount,
                savedCount,
                ultNsu: nsuAtual?.ultNsu,
                maxNsu: nsuAtual?.maxNsu,
                startNsu: nsuAtual?.startNsu,
                currentCompanyId: client.id,
                currentCompanyName: client.name,
                currentCnpj: transportCnpj,
                currentCompanyIndex: idx + 1,
                processedCompanies,
                totalCompanies,
                cStat,
                message: `Localizando notas: ${locatedCount} localizada(s) (${client.name})...`,
              })
            },
            onDocumentSaved: () => {
              savedCount++
              companySaved++
              if (locatedCount < savedCount) locatedCount = savedCount
              options?.onProgress?.({
                phase: 'saving',
                locatedCount,
                savedCount,
                ultNsu: nsuAtual?.ultNsu,
                maxNsu: nsuAtual?.maxNsu,
                startNsu: nsuAtual?.startNsu,
                currentCompanyId: client.id,
                currentCompanyName: client.name,
                currentCnpj: transportCnpj,
                currentCompanyIndex: idx + 1,
                processedCompanies,
                totalCompanies,
                message: `Localizando notas: ${locatedCount} | Salvando: ${savedCount} nota(s)...`,
              })
              options?.onCompanyChanged?.(client.id)
            },
          },
        )
      } catch (err) {
        syncException = sanitizeError(err, transportCnpj).slice(0, 240)
        res = {
          cStat: '',
          qtdDocumentos: 0,
          qtdEventos: 0,
          erro: syncException,
        }
      }

      companyEvents += res.qtdEventos
      const classificacao = classifySefazOutcome({
        cStat: res.cStat,
        erro: res.erro,
        qtdDocumentos: res.qtdDocumentos,
        hasMoreBatches: res.hasMoreBatches,
        quarentena: res.qtdQuarentena,
        qtdEntradas: res.qtdEntradas,
        qtdSaidas: res.qtdSaidas,
      })
      companyOutcome = classificacao.code
      companyRetry = classificacao.retry
      companyDetalhe = res.erro?.slice(0, 240)

      if (classificacao.code === 'consumo-indevido-656') {
        companyThrottled = true
        // cStat real da SEFAZ; nunca reescrever com 656 um pulo local.
        companyCStat = res.cStat
        companyLastError = res.erro
      } else if (res.erro || syncException) {
        companyHadError = true
        companyCStat = res.cStat
        companyLastError = res.erro ?? syncException
      } else {
        companyCStat = res.cStat
      }
    }

    if (transports.length === 0) {
      companyNoCert = true
    }

    // Ciência automática quando há resumos pendentes nesta empresa — mesmo que
    // a consulta DistDFe desta sessão tenha retornado 137 (0 novos) ou estivesse
    // em cooldown, pois pode haver resumos de coletas anteriores ainda pendentes!
    if (transports.length > 0) {
      const pendingResumos = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .filter((d) => d.status === 'RESUMO')
      if (pendingResumos.length > 0) {
        let cienciaCount = 0
        for (const cienciaTransport of transports) {
          try {
            cienciaCount += await processarCiencia(
              db,
              client.id,
              cienciaTransport.cnpj,
              ambiente,
              cienciaTransport,
            )
          } catch {
            // Ciência automática não deve bloquear o lote
          }
        }
        if (cienciaCount > 0) {
          // Completude obrigatória: se o CNPJ ainda tem lotes pendentes (ultNsu < maxNsu),
          // recoleta imediata busca os XMLs completos. Se já bateu em 137 (ultNsu >= maxNsu),
          // o fallback por chave consChNFe logo abaixo faz a tentativa direcionada.
          for (const t of transports) {
            const ctrlNow = nsuRepo.get(db, client.id, t.cnpj, ambiente)
            const hasPendingBatches =
              Boolean(ctrlNow?.maxNsu) &&
              ctrlNow!.maxNsu !== '000000000000000' &&
              ctrlNow!.ultNsu < ctrlNow!.maxNsu
            if (!hasPendingBatches && !options?.fetchImpl) continue
            try {
              const again = await syncCompany(
                db,
                client.id,
                t.cnpj,
                ambiente,
                t.fetchImpl,
                rootPath,
                {
                  sleep,
                  now,
                  intervalMs,
                  verifyExecutor: options?.verifyExecutor,
                  origem: origemSyncAll,
                },
              )
              companySaved += again.qtdDocumentos
              savedCount += again.qtdDocumentos
              companyEvents += again.qtdEventos
              if (again.qtdDocumentos > 0) options?.onCompanyChanged?.(client.id)
            } catch {
              // rodada extra não bloqueia o lote
            }
          }
          for (const t of transports) {
            try {
              await processarCiencia(db, client.id, t.cnpj, ambiente, t)
            } catch {
              // idem
            }
          }
        }
      }
    }

    // Completude obrigatória (fallback por chave consChNFe): toda NF-e ainda em
    // RESUMO ou AGUARDANDO_CIENCIA é completada pela chave.
    // A consulta por chave é direcionada e independente da fila de NSU.
    if (transports.length > 0) {
      const remaining = docRepo
        .listAllOrFiltered(db, { companyId: client.id })
        .filter(
          (d) => (d.status === 'RESUMO' || d.status === 'AGUARDANDO_CIENCIA') && d.modelo === '55',
        )
        // Anti-starvation: menos tentados recentemente primeiro.
        .sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
        .slice(0, 20)
      for (const doc of remaining) {
        // Transporte pelo polo: emitida → emitente == CNPJ do transporte;
        // recebida → destinatário/tomador == CNPJ do transporte. Matriz/filial
        // só resolve quando o certificado está explicitamente vinculado (o
        // CNPJ dela então está em `transports`). Sem polo correspondente:
        // falha visível nomeada — nunca fallback silencioso para transports[0].
        const emitD = onlyDigits(doc.emitenteCnpj)
        const destD = onlyDigits(doc.destinatarioCnpj)
        const tomD = onlyDigits(doc.tomadorCnpj)
        const porChaveTransport = transports.find((t) => {
          const tc = onlyDigits(t.cnpj)
          return (
            Boolean(tc) &&
            ((emitD !== '' && emitD === tc) ||
              (destD !== '' && destD === tc) ||
              (tomD !== '' && tomD === tc))
          )
        })
        if (!porChaveTransport) {
          const msgSemTransporte = `completude por chave sem transporte por polo (chave ${maskChave(doc.chaveAcesso)})`
          try {
            logRepo.create(db, {
              companyId: client.id,
              ambiente,
              ...(primaryCnpj ? { cnpjConsulta: primaryCnpj } : {}),
              origem: origemSyncAll,
              qtdDocumentos: 0,
              qtdEventos: 0,
              qtdEntradas: 0,
              qtdSaidas: 0,
              cstat: '',
              erro: msgSemTransporte,
              duracaoMs: null,
            })
          } catch {
            /* log nunca bloqueia o lote */
          }
          companyHadError = true
          companyLastError = companyLastError ?? msgSemTransporte
          continue
        }
        // Respeita backoff 656 se a SEFAZ sinalizou consumo indevido para este CNPJ.
        const ctrlNow = nsuRepo.get(db, client.id, porChaveTransport.cnpj, ambiente)
        if (ctrlNow?.status === 'backoff' && ctrlNow.backoffUntil) {
          const untilMs = Date.parse(ctrlNow.backoffUntil)
          if (Number.isFinite(untilMs) && untilMs > now()) break
        }
        if (companyDelayMs > 0) await sleep(Math.min(1000, companyDelayMs))
        try {
          const saved = await fetchCompleteXmlByChave(
            db,
            client.id,
            porChaveTransport.cnpj,
            doc.chaveAcesso,
            ambiente,
            porChaveTransport.fetchImpl,
            rootPath,
          )
          if (saved) {
            companySaved++
            savedCount++
            options?.onCompanyChanged?.(client.id)
          }
        } catch {
          // por-chave é best-effort por documento; worker retenta
        }
      }
    }
    if (companySaved > 0) options?.onCompanyChanged?.(client.id)

    processedCompanies++
    eventosCount += companyEvents
    locatedCount += 0 // já acumulado
    // garantir locatedCount >= savedCount
    if (locatedCount < savedCount) locatedCount = savedCount

    // Desfechos com erro persistem 1 log por empresa/ronda (antes viviam só
    // em memória): completed NÃO ganha log extra aqui — syncCompany já loga
    // a coleta por CNPJ/ambiente. Ronda horária ⇒ 1 linha auditável por
    // empresa em erro, sem spam intra-ronda. Qtds 0 de propósito: é marcador
    // de desfecho, não coleta (coleta real já foi logada por syncCompany).
    const persistirDesfechoErro = (status: string, cStatLog: string, erroLog: string): void => {
      try {
        logRepo.create(db, {
          companyId: client.id,
          ambiente,
          ...(primaryCnpj ? { cnpjConsulta: primaryCnpj } : {}),
          origem: origemSyncAll,
          qtdDocumentos: 0,
          qtdEventos: 0,
          qtdEntradas: 0,
          qtdSaidas: 0,
          cstat: cStatLog || null,
          erro: `${status}: ${erroLog}`.slice(0, 1000),
          duracaoMs: 0,
        })
      } catch {
        /* log de desfecho nunca bloqueia o lote */
      }
    }

    const commonResult = {
      companyId: client.id,
      companyName: client.name,
      cnpj: primaryCnpj,
      qtdDocumentos: companySaved,
      qtdEventos: companyEvents,
      outcome: companyOutcome,
      retry: companyRetry,
      detalhe: companyDetalhe,
    }

    if (companyNoCert) {
      persistirDesfechoErro(
        'no_certificate',
        companyCStat,
        'Certificado A1 (e-CNPJ) nao disponivel no cofre para esta empresa',
      )
      results.push({
        ...commonResult,
        cStat: '',
        status: 'no_certificate',
        outcome: 'sem-certificado',
        retry: 'intervencao',
        erro: 'Certificado A1 (e-CNPJ) nao disponivel no cofre para esta empresa',
      })
    } else if (companyHadError) {
      // Erro real tem prioridade sobre 656 parcial: nunca vira "completed".
      persistirDesfechoErro(companyOutcome ?? 'error', companyCStat, companyLastError ?? 'erro')
      results.push({
        ...commonResult,
        cStat: companyCStat,
        status: 'error',
        outcome: companyOutcome ?? 'erro-desconhecido',
        erro: companyLastError,
      })
    } else if (companyThrottled) {
      throttledCount++
      const classificacao = classifySefazOutcome({
        cStat: companyCStat,
        erro: companyLastError,
      })
      options?.onProgress?.({
        phase: 'throttled',
        locatedCount,
        savedCount,
        currentCompanyId: client.id,
        currentCompanyName: client.name,
        currentCnpj: primaryCnpj,
        currentCompanyIndex: idx + 1,
        processedCompanies,
        totalCompanies,
        // Pulo local não é cStat da SEFAZ: informar null quando não houve resposta.
        cStat: companyCStat || undefined,
        message: `${client.name}: ${classificacao.message} ${classificacao.action}`,
      })
      persistirDesfechoErro(
        companyOutcome ?? 'cooldown-local',
        companyCStat,
        companyLastError ?? classificacao.message,
      )
      results.push({
        ...commonResult,
        cStat: companyCStat,
        status: 'throttled',
        outcome: companyOutcome ?? classificacao.code,
        retry: companyRetry ?? classificacao.retry,
        erro: companyLastError,
      })
    } else {
      results.push({
        ...commonResult,
        cStat: companyCStat || '138',
        status: 'completed',
        outcome: companyOutcome ?? (companySaved > 0 ? 'sucesso' : 'sem-documentos'),
      })
    }

    if (idx < targets.length - 1 && companyDelayMs > 0) {
      await sleep(companyDelayMs)
    }
  }

  const finalMessage =
    savedCount > 0
      ? `Consulta concluída: ${savedCount} nota(s) localizada(s) e salva(s) em ${processedCompanies} empresa(s).`
      : throttledCount > 0
        ? `Consulta concluída: ${throttledCount} CNPJ(s) em cooldown temporário da SEFAZ (cStat 656).`
        : `Consulta concluída em ${processedCompanies} empresa(s): nenhum novo documento pendente na SEFAZ.`

  options?.onProgress?.({
    phase: 'completed',
    locatedCount,
    savedCount,
    currentCompanyName: '',
    currentCnpj: '',
    processedCompanies,
    totalCompanies,
    message: finalMessage,
  })

  return {
    totalCompanies,
    processedCompanies,
    locatedCount,
    savedCount,
    eventosCount,
    throttledCount,
    results,
  }
}
