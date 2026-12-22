import os from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { IPC } from '../../../shared/contracts'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { resolveDfeTransportsAsync } from './dfe-transport'
import { fetchCompleteXmlByChaveDetailed, ingerirXmlCompletoDfe } from './dfe-sync'
import { baixarXmlSvrsComLimite } from './dfe-svrs-consumo'
import type { SvrsDownloadXmlResult } from './svrs-download-xml-client'
import {
  claim,
  enqueue,
  getByCompanyChave,
  listDue,
  parseChavesNfe,
  patchUnlessCancelled,
  reabrirBloqueiosSvrs,
  resetStaleConsultando,
  type DfeChaveJob,
} from './repositories/dfe-chave-jobs'
import * as nsuRepo from './repositories/dfe-nsu-control'
import { portalBloqueadoAte } from './repositories/dfe-portal-consumo'
import { classificarCStat } from './dfe-error-classification'
import { withCompanyLease } from './dfe-company-lease'
import { sanitizeDfePortalError } from './dfe-error-sanitize'

/**
 * Orquestrador da recuperação de NF-e por chave de acesso.
 *
 * Fluxo por chave (durável, uma linha em `dfe_chave_jobs`):
 *  1. resolve o transporte mTLS da empresa (certificado e-CNPJ);
 *  2. consulta a distribuição por chave (consChNFe) e arquiva o XML completo;
 *  3. cStat 641 (nota EMITIDA pela empresa): a distribuição não entrega ao
 *     emitente (NT 2014.002) → a competência da própria chave entra na
 *     cobertura do portal DT-e e o worker de emitidas pede/baixa o mês;
 *  4. cStat 656 (consumo indevido): backoff e interrupção do lote;
 *  5. sem documento: tenta algumas vezes e encerra como "não encontrado";
 *  falha de uma chave nunca derruba as demais.
 */

export interface DfeChaveTransporte {
  cnpj: string
  fetchImpl: typeof fetch
}

export interface DfeChaveRecoveryDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault: unknown
  broadcast?: (channel: string, payload: unknown) => void
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  now?: () => number
  /** Máximo de chaves processadas por execução (default 5). */
  maxPerRun?: number
  /** Injetável em teste; default `resolveDfeTransportsAsync` do cofre. */
  resolveTransports?: (companyId: string) => Promise<DfeChaveTransporte[]>
  /** Seam de teste: download no Portal SVRS (default: cliente real mTLS). */
  baixarXmlSvrs?: (input: {
    fetchImpl: typeof fetch
    chave: string
  }) => Promise<SvrsDownloadXmlResult>
  /** Intervalo entre chaves (default 0; o worker passa ~1500 ms). */
  pacingMs?: number
  rootPath?: string
}

export interface DfeChaveRecoveryResult {
  ran: boolean
  skipped?: string
  processed: number
  baixados: number
  portal: number
  naoEncontrados: number
  erros: number
  semCertificado: number
  /** Contadores aditivos por desfecho (nunca substituem os campos acima). */
  eventos?: number
  aguardandoCiencia?: number
  semAcesso?: number
  naoDistribuivel?: number
  outcomes: Array<{ id: string; chaveAcesso: string; status: string; detail?: string }>
}

let inFlight: Promise<DfeChaveRecoveryResult> | null = null

const HORA_MS = 60 * 60_000
const STALE_CONSULTANDO_MS = 10 * 60_000
const MAX_ATTEMPTS_NAO_ENCONTRADO = 3
const MAX_ATTEMPTS_ERRO = 5

function backoffMs(attempts: number): number {
  const table = [HORA_MS, 4 * HORA_MS, 12 * HORA_MS, 24 * HORA_MS, 72 * HORA_MS]
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)]!
}

function vazio(skipped: string): DfeChaveRecoveryResult {
  return {
    ran: false,
    skipped,
    processed: 0,
    baixados: 0,
    portal: 0,
    naoEncontrados: 0,
    erros: 0,
    semCertificado: 0,
    outcomes: [],
  }
}

export function runChaveRecoveryTick(deps: DfeChaveRecoveryDeps): Promise<DfeChaveRecoveryResult> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      return await runChaveRecoveryInternal(deps)
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

