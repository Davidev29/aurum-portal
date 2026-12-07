import path from 'node:path'
import fs from 'node:fs/promises'
import { parseEvento, parseProcNFe, modeloFromChave, type DfeResumo } from './dfe-parser'
import { isCompleteDfeXml, saveRawXml } from './dfe-storage'
import { buildDfeFileName, buildDfeSubDir, resolveClientFolder } from './dfe-sync'
import {
  consultarDistribuicaoServico,
  consultarNsuServico,
  isCstatConsumoIndevido,
  servicoDistribuicao,
  ufCodigoIbge,
  type DfeServicoDistribuicaoId,
} from './dfe-servico-distribuicao'
import * as serviceNsuRepo from './repositories/dfe-service-nsu-control'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import * as logRepo from './repositories/dfe-sync-logs'
import type { AppDatabase } from '../db/database'

/**
 * Coleta DF-e dos serviços CT-e (57/67/64) e MDF-e (58) via distribuição
 * nacional própria. Espelha a robustez do `syncCompany` da NF-e (lotes de 50,
 * NSU só avança com zero falhas, backoff de consumo indevido, guarda de
 * atribuição, XML+PDF arquivados) SEM tocar em nenhum caminho da NF-e:
 * cursor/backoff/lock vivem em `dfe_service_nsu_control` por serviço+ambiente.
 *
 * Diferenças para a NF-e (NTs 2015.002 CT-e e MDF-e):
 * - documentos chegam COMPLETOS (`procCTe`/`procMDFe`); não há resumo+ciência;
 * - consumo indevido: CT-e `656`, MDF-e `678`;
 * - MDF-e pode responder `730` com `NSUMin` quando o ultNSU é antigo demais:
 *   o cursor é reposicionado para `NSUMin-1` e a consulta é refeita (máx. 2x);
 * - a fila do CT-e mistura 57/67/64 (GTV-e): modelos fora do serviço geram
 *   `failedDocs` (NSU retido) — nunca avanço silencioso.
 */

export interface SyncServicoResult {
  cStat: string
  qtdDocumentos: number
  qtdEventos: number
  erro?: string
  servico: DfeServicoDistribuicaoId
}

export interface SyncServicoOptions {
  sleep?: (ms: number) => Promise<void>
  now?: number | (() => number)
  intervalMs?: number
  backoffMs?: number
  /** UF do cliente (cUFAutor CT-e / cUF header MDF-e). Default: SP (35). */
  cUF?: string
  onBatchLocated?: (count: number, cStat: string) => void
  onDocumentSaved?: (doc: docRepo.DfeDocument) => void
}

const RUNNING_LOCKS = new Set<string>()

function sanitizeError(err: unknown, cnpj: string): string {
  let msg = err instanceof Error ? err.message : String(err)
  const digits = (cnpj ?? '').replace(/\D/g, '')
  if (digits) msg = msg.split(digits).join('[REDACTED]')
  msg = msg
    .replace(/\b\d{44}\b/g, '[REDACTED]')
    .replace(/\b\d{14}\b/g, '[REDACTED]')
    .replace(/\b\d{11}\b/g, '[REDACTED]')
  return msg.slice(0, 1000)
}

function nowMs(now: SyncServicoOptions['now']): number {
  if (typeof now === 'function') return (now as () => number)()
  if (typeof now === 'number') return now
  return Date.now()
}

function temVinculoComCnpj(parsed: DfeResumo, consultedDigits: string): boolean {
  if (!consultedDigits) return false
  const poles = [
    parsed.emitenteCnpj,
    parsed.destinatarioCnpj,
    parsed.tomadorCnpj,
    parsed.remetenteCnpj,
    parsed.expedidorCnpj,
    parsed.recebedorCnpj,
    parsed.proprietarioCnpj,
    ...(parsed.autXmlCnpjs ?? []),
  ]
    .map((v) => (v ?? '').replace(/\D/g, ''))
    .filter(Boolean)
  return poles.includes(consultedDigits)
}

