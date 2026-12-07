import path from 'node:path'
import os from 'node:os'
import { consultarDistribuicao } from './dfe-distribuicao-client'
import { parseResNFe, parseProcNFe, parseEvento } from './dfe-parser'
import { saveRawXml } from './dfe-storage'
import { resolveDfeTransport } from './dfe-transport'
import { processarCiencia } from './dfe-manifestacao-job'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import * as logRepo from './repositories/dfe-sync-logs'
import type { AppDatabase } from '../db/database'
import { clients } from '../db/schema'

export interface SyncResult {
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  erro?: string
  /** XML bruto do último lote — apenas em memória/temporário, nunca em log. */
  raw?: string
}

export interface SyncOptions {
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  backoffMs?: number
  onBatchLocated?: (count: number, cStat: string) => void
  onDocumentSaved?: (doc: docRepo.DfeDocument) => void
}

export interface DfeProgressEvent {
  phase: 'locating' | 'saving' | 'completed' | 'throttled' | 'error'
  locatedCount: number
  savedCount: number
  currentCompanyId?: string
  currentCompanyName: string
  currentCnpj: string
  processedCompanies: number
  totalCompanies: number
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
}

const RUNNING_LOCKS = new Set<string>()

function sanitizeError(err: unknown, cnpj: string): string {
  let msg = err instanceof Error ? err.message : String(err)
  const digits = (cnpj ?? '').replace(/\D/g, '')
  if (digits) msg = msg.split(digits).join('[REDACTED]')
  msg = msg.replace(/\b\d{14}\b/g, '[REDACTED]')
  return msg.slice(0, 1000)
}

const URLS = {
  producao: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
}