async function runChaveRecoveryInternal(
  deps: DfeChaveRecoveryDeps,
): Promise<DfeChaveRecoveryResult> {
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return vazio('desativado')
  if (!deps.isVaultUnlocked()) return vazio('cofre-bloqueado')

  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const db = deps.db
  // Reparo do histórico: bloqueio de IP do SVRS não é "sem acesso" definitivo.
  try {
    reabrirBloqueiosSvrs(db, nowIso, portalBloqueadoAte(db, nowMs))
  } catch {
    /* reparo best-effort */
  }
  const maxPerRun = Math.max(1, Math.min(deps.maxPerRun ?? 5, 50))

  resetStaleConsultando(db, new Date(nowMs - STALE_CONSULTANDO_MS).toISOString())

  const jobs = listDue(db, nowIso, maxPerRun, MAX_ATTEMPTS_ERRO)
  const result: DfeChaveRecoveryResult = {
    ran: true,
    processed: 0,
    baixados: 0,
    portal: 0,
    naoEncontrados: 0,
    erros: 0,
    semCertificado: 0,
    outcomes: [],
  }
  if (jobs.length === 0) {
    result.ran = false
    result.skipped = 'sem-chaves-pendentes'
    return result
  }

  const resolverTransportes =
    deps.resolveTransports ??
    ((companyId: string) => resolveDfeTransportsAsync(db, deps.vault, companyId))

  const rootPath =
    deps.rootPath ?? settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')

  for (const job of jobs) {
    // CAS: dois consumidores (worker + IPC) nunca processam a mesma chave.
    if (!claim(db, job.id, nowIso)) continue
    let done: ProcessarJobOutcome | null = null
    try {
      // Lease por empresa: a mesma empresa não usa o A1 em duas lanes.
      done = await withCompanyLease(job.companyId, () =>
        processarJob(deps, job, resolverTransportes, rootPath, nowMs),
      )
    } catch (err) {
      const attempts = job.attempts + 1
      patchUnlessCancelled(db, job.id, {
        status: 'erro',
        attempts,
        nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
        lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
      })
      done = { status: 'erro', detail: 'falha inesperada no processamento' }
    }
    if (!done) {
      // Outra lane detém o lease: devolve ao estado anterior sem contar
      // tentativa (nem cria um loop de retry imediato a cada tick).
      patchUnlessCancelled(db, job.id, {
        status: job.status,
        nextRetryAt: job.nextRetryAt,
      })
      continue
    }
    result.processed += 1
    if (done.status === 'baixado') result.baixados += 1
    else if (done.status === 'portal') result.portal += 1
    else if (done.status === 'nao_encontrado') result.naoEncontrados += 1
    else if (done.status === 'evento') result.eventos = (result.eventos ?? 0) + 1
    else if (done.status === 'aguardando_ciencia')
      result.aguardandoCiencia = (result.aguardandoCiencia ?? 0) + 1
    else if (done.status === 'sem_acesso') result.semAcesso = (result.semAcesso ?? 0) + 1
    else if (done.status === 'nao_distribuivel')
      result.naoDistribuivel = (result.naoDistribuivel ?? 0) + 1
    else if (done.status === 'bloqueado') result.erros += 1
    else if (done.status === 'erro') result.erros += 1
    if (done.semCertificado) result.semCertificado += 1
    result.outcomes.push({
      id: job.id,
      chaveAcesso: job.chaveAcesso,
      status: done.status,
      detail: done.detail,
    })
    // 656 interrompe o lote: continuar só pioraria o consumo indevido.
    if (done.stopBatch) break
    if (deps.pacingMs && deps.pacingMs > 0) {
      await new Promise<void>((r) => setTimeout(r, deps.pacingMs))
    }
  }

  try {
    deps.audit?.('dfe.chaves_recovery_tick', 'dfe_chave_jobs', null, {
      processed: result.processed,
      baixados: result.baixados,
      portal: result.portal,
      naoEncontrados: result.naoEncontrados,
      erros: result.erros,
    })
  } catch {
    /* auditoria nunca bloqueia */
  }
  deps.broadcast?.(IPC.events.dfeProgress, {
    stage: result.erros > 0 ? 'error' : 'completed',
    message: `Recuperação por chave: ${result.baixados} baixada(s) · ${result.portal} encaminhada(s) ao portal · ${result.naoEncontrados} não encontrada(s) · ${result.erros} erro(s).`,
  })
  return result
}

interface ProcessarJobOutcome {
  status: string
  detail?: string
  saved?: boolean
  semCertificado?: boolean
  stopBatch?: boolean
}