/**
 * Persiste um documento completo do serviço (XML + PDF + upsert COMPLETO).
 * Lança erro quando o XML não parseia, o modelo é de outro serviço ou nenhum
 * polo/`autXML` vincula o documento ao CNPJ consultado — o chamador conta a
 * falha e NÃO avança o NSU.
 */
async function saveCompleteServicoDocument(
  db: AppDatabase,
  servicoId: DfeServicoDistribuicaoId,
  companyId: string,
  cnpjConsultado: string,
  rootPath: string,
  xml: string,
  nsuDoc: string | null,
): Promise<docRepo.DfeDocument> {
  const servico = servicoDistribuicao(servicoId)
  const parsed = parseProcNFe(xml)
  if (!parsed) throw new Error('documento completo ilegive (parse)')
  if (!servico.modelosAceitos.includes(parsed.modelo)) {
    throw new Error(`modelo ${parsed.modelo} fora do servico ${servico.rotulo}`)
  }
  const consulted = cnpjConsultado.replace(/\D/g, '')
  if (!temVinculoComCnpj(parsed, consulted)) {
    throw new Error('documento sem vinculo com o CNPJ consultado')
  }

  const clientFolder = resolveClientFolder(db, companyId)
  const stored = await saveRawXml(rootPath, companyId, parsed.chaveAcesso, xml, {
    overwriteIfComplete: true,
    subDir: buildDfeSubDir(clientFolder, parsed.modelo, parsed.dataEmissao, parsed.numero, 'XML'),
    fileName: buildDfeFileName(parsed.numero, 'xml', parsed.modelo),
  })

  const existing = docRepo.getByChave(db, companyId, parsed.chaveAcesso)
  const savedDoc = docRepo.upsert(db, {
    companyId,
    chaveAcesso: parsed.chaveAcesso,
    modelo: parsed.modelo,
    tipo: parsed.tipo,
    nsu: nsuDoc,
    status:
      parsed.status === 'CANCELADO'
        ? 'CANCELADO'
        : parsed.status === 'DENEGADO'
          ? 'DENEGADO'
          : 'COMPLETO',
    emitenteCnpj: parsed.emitenteCnpj,
    emitenteNome: parsed.emitenteNome,
    destinatarioCnpj: parsed.destinatarioCnpj,
    destinatarioNome: parsed.destinatarioNome,
    tomadorCnpj: parsed.tomadorCnpj,
    tomadorNome: parsed.tomadorNome,
    remetenteCnpj: parsed.remetenteCnpj ?? null,
    remetenteNome: parsed.remetenteNome ?? null,
    expedidorCnpj: parsed.expedidorCnpj ?? null,
    expedidorNome: parsed.expedidorNome ?? null,
    recebedorCnpj: parsed.recebedorCnpj ?? null,
    recebedorNome: parsed.recebedorNome ?? null,
    consultaCnpj: consulted,
    cfop: parsed.cfop,
    numero: parsed.numero,
    serie: parsed.serie,
    valorTotal: parsed.valorTotal,
    dataEmissao: parsed.dataEmissao,
    xmlPath: stored.relativePath,
    xmlHash: stored.hash,
    rawResumoJson: JSON.stringify({
      ...parsed.raw,
      autXmlCnpjs: parsed.autXmlCnpjs ?? [],
      consultaCnpj: consulted,
    }),
  })

  // PDF (DACTE/DAMDFE) best-effort — GTV-e (64) fora deste escopo de layout.
  if (parsed.modelo === '57' || parsed.modelo === '67' || parsed.modelo === '58') {
    try {
      const { generateDfePdf } = await import('./dfe-pdf')
      const pdfBytes = await generateDfePdf(savedDoc, xml)
      const pdfSubDir = buildDfeSubDir(
        clientFolder,
        parsed.modelo,
        parsed.dataEmissao,
        parsed.numero,
        'PDF',
      )
      const pdfDir = path.join(rootPath, pdfSubDir)
      await fs.mkdir(pdfDir, { recursive: true })
      await fs.writeFile(
        path.join(pdfDir, buildDfeFileName(parsed.numero, 'pdf', parsed.modelo)),
        Buffer.from(pdfBytes),
      )
    } catch {
      // PDF é regenerado pelo worker de integridade se faltar
    }
  }
  void existing
  return savedDoc
}