function nowMs(now: SyncOptions['now']): number {
  if (typeof now === 'function') return (now as () => number)()
  if (typeof now === 'number') return now
  return Date.now()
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
    // Yield to allow callers to adjust status (e.g. clear backoff) before checks.
    await Promise.resolve()
    const started = now()
    const ctrl = nsuRepo.get(db, companyId, cnpj) ?? nsuRepo.upsert(db, companyId, cnpj, {})
    if (ctrl.status === 'running') {
      return {
        cStat: '999',
        qtdDocumentos: 0,
        qtdEventos: 0,
        erro: 'sync already running for this cnpj',
      }
    }
    if (ctrl.status === 'backoff') {
      const until = ctrl.backoffUntil ? Date.parse(ctrl.backoffUntil) : 0
      if (ctrl.backoffUntil && Number.isFinite(until) && until > now()) {
        return { cStat: '', qtdDocumentos: 0, qtdEventos: 0, erro: 'backoff' }
      }
    }

    nsuRepo.upsert(db, companyId, cnpj, { status: 'running' })

    const ultInicio = ctrl.ultNsu
    let ultNsu = ctrl.ultNsu
    let maxNsu = ctrl.maxNsu
    let qtdDocs = 0
    let qtdEv = 0
    let lastCStat = ''
    let lastRaw: string | undefined
    let erro: string | undefined

    try {
      let loop = true
      while (loop) {
        const res = await consultarDistribuicao(
          URLS[ambiente],
          cnpj,
          ultNsu,
          fetchImpl,
          ambiente === 'producao' ? '1' : '2',
        )
        lastCStat = res.cStat
        lastRaw = res.raw
        if (res.cStat === '656') {
          // consumo indevido -> backoff (padrão NT 2014.002: 60 min), não avançar
          nsuRepo.upsert(db, companyId, cnpj, {
            lastError: '656 consumo indevido',
            status: 'backoff',
            backoffUntil: new Date(now() + backoffMs).toISOString(),
          })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            cstat: res.cStat,
            erro: '656 consumo indevido',
            duracaoMs: now() - started,
          })
          return { cStat: res.cStat, qtdDocumentos: qtdDocs, qtdEventos: qtdEv, erro: '656' }
        }
        if (res.cStat === '137') {
          // sem documentos
          nsuRepo.upsert(db, companyId, cnpj, {
            ultNsu: res.ultNsu,
            maxNsu: res.maxNsu,
            lastSyncAt: new Date(now()).toISOString(),
            lastError: null,
            status: 'idle',
            backoffUntil: null,
          })
          logRepo.create(db, {
            companyId,
            ultNsuInicio: ultInicio,
            ultNsuFim: res.ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            cstat: res.cStat,
            erro: null,
            duracaoMs: now() - started,
          })
          return { cStat: res.cStat, qtdDocumentos: qtdDocs, qtdEventos: qtdEv, raw: lastRaw }
        }

        if (res.documentos.length > 0) {
          options?.onBatchLocated?.(res.documentos.length, res.cStat)
        }

        // cStat 138 ou docs
        for (const d of res.documentos) {
          try {
            const nsuDoc = d.nsu
            if (/^(?:resNFe|resCTe|resMDFe)/i.test(d.schema)) {
              const parsed = parseResNFe(d.xml)
              if (parsed) {
                const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, d.xml)
                const savedDoc = docRepo.upsert(db, {
                  companyId,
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
                  rawResumoJson: JSON.stringify(parsed.raw),
                })
                qtdDocs++
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (
              /^(?:procNFe|nfeProc|procCTe|cteProc|procCTeOS|cteOSProc|procMDFe|mdfeProc)/i.test(
                d.schema,
              )
            ) {
              const parsed = parseProcNFe(d.xml)
              if (parsed) {
                const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, d.xml, {
                  overwriteIfComplete: true,
                })
                const existing = docRepo.getByChave(db, companyId, parsed.chaveAcesso)
                const savedDoc = docRepo.upsert(db, {
                  companyId,
                  chaveAcesso: parsed.chaveAcesso,
                  modelo: parsed.modelo,
                  tipo: parsed.tipo,
                  nsu: nsuDoc,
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
                  rawResumoJson: existing?.rawResumoJson ?? JSON.stringify(parsed.raw),
                })
                qtdDocs++
                options?.onDocumentSaved?.(savedDoc)
              }
            } else if (/^(?:resEvento|procEvento)/i.test(d.schema)) {
              const ev = parseEvento(d.xml)
              if (ev) {
                const safeEvName = `${ev.chaveAcesso}-ev-${ev.tpEvento}-${(nsuDoc || '1').replace(/\D/g, '') || '1'}`
                const stored = await saveRawXml(rootPath, companyId, safeEvName, d.xml)
                const ddoc = docRepo.getByChave(db, companyId, ev.chaveAcesso)
                eventRepo.create(db, {
                  dfeDocumentId: ddoc?.id ?? null,
                  chaveAcesso: ev.chaveAcesso,
                  tpEvento: ev.tpEvento,
                  descricaoEvento: ev.descricao,
                  nsu: nsuDoc,
                  xmlPath: stored.relativePath,
                  dataEvento: null,
                })
                qtdEv++
              }
            }
          } catch {
            // erro em um doc não para o lote
          }
        }

        // avançar NSU apenas após processar lote
        ultNsu = res.ultNsu || ultNsu
        maxNsu = res.maxNsu || maxNsu
        nsuRepo.upsert(db, companyId, cnpj, {
          ultNsu,
          maxNsu,
        })

        // controle de requisição: pequeno intervalo para não sobrecarregar SEFAZ
        await sleep(intervalMs)
        // continuar se recebeu 50 docs
        if (res.documentos.length < 50) {
          loop = false
        }
      }

      nsuRepo.upsert(db, companyId, cnpj, {
        ultNsu,
        maxNsu,
        lastSyncAt: new Date(now()).toISOString(),
        lastError: null,
        status: 'idle',
        backoffUntil: null,
      })
      logRepo.create(db, {
        companyId,
        ultNsuInicio: ultInicio,
        ultNsuFim: ultNsu,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        cstat: lastCStat || '138',
        erro: null,
        duracaoMs: now() - started,
      })
      return { cStat: lastCStat || '138', qtdDocumentos: qtdDocs, qtdEventos: qtdEv, raw: lastRaw }
    } catch (e) {
      erro = sanitizeError(e, cnpj)
      try {
        nsuRepo.upsert(db, companyId, cnpj, { lastError: erro, status: 'error' })
      } catch {
        /* ignore */
      }
      try {
        logRepo.create(db, {
          companyId,
          ultNsuInicio: ultInicio,
          ultNsuFim: ultNsu,
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          cstat: lastCStat,
          erro,
          duracaoMs: now() - started,
        })
      } catch {
        /* ignore */
      }
      return { cStat: lastCStat, qtdDocumentos: qtdDocs, qtdEventos: qtdEv, erro }
    }
  } finally {
    RUNNING_LOCKS.delete(key)
  }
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
  const rootPath = options?.rootPath ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const intervalMs = options?.intervalMs ?? 800
  const companyDelayMs = options?.companyDelayMs ?? 300

  const allClients = db
    .select()
    .from(clients)
    .all()
    .filter((c) => {
      if (c.status !== 'active') return false
      if (options?.companyId && options.companyId !== 'all') {
        return c.id === options.companyId
      }
      const digits = (c.document ?? '').replace(/\D/g, '')
      return c.type === 'PJ' || digits.length === 14
    })

  // Resolve transporte para cada empresa PJ ativa
  const evaluated = allClients.map((client) => {
    const cnpj = (client.document ?? '').replace(/\D/g, '')
    const transport = options?.fetchImpl
      ? { fetchImpl: options.fetchImpl, certificateId: 'injected' }
      : resolveDfeTransport(db, vault, client.id)
    return { client, cnpj, transport }
  })

  // Se houver empresas com certificado e-CNPJ válido no cofre, foca a varredura nelas
  const withCert = evaluated.filter((item) => Boolean(item.transport) && item.cnpj.length === 14)
  const targets =
    withCert.length > 0 ? withCert : evaluated.filter((item) => item.cnpj.length === 14)

  const totalCompanies = targets.length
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
    const { client, cnpj, transport } = targets[idx]!

    // 1. Verifica cooldown / backoff (cStat 656) antes de qualquer chamada à SEFAZ
    const ctrl = nsuRepo.get(db, client.id, cnpj)
    if (ctrl?.status === 'backoff' && ctrl.backoffUntil) {
      const until = Date.parse(ctrl.backoffUntil)
      if (Number.isFinite(until) && until > now()) {
        throttledCount++
        processedCompanies++
        const remainingMin = Math.max(1, Math.ceil((until - now()) / 60_000))
        options?.onProgress?.({
          phase: 'throttled',
          locatedCount,
          savedCount,
          currentCompanyId: client.id,
          currentCompanyName: client.name,
          currentCnpj: cnpj,
          processedCompanies,
          totalCompanies,
          cStat: '656',
          message: `${client.name}: em cooldown SEFAZ (cStat 656 — aguarde ~${remainingMin} min).`,
        })
        results.push({
          companyId: client.id,
          companyName: client.name,
          cnpj,
          cStat: '656',
          qtdDocumentos: 0,
          qtdEventos: 0,
          status: 'throttled',
          erro: 'backoff',
        })
        continue
      }
    }

    if (!transport) {
      processedCompanies++
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj,
        cStat: '',
        qtdDocumentos: 0,
        qtdEventos: 0,
        status: 'no_certificate',
        erro: 'Certificado A1 (e-CNPJ) nao disponivel no cofre para esta empresa',
      })
      continue
    }

    options?.onProgress?.({
      phase: 'locating',
      locatedCount,
      savedCount,
      currentCompanyId: client.id,
      currentCompanyName: client.name,
      currentCnpj: cnpj,
      processedCompanies,
      totalCompanies,
      message: `Consultando SEFAZ (${idx + 1}/${totalCompanies}): ${client.name}...`,
    })

    const res = await syncCompany(db, client.id, cnpj, ambiente, transport.fetchImpl, rootPath, {
      sleep,
      now,
      intervalMs,
      onBatchLocated: (batchCount, cStat) => {
        locatedCount += batchCount
        options?.onProgress?.({
          phase: 'locating',
          locatedCount,
          savedCount,
          currentCompanyId: client.id,
          currentCompanyName: client.name,
          currentCnpj: cnpj,
          processedCompanies,
          totalCompanies,
          cStat,
          message: `Localizando notas: ${locatedCount} localizada(s) (${client.name})...`,
        })
      },
      onDocumentSaved: () => {
        savedCount++
        if (locatedCount < savedCount) locatedCount = savedCount
        options?.onProgress?.({
          phase: 'saving',
          locatedCount,
          savedCount,
          currentCompanyId: client.id,
          currentCompanyName: client.name,
          currentCnpj: cnpj,
          processedCompanies,
          totalCompanies,
          message: `Localizando notas: ${locatedCount} | Salvando: ${savedCount} nota(s)...`,
        })
        options?.onCompanyChanged?.(client.id)
      },
    })

    processedCompanies++
    eventosCount += res.qtdEventos

    if (res.cStat === '656' || res.erro === '656' || res.erro === 'backoff') {
      throttledCount++
      options?.onProgress?.({
        phase: 'throttled',
        locatedCount,
        savedCount,
        currentCompanyId: client.id,
        currentCompanyName: client.name,
        currentCnpj: cnpj,
        processedCompanies,
        totalCompanies,
        cStat: '656',
        message: `${client.name}: SEFAZ solicitou intervalo (cStat 656). Cooldown ativado.`,
      })
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj,
        cStat: '656',
        qtdDocumentos: res.qtdDocumentos,
        qtdEventos: res.qtdEventos,
        status: 'throttled',
        erro: res.erro,
      })
    } else if (res.erro) {
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj,
        cStat: res.cStat,
        qtdDocumentos: res.qtdDocumentos,
        qtdEventos: res.qtdEventos,
        status: 'error',
        erro: res.erro,
      })
    } else {
      // Processar ciência automática para novos resumos coletados
      if (res.qtdDocumentos > 0) {
        try {
          await processarCiencia(db, client.id, cnpj, ambiente, transport.fetchImpl)
        } catch {
          // Ciência automática não deve bloquear o lote
        }
        options?.onCompanyChanged?.(client.id)
      }
      results.push({
        companyId: client.id,
        companyName: client.name,
        cnpj,
        cStat: res.cStat,
        qtdDocumentos: res.qtdDocumentos,
        qtdEventos: res.qtdEventos,
        status: 'completed',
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