async function processarJob(
  deps: DfeChaveRecoveryDeps,
  job: DfeChaveJob,
  resolverTransportes: (companyId: string) => Promise<DfeChaveTransporte[]>,
  rootPath: string,
  nowMs: number,
): Promise<ProcessarJobOutcome> {
  const db = deps.db
  let transports: DfeChaveTransporte[] = []
  try {
    transports = await resolverTransportes(job.companyId)
  } catch {
    transports = []
  }
  // Prefere o certificado de um polo DIFERENTE do emitente da chave: consultar
  // com o próprio emitente devolve 641 por contrato (H172) e gasta cota. Em
  // seguida rotaciona em relação ao último CNPJ tentado, para não insistir
  // eternamente no mesmo certificado quando há mais de um polo na empresa.
  const emitenteDaChave = job.chaveAcesso.slice(6, 20)
  const transport = [...transports].sort(
    (a, b) =>
      Number(a.cnpj === emitenteDaChave) - Number(b.cnpj === emitenteDaChave) ||
      Number(a.cnpj === job.cnpj) - Number(b.cnpj === job.cnpj),
  )[0]!
  if (!transport) {
    const attempts = job.attempts + 1
    patchUnlessCancelled(db, job.id, {
      status: 'erro',
      attempts,
      nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
      lastError: 'Nenhum certificado e-CNPJ com PFX disponível para esta empresa.',
    })
    return { status: 'erro', detail: 'sem certificado e-CNPJ', semCertificado: true }
  }

  patchUnlessCancelled(db, job.id, { status: 'consultando', cnpj: transport.cnpj })

  // DF-e inútil por contrato: nota própria (H172) ou modelo ≠ 55 (H122).
  // Nesses casos o Portal SVRS é a via primária e o backoff 656 do DF-e não
  // pode bloquear o download.
  const modeloDaChave = job.chaveAcesso.slice(20, 22)
  const dfeInutil = transport.cnpj === emitenteDaChave || modeloDaChave !== '55'
  let res: Awaited<ReturnType<typeof fetchCompleteXmlByChaveDetailed>> | null = null
  if (!dfeInutil) {
    // Backoff 656 é compartilhado por CNPJ: consultar antes da janela reinicia o
    // bloqueio na SEFAZ. Interrompe o lote e reagenda para o fim do bloqueio.
    const bloqueio = nsuRepo.emBackoff(db, job.companyId, transport.cnpj, 'producao', nowMs)
    if (bloqueio) {
      patchUnlessCancelled(db, job.id, {
        status: 'bloqueado',
        nextRetryAt: bloqueio,
        lastError: `Consumo indevido: aguardando janela da SEFAZ até ${bloqueio}.`,
      })
      return { status: 'bloqueado', detail: 'backoff-656', stopBatch: true }
    }
    try {
      res = await fetchCompleteXmlByChaveDetailed(
        db,
        job.companyId,
        transport.cnpj,
        job.chaveAcesso,
        'producao',
        transport.fetchImpl,
        rootPath,
      )
    } catch (err) {
      const attempts = job.attempts + 1
      const terminal = attempts >= MAX_ATTEMPTS_ERRO
      patchUnlessCancelled(db, job.id, {
        status: 'erro',
        attempts,
        nextRetryAt: terminal ? null : new Date(nowMs + backoffMs(attempts)).toISOString(),
        lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
      })
      return { status: 'erro', detail: 'falha na consulta por chave' }
    }
  }

  // Portal SVRS por certificado: cobre o emitente (641) e a NFC-e (618), que a
  // distribuição nunca entrega. É a via autônoma das notas próprias.
  let svrsDetalhe: string | null = null
  // Falha de rede/5xx do portal não pode virar espera de 48/72 h: é transitória.
  let svrsTransitorio = false
  const tentarSvrs =
    !res ||
    res.outcome === 'sem-acesso' ||
    res.outcome === 'nao-distribuivel' ||
    res.outcome === 'nao-encontrado'
  if (tentarSvrs) {
    const baixar = deps.baixarXmlSvrs ?? ((svrsInput) => baixarXmlSvrsComLimite(db, svrsInput))
    try {
      const svrs = await baixar({ fetchImpl: transport.fetchImpl, chave: job.chaveAcesso })
      if (svrs.status === 'xml' && svrs.xml) {
        const ing = await ingerirXmlCompletoDfe({
          db,
          companyId: job.companyId,
          cnpjConsulta: transport.cnpj,
          chaveSolicitada: job.chaveAcesso,
          xml: svrs.xml,
          rootPath,
          ambiente: 'producao',
        })
        if (ing.saved) {
          patchUnlessCancelled(db, job.id, {
            status: 'baixado',
            attempts: job.attempts + 1,
            cstat: 'svrs',
            documentId: ing.documentId ?? null,
            lastError: null,
            nextRetryAt: null,
          })
          return { status: 'baixado', saved: true, detail: 'portal-svrs' }
        }
        svrsDetalhe = ing.reason ?? 'XML do portal não arquivado'
      } else if (svrs.status === 'bloqueado') {
        // Excesso de consultas no portal: circuit breaker durável no job e
        // no processo; interrompe o lote para não piorar o bloqueio.
        patchUnlessCancelled(db, job.id, {
          status: 'bloqueado',
          attempts: job.attempts,
          nextRetryAt: new Date(nowMs + HORA_MS).toISOString(),
          lastError: `Portal SVRS: ${svrs.mensagem ?? 'bloqueado por excesso de consultas'}`,
        })
        return { status: 'bloqueado', detail: 'svrs-bloqueado', stopBatch: true }
      } else {
        svrsDetalhe = svrs.mensagem ?? svrs.status
        svrsTransitorio = svrs.status === 'erro'
      }
    } catch (err) {
      svrsTransitorio = true
      svrsDetalhe = sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 300)
    }
  }

  if (!res) {
    // Sem resposta do DF-e e o SVRS falhou de forma transitória: retry curto
    // com backoff, nunca a espera longa de "sem acesso".
    if (svrsTransitorio) {
      const attempts = job.attempts + 1
      const terminal = attempts >= MAX_ATTEMPTS_ERRO
      patchUnlessCancelled(db, job.id, {
        status: 'erro',
        attempts,
        nextRetryAt: terminal ? null : new Date(nowMs + backoffMs(attempts)).toISOString(),
        lastError: sanitizeDfePortalError(
          `Portal SVRS indisponível: ${svrsDetalhe ?? 'falha transitória'}`,
          500,
        ),
      })
      return { status: 'erro', detail: 'svrs-transitorio' }
    }
    res = {
      saved: false,
      cStat: '',
      outcome: modeloDaChave !== '55' ? 'nao-distribuivel' : 'sem-acesso',
      reason:
        modeloDaChave !== '55'
          ? 'Modelo não distribuível por consChNFe; XML buscado no Portal SVRS.'
          : 'NF-e indisponível para o emitente (641); XML buscado no Portal SVRS.',
    }
  }

  const attempts = job.attempts + 1
  const outcome = res.outcome ?? (res.saved ? 'baixado' : 'erro')
  switch (outcome) {
    case 'baixado':
      patchUnlessCancelled(db, job.id, {
        status: 'baixado',
        attempts,
        cstat: res.cStat,
        documentId: res.documentId ?? null,
        lastError: null,
        nextRetryAt: null,
      })
      return { status: 'baixado', saved: true }

    case 'evento':
      patchUnlessCancelled(db, job.id, {
        status: 'evento',
        attempts,
        cstat: res.cStat,
        lastError: res.reason ?? null,
        nextRetryAt: null,
      })
      return { status: 'evento', detail: res.reason }

    case 'resumo':
      // A nota existe, mas a SEFAZ só libera o XML completo após manifestação.
      // O sweep de ciência do worker manifesta; aqui só se agenda a rechecagem.
      patchUnlessCancelled(db, job.id, {
        status: 'aguardando_ciencia',
        attempts,
        cstat: res.cStat,
        nextRetryAt: new Date(nowMs + 24 * HORA_MS).toISOString(),
        lastError: res.reason ?? 'Resumo aguardando manifestação.',
      })
      return { status: 'aguardando_ciencia', detail: res.reason }

    case 'sem-acesso':
      // 641 é contratual para o emitente: a distribuição não entrega a nota
      // própria. O XML vem da exportação do SIGA ou do Portal SVRS; o portal
      // CE com captcha não é acionado automaticamente.
      patchUnlessCancelled(db, job.id, {
        status: 'sem_acesso',
        attempts,
        cstat: res.cStat,
        nextRetryAt: new Date(nowMs + 48 * HORA_MS).toISOString(),
        lastError: `${res.reason ?? 'NF-e indisponível para o emitente (641).'}${svrsDetalhe ? ` Portal SVRS: ${svrsDetalhe}` : ''}`,
      })
      return { status: 'sem_acesso', detail: res.reason }

    case 'nao-distribuivel':
      patchUnlessCancelled(db, job.id, {
        status: 'nao_distribuivel',
        attempts,
        cstat: res.cStat,
        nextRetryAt: new Date(nowMs + 72 * HORA_MS).toISOString(),
        lastError: `${res.reason ?? 'Chave não distribuível por consChNFe.'}${svrsDetalhe ? ` Portal SVRS: ${svrsDetalhe}` : ''}`,
      })
      return { status: 'nao_distribuivel', detail: res.reason }

    case 'consumo-indevido':
      // 656 NUNCA é terminal: aguarda a janela compartilhada e tenta de novo.
      patchUnlessCancelled(db, job.id, {
        status: 'bloqueado',
        cstat: res.cStat,
        nextRetryAt:
          nsuRepo.get(db, job.companyId, transport.cnpj, 'producao')?.backoffUntil ??
          new Date(nowMs + HORA_MS).toISOString(),
        lastError: res.reason ?? 'Consumo indevido (656).',
      })
      return { status: 'bloqueado', detail: 'consumo indevido (656)', stopBatch: true }

    case 'nao-encontrado': {
      if (attempts >= MAX_ATTEMPTS_NAO_ENCONTRADO) {
        patchUnlessCancelled(db, job.id, {
          status: 'nao_encontrado',
          attempts,
          cstat: res.cStat,
          nextRetryAt: null,
          lastError: `${res.reason ?? 'Documento não localizado na distribuição.'}${svrsDetalhe ? ` Portal SVRS: ${svrsDetalhe}` : ''}`,
        })
        return { status: 'nao_encontrado', detail: res.reason }
      }
      patchUnlessCancelled(db, job.id, {
        status: 'erro',
        attempts,
        cstat: res.cStat,
        nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
        lastError: `${res.reason ?? 'Documento não localizado na distribuição.'}${svrsDetalhe ? ` Portal SVRS: ${svrsDetalhe}` : ''}`,
      })
      return { status: 'erro', detail: res.reason }
    }

    default: {
      const cls = classificarCStat(res.cStat, res.xMotivo ?? res.reason)
      const terminal = cls.terminal || attempts >= MAX_ATTEMPTS_ERRO
      patchUnlessCancelled(db, job.id, {
        status: 'erro',
        attempts,
        cstat: res.cStat,
        nextRetryAt: terminal
          ? null
          : new Date(nowMs + (cls.retryMs ?? backoffMs(attempts))).toISOString(),
        lastError: `${res.reason ?? res.xMotivo ?? 'Falha na consulta por chave'} (${cls.acao})`,
      })
      return { status: 'erro', detail: res.reason ?? res.xMotivo }
    }
  }
}