function isEventDoc(schema: string, xml: string): boolean {
  return (
    /evento/i.test(schema) || /<(?:\w+:)?(?:procEvento|resEvento|evento|envEvento)\b/i.test(xml)
  )
}

export async function syncServiceCompany(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  servicoId: DfeServicoDistribuicaoId,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
  options?: SyncServicoOptions,
): Promise<SyncServicoResult> {
  const servico = servicoDistribuicao(servicoId)
  const sleep = options?.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const intervalMs = options?.intervalMs ?? 1000
  const backoffMs = options?.backoffMs ?? 60 * 60_000
  const now = () => nowMs(options?.now)
  const cUF = options?.cUF ? ufCodigoIbge(options.cUF) : '35'
  const url = servico.urls[ambiente]
  const tpAmb = ambiente === 'producao' ? '1' : '2'
  const lockKey = `${servicoId}::${ambiente}::${companyId}::${cnpj}`

  if (RUNNING_LOCKS.has(lockKey)) {
    return {
      cStat: '999',
      qtdDocumentos: 0,
      qtdEventos: 0,
      erro: 'sync already running for this cnpj/servico',
      servico: servicoId,
    }
  }
  RUNNING_LOCKS.add(lockKey)
  try {
    const started = now()
    if (!serviceNsuRepo.get(db, companyId, cnpj, servicoId, ambiente)) {
      serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, { status: 'idle' })
    }
    let ctrl = serviceNsuRepo.get(db, companyId, cnpj, servicoId, ambiente)!
    if (ctrl.status === 'running') {
      const updatedMs = Date.parse(ctrl.updatedAt)
      if (!Number.isFinite(updatedMs) || now() - updatedMs >= 10 * 60 * 1000) {
        serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
          status: 'idle',
          lastError: 'lock orfao curado no syncServiceCompany',
        })
        ctrl = serviceNsuRepo.get(db, companyId, cnpj, servicoId, ambiente)!
      } else {
        return {
          cStat: '999',
          qtdDocumentos: 0,
          qtdEventos: 0,
          erro: 'sync already running for this cnpj/servico',
          servico: servicoId,
        }
      }
    }
    if (ctrl.status === 'backoff' && ctrl.backoffUntil) {
      const until = Date.parse(ctrl.backoffUntil)
      if (Number.isFinite(until) && until > now()) {
        return { cStat: '', qtdDocumentos: 0, qtdEventos: 0, erro: 'backoff', servico: servicoId }
      }
    }

    serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, { status: 'running' })
    const ultInicio = ctrl.ultNsu
    let ultNsu = ctrl.ultNsu
    let maxNsu = ctrl.maxNsu
    let qtdDocs = 0
    let qtdEv = 0
    let failedDocs = 0
    let lastCStat = ''
    let resets730 = 0

    try {
      let loop = true
      while (loop) {
        const res = await consultarDistribuicaoServico(
          servicoId,
          url,
          cnpj,
          ultNsu,
          fetchImpl,
          tpAmb,
          {
            cUF,
          },
        )
        lastCStat = res.cStat

        if (isCstatConsumoIndevido(servicoId, res.cStat)) {
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
            lastError: `${res.cStat} consumo indevido`,
            status: 'backoff',
            backoffUntil: new Date(now() + backoffMs).toISOString(),
          })
          logRepo.create(db, {
            companyId,
            service: servicoId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            cstat: res.cStat,
            erro: `${res.cStat} consumo indevido`,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: res.cStat,
            servico: servicoId,
          }
        }

        if (res.cStat === '730' && res.nsuMin && resets730 < 2) {
          // ultNSU anterior à janela disponível (MDF-e 6 meses): reposiciona e repete.
          const minNum = BigInt(res.nsuMin.replace(/\D/g, '') || '0')
          ultNsu = (minNum > 0n ? minNum - 1n : 0n).toString().padStart(15, '0')
          resets730++
          continue
        }

        if (res.cStat === '137') {
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
            ultNsu: res.ultNsu,
            maxNsu: res.maxNsu,
            lastSyncAt: new Date(now()).toISOString(),
            lastError: null,
            status: 'idle',
            backoffUntil: null,
          })
          logRepo.create(db, {
            companyId,
            service: servicoId,
            ultNsuInicio: ultInicio,
            ultNsuFim: res.ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            cstat: res.cStat,
            erro: null,
            duracaoMs: now() - started,
          })
          return { cStat: res.cStat, qtdDocumentos: qtdDocs, qtdEventos: qtdEv, servico: servicoId }
        }

        if (res.cStat !== '138' && res.documentos.length === 0) {
          const msg = sanitizeError(
            `SEFAZ rejeitou a consulta ${servico.rotulo} (cStat ${res.cStat || 'sem-cStat'}): ${res.xMotivo || 'sem detalhe'}`,
            cnpj,
          )
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
            lastError: msg,
            status: 'error',
          })
          logRepo.create(db, {
            companyId,
            service: servicoId,
            ultNsuInicio: ultInicio,
            ultNsuFim: ultNsu,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            cstat: res.cStat,
            erro: msg,
            duracaoMs: now() - started,
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            servico: servicoId,
          }
        }

        if (res.ultNsu && ultNsu && res.ultNsu < ultNsu) {
          // NSU regressivo/poison: nunca retroceder o cursor do serviço.
          const msg = sanitizeError(
            `ultNSU regressivo ignorado (${res.ultNsu} < ${ultNsu}) no servico ${servico.rotulo}`,
            cnpj,
          )
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
            lastError: msg,
            status: 'error',
          })
          return {
            cStat: res.cStat,
            qtdDocumentos: qtdDocs,
            qtdEventos: qtdEv,
            erro: msg,
            servico: servicoId,
          }
        }

        if (res.documentos.length > 0) options?.onBatchLocated?.(res.documentos.length, res.cStat)

        for (const d of res.documentos) {
          try {
            if (isEventDoc(d.schema, d.xml)) {
              const ev = parseEvento(d.xml)
              if (!ev) throw new Error('evento ilegive (parse)')
              const evModelo = modeloFromChave(ev.chaveAcesso)
              if (evModelo && !servico.modelosAceitos.includes(evModelo)) {
                throw new Error(`evento de modelo ${evModelo} fora do servico ${servico.rotulo}`)
              }
              const safeEvName = `${ev.chaveAcesso}-ev-${ev.tpEvento}-${(d.nsu || '1').replace(/\D/g, '') || '1'}`
              const stored = await saveRawXml(rootPath, companyId, safeEvName, d.xml)
              const ddoc = docRepo.getByChave(db, companyId, ev.chaveAcesso)
              if (!eventRepo.getByChaveAndTipo(db, ev.chaveAcesso, ev.tpEvento)) {
                eventRepo.create(db, {
                  dfeDocumentId: ddoc?.id ?? null,
                  chaveAcesso: ev.chaveAcesso,
                  tpEvento: ev.tpEvento,
                  descricaoEvento: ev.descricao,
                  nsu: d.nsu,
                  xmlPath: stored.relativePath,
                  dataEvento: null,
                })
              }
              if (ddoc && ev.tpEvento === servico.tpEventoCancelamento) {
                docRepo.updateStatus(db, ddoc.id, 'CANCELADO')
              }
              qtdEv++
            } else if (isCompleteDfeXml(d.xml)) {
              const savedDoc = await saveCompleteServicoDocument(
                db,
                servicoId,
                companyId,
                cnpj,
                rootPath,
                d.xml,
                d.nsu || null,
              )
              qtdDocs++
              options?.onDocumentSaved?.(savedDoc)
            } else {
              // Schema/conteúdo desconhecido neste serviço: falha (nunca avançar em silêncio).
              throw new Error(
                `documento nao classificavel no servico ${servico.rotulo} (schema=${d.schema || 'vazio'})`,
              )
            }
          } catch {
            failedDocs++
          }
        }

        if (failedDocs > 0) {
          const msg = `${failedDocs} documento(s) falharam no servico ${servico.rotulo}; NSU mantido para retry`
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
            lastError: msg,
            status: 'error',
          })
          loop = false
        } else {
          ultNsu = res.ultNsu || ultNsu
          maxNsu = res.maxNsu || maxNsu
          serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, { ultNsu, maxNsu })
          await sleep(intervalMs)
          if (res.documentos.length < 50) loop = false
        }
      }

      if (failedDocs > 0) {
        const msg = `${failedDocs} documento(s) falharam no servico ${servico.rotulo}; NSU mantido para retry`
        serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
          lastError: msg,
          status: 'error',
        })
        logRepo.create(db, {
          companyId,
          service: servicoId,
          ultNsuInicio: ultInicio,
          ultNsuFim: ultNsu,
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          cstat: lastCStat || '138',
          erro: msg,
          duracaoMs: now() - started,
        })
        return {
          cStat: lastCStat || '138',
          qtdDocumentos: qtdDocs,
          qtdEventos: qtdEv,
          erro: msg,
          servico: servicoId,
        }
      }

      serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
        ultNsu,
        maxNsu,
        lastSyncAt: new Date(now()).toISOString(),
        lastError: null,
        status: 'idle',
        backoffUntil: null,
      })
      logRepo.create(db, {
        companyId,
        service: servicoId,
        ultNsuInicio: ultInicio,
        ultNsuFim: ultNsu,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        cstat: lastCStat || '138',
        erro: null,
        duracaoMs: now() - started,
      })
      return {
        cStat: lastCStat || '138',
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        servico: servicoId,
      }
    } catch (e) {
      const erro = sanitizeError(e, cnpj)
      try {
        serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
          lastError: erro,
          status: 'error',
        })
      } catch {
        /* ignore */
      }
      try {
        logRepo.create(db, {
          companyId,
          service: servicoId,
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
      return {
        cStat: lastCStat,
        qtdDocumentos: qtdDocs,
        qtdEventos: qtdEv,
        erro,
        servico: servicoId,
      }
    }
  } finally {
    RUNNING_LOCKS.delete(lockKey)
  }
}