export interface EnqueueChavesTextResult {
  enfileiradas: number
  reabertas: number
  duplicadas: number
  invalidas: string[]
  /** Chaves válidas além do teto por chamada (não enfileiradas). */
  excedentes?: number
}

/** Teto por chamada: um paste de 2 MB não pode congelar o processo principal. */
export const MAX_CHAVES_PER_ENQUEUE = 5000

/**
 * Puxa para a fila de chaves os jobs do portal que ainda não são terminais
 * (pendente/captcha/erro), sem duplicar. É a migração viva do caminho
 * portal-com-captcha para o DF-e por chave: os que o DF-e resolver saem do
 * limbo; os de nota própria são classificados como sem_acesso sem gastar cota.
 * Devolve quantas chaves novas entraram.
 */
export function backfillPortalJobsToChaves(db: AppDatabase, limit = 5): number {
  const rows = db.all<{ company_id: string; cnpj: string; chave_acesso: string }>(sql`
    SELECT p.company_id, p.cnpj, p.chave_acesso
      FROM dfe_portal_jobs p
     WHERE p.status IN ('pendente', 'captcha', 'erro')
       AND NOT EXISTS (
         SELECT 1 FROM dfe_chave_jobs c
          WHERE c.company_id = p.company_id AND c.chave_acesso = p.chave_acesso
       )
     ORDER BY p.created_at
     LIMIT ${Math.max(1, Math.min(limit, 100))}
  `)
  let criadas = 0
  for (const row of rows) {
    const r = enqueue(db, {
      companyId: row.company_id,
      cnpj: row.cnpj,
      chaves: [row.chave_acesso],
      origem: 'portal-backfill',
    })
    if (r.enfileiradas > 0) criadas += 1
  }
  return criadas
}