/**
 * Recupera/baixa um documento completo do serviço pelo NSU conhecido
 * (`consNSU` — único fallback oficial; `consChCTe/consChMDFe` não constam das
 * NTs). Usado para reparar arquivo ausente/corrompido sem fabricar XML.
 * Retorna true se salvou/atualizou o documento completo da chave esperada.
 */
export async function fetchDocumentoServicoPorNsu(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  servicoId: DfeServicoDistribuicaoId,
  nsu: string,
  chaveEsperada: string,
  ambiente: 'producao' | 'homologacao',
  fetchImpl: typeof fetch,
  rootPath: string,
  options?: { cUF?: string },
): Promise<boolean> {
  const servico = servicoDistribuicao(servicoId)
  const res = await consultarNsuServico(
    servicoId,
    servico.urls[ambiente],
    cnpj,
    nsu,
    fetchImpl,
    ambiente === 'producao' ? '1' : '2',
    { cUF: options?.cUF ? ufCodigoIbge(options.cUF) : '35' },
  )
  if (isCstatConsumoIndevido(servicoId, res.cStat)) {
    try {
      serviceNsuRepo.upsert(db, companyId, cnpj, servicoId, ambiente, {
        lastError: `${res.cStat} consumo indevido (consNSU)`,
        status: 'backoff',
        backoffUntil: new Date(Date.now() + 60 * 60_000).toISOString(),
      })
    } catch {
      /* proteção anti-consumo não bloqueia o retorno */
    }
    return false
  }
  let saved = false
  for (const d of res.documentos) {
    try {
      if (!isCompleteDfeXml(d.xml)) continue
      const parsed = parseProcNFe(d.xml)
      if (!parsed || parsed.chaveAcesso !== chaveEsperada) continue
      await saveCompleteServicoDocument(
        db,
        servicoId,
        companyId,
        cnpj,
        rootPath,
        d.xml,
        d.nsu || nsu,
      )
      saved = true
    } catch {
      continue
    }
  }
  return saved
}