/**
 * Puxa para a fila de chaves documentos PRÓPRIOS em coleta cujo XML arquivado é
 * apenas resumo (`resNFe`) e que não têm job nenhum: sem job eles ficariam em
 * "Coletando" para sempre. O Portal SVRS atende o emitente e devolve o
 * `nfeProc` completo, então a mesma chave vira uma tentativa durável.
 *
 * Só empresas com certificado e-CNPJ vinculado (o portal exige o A1 do
 * contribuinte) e só quando o emitente da nota é a própria empresa: resumo de
 * nota de terceiro espera manifestação, não download.
 */
export function backfillDocumentosResumoToChaves(db: AppDatabase, limit = 5): number {
  const rows = db.all<{ company_id: string; cnpj: string; chave_acesso: string }>(sql`
    SELECT d.company_id, cl.document AS cnpj, d.chave_acesso
      FROM dfe_documents d
      JOIN clients cl ON cl.id = d.company_id
     WHERE d.status = 'COLETANDO'
       AND d.xml_path IS NOT NULL
       AND d.emitente_cnpj = cl.document
       AND NOT EXISTS (
         SELECT 1 FROM dfe_chave_jobs c
          WHERE c.company_id = d.company_id AND c.chave_acesso = d.chave_acesso
       )
       AND EXISTS (
         SELECT 1 FROM certificate_clients cc
           JOIN certificates ce ON ce.id = cc.certificate_id
          WHERE cc.client_id = d.company_id AND ce.document_type = 'CNPJ'
       )
     ORDER BY d.created_at
     LIMIT ${Math.max(1, Math.min(limit, 100))}
  `)
  let criadas = 0
  for (const row of rows) {
    const r = enqueue(db, {
      companyId: row.company_id,
      cnpj: row.cnpj,
      chaves: [row.chave_acesso],
      origem: 'documento-resumo',
    })
    if (r.enfileiradas > 0) criadas += 1
  }
  return criadas
}

/** Enfileira chaves coladas/importadas para uma empresa (idempotente). */
export function enqueueChavesText(
  db: AppDatabase,
  input: { companyId: string; cnpj: string; text: string; origem?: string },
): EnqueueChavesTextResult {
  const { validas, invalidas } = parseChavesNfe(input.text)
  const aceitas = validas.slice(0, MAX_CHAVES_PER_ENQUEUE)
  const excedentes = validas.length - aceitas.length
  const result = enqueue(db, {
    companyId: input.companyId,
    cnpj: input.cnpj,
    chaves: aceitas,
    origem: input.origem ?? 'lote',
    // Ação explícita do usuário: reabre o que estiver parado.
    reabrir: true,
  })
  return { ...result, invalidas: [...invalidas, ...result.invalidas], excedentes }
}

export interface ChaveDoCasoResultado {
  status: string
  detail?: string
}

/**
 * Processa UMA chave específica de um caso do orquestrador.
 *
 * Diferente de `runChaveRecoveryTick`, não escolhe jobs por `listDue` nem toma
 * o lease de empresa: o orquestrador já é dono do despacho e do lease. A fila
 * continua sendo o transporte da tentativa; a decisão de quando rodar é do
 * ledger (dono único do agendamento).
 */
export async function processarChaveDoCaso(
  deps: DfeChaveRecoveryDeps,
  input: { companyId: string; chaveAcesso: string },
): Promise<ChaveDoCasoResultado | null> {
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return { status: 'desativado' }
  if (!deps.isVaultUnlocked()) return { status: 'cofre-bloqueado' }
  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const job = getByCompanyChave(deps.db, input.companyId, input.chaveAcesso)
  if (!job) return null
  if (!claim(deps.db, job.id, nowIso)) return null
  const rootPath =
    deps.rootPath ?? settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const resolverTransportes =
    deps.resolveTransports ??
    ((companyId: string) => resolveDfeTransportsAsync(deps.db, deps.vault, companyId))
  try {
    const done = await processarJob(deps, job, resolverTransportes, rootPath, nowMs)
    return done ? { status: done.status, detail: done.detail } : null
  } catch (err) {
    const attempts = job.attempts + 1
    patchUnlessCancelled(deps.db, job.id, {
      status: 'erro',
      attempts,
      nextRetryAt: new Date(nowMs + backoffMs(attempts)).toISOString(),
      lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
    })
    return { status: 'erro', detail: 'falha inesperada no processamento' }
  }
}
