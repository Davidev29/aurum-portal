import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import type { AppSettings } from '../../../shared/types'
import type { AppDatabase } from '../db/database'
import { dfeStatusChecks } from '../db/schema'
import { logger } from '../logger'
import { withCompanyLease } from './dfe-company-lease'
interface MandatoRuntime {
  estado(companyId: string): {
    pausada?: boolean
    modo?: string
    bloqueada?: boolean
    motivo?: string
  }
  recheckEm(nowMs: number): string
}
import { ingerirEventoDfe, registrarQuarentenaDfe, validarXmlDfe } from './dfe-ingestao'
import { classificarCStat } from './dfe-error-classification'
import { sanitizeDfePortalError } from './dfe-error-sanitize'
import { statusDeXmlCompleto, resolverStatusPersistido } from './dfe-status-policy'
import { saveRawXml } from './dfe-storage'
import { resolveDfeEventoSubDir } from './dfe-sync'
import { resolveDfeTransportsAsync } from './dfe-transport'
import {
  consultarProtocoloNfe,
  type ConsultaProtocoloResultado,
} from './nfe-consulta-protocolo-client'
import * as docRepo from './repositories/dfe-documents'
import * as nsuRepo from './repositories/dfe-nsu-control'
import * as chaveJobsRepo from './repositories/dfe-chave-jobs'
import * as statusRepo from './repositories/dfe-status-checks'
import type { DfeStatusCheck } from './repositories/dfe-status-checks'

/**
 * Verificação autônoma de status das NF-e/NFC-e já arquivadas
 * (`NFeConsultaProtocolo4`, mTLS com o A1).
 *
 * - agenda durável por chave (v53), sem reconsultar terminal em vão;
 * - autorizada = rechecagem diária; cancelada/denegada/inexistente = terminal;
 * - 656 compartilha o breaker de consumo por CNPJ com as demais lanes;
 * - toda escrita de status passa por `resolverStatusPersistido` (terminal
 *   nunca regride) e eventos devolvidos são absorvidos na trilha.
 */

const HORA_MS = 60 * 60_000
const LEASE_MS = 5 * 60_000
const RETRY_MS = [15 * 60_000, HORA_MS, 6 * HORA_MS, 24 * HORA_MS]
const RECHECK_AUTORIZADA_MS = 24 * HORA_MS

function retryMs(attempts: number): number {
  return RETRY_MS[Math.min(Math.max(attempts - 1, 0), RETRY_MS.length - 1)]!
}

/** Jitter determinístico (0–5h) para não vencer todo o lote no mesmo minuto. */
function jitterMs(chave: string): number {
  let soma = 0
  for (const c of chave) soma = (soma + c.charCodeAt(0)) % 360
  return soma * 60_000
}

export interface DfeStatusRunnerDeps {
  db: AppDatabase
  getSettings: () => AppSettings
  isVaultUnlocked: () => boolean
  vault: unknown
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Teto de consultas por invocação (default 20). */
  maxPerTick?: number
  /** Intervalo entre consultas (default 1500 ms). */
  pacingMs?: number
  rootPath?: string
  resolveTransport?: (
    companyId: string,
  ) => Promise<{ fetchImpl: typeof fetch; cnpj: string } | null>
  consultarProtocolo?: (input: {
    chave: string
    fetchImpl: typeof fetch
    tpAmb: '1' | '2'
  }) => Promise<ConsultaProtocoloResultado>
  /**
   * Mandato em runtime (pausa global/por empresa e modo efetivo). Empresa
   * bloqueada não é reivindicada: sem transporte, sem consulta e sem tentativa;
   * a linha é rechecada em 15 min.
   */
  mandato?: MandatoRuntime
}

export interface DfeStatusRunnerResult {
  ran: boolean
  skipped?: string
  consultados: number
  autorizadas: number
  canceladas: number
  denegadas: number
  inexistentes: number
  bloqueados: number
  erros: number
  xmlsIngeridos: number
  eventosAbsorvidos: number
  /** Nota local CANCELADO/DENEGADO mas SEFAZ diz autorizada (ou o inverso). */
  divergencias: number
  /** Linhas adiadas (15 min) por pausa global/empresa ou mandato ilegível. */
  pausadas: number
  /** Linhas puladas por modo `on`/`off` (agenda intocada: dono é outro). */
  bloqueadasPorModo: number
}

function vazio(skipped: string): DfeStatusRunnerResult {
  return {
    ran: false,
    skipped,
    consultados: 0,
    autorizadas: 0,
    canceladas: 0,
    denegadas: 0,
    inexistentes: 0,
    bloqueados: 0,
    erros: 0,
    xmlsIngeridos: 0,
    eventosAbsorvidos: 0,
    divergencias: 0,
    pausadas: 0,
    bloqueadasPorModo: 0,
  }
}

/**
 * Adia UMA linha da agenda para o recheck do mandato.
 *
 * Escrita mínima: só `proxima_consulta_at` (e updated_at). NÃO mexe em
 * tentativas, situação, veredito, última consulta nem lock — uma pausa não é
 * uma consulta e não pode apagar o histórico da chave.
 */
function adiarCheck(
  db: AppDatabase,
  check: { companyId: string; chaveAcesso: string; ambiente: string },
  proximaConsultaAt: string,
  nowIso: string,
): void {
  db.update(dfeStatusChecks)
    .set({ proximaConsultaAt, updatedAt: nowIso })
    .where(
      and(
        eq(dfeStatusChecks.companyId, check.companyId),
        eq(dfeStatusChecks.chaveAcesso, check.chaveAcesso),
        eq(dfeStatusChecks.ambiente, check.ambiente),
      ),
    )
    .run()
}

export async function runDfeStatusTick(deps: DfeStatusRunnerDeps): Promise<DfeStatusRunnerResult> {
  const settings = deps.getSettings()
  if (settings.dfeModuleEnabled === false) return vazio('desativado')
  if (!deps.isVaultUnlocked()) return vazio('cofre-bloqueado')

  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const db = deps.db
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const maxPerTick = Math.max(1, Math.min(deps.maxPerTick ?? 20, 200))
  const pacingMs = Math.max(0, deps.pacingMs ?? 1_500)
  const rootPath =
    deps.rootPath ?? settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')

  statusRepo.ensureFromDocuments(db, nowIso)
  statusRepo.recoverStale(db, nowIso)
  const devidos = statusRepo.listDue(db, nowIso, maxPerTick)
  const result: DfeStatusRunnerResult = { ...vazio(''), ran: true, skipped: undefined }
  const due: DfeStatusCheck[] = []
  for (const check of devidos) {
    // Mandato: a empresa não é reivindicada. Pausa empurra a próxima consulta
    // (15 min) sem tentativa, transporte ou mudança de veredito; modo `on`/`off`
    // só pula, porque a agenda é do orquestrador ou está desligada.
    const estado = deps.mandato?.estado(check.companyId)
    if (estado?.pausada) {
      try {
        adiarCheck(db, check, deps.mandato!.recheckEm(nowMs), nowIso)
      } catch {
        /* adiamento nunca derruba o tick */
      }
      result.pausadas += 1
      continue
    }
    if (estado && estado.modo !== 'shadow') {
      result.bloqueadasPorModo += 1
      continue
    }
    due.push(check)
  }
  if (due.length === 0) {
    return {
      ...result,
      ran: false,
      skipped:
        result.pausadas > 0 || result.bloqueadasPorModo > 0
          ? 'empresas-bloqueadas-pelo-mandato'
          : 'sem-status-pendente',
    }
  }

  const transporteCache = new Map<string, Array<{ fetchImpl: typeof fetch; cnpj: string }>>()
  const transportesDe = async (companyId: string) => {
    const cache = transporteCache.get(companyId)
    if (cache) return cache
    let lista: Array<{ fetchImpl: typeof fetch; cnpj: string }> = []
    try {
      if (deps.resolveTransport) {
        const t = await deps.resolveTransport(companyId)
        lista = t ? [t] : []
      } else {
        lista = (await resolveDfeTransportsAsync(db, deps.vault, companyId)).map((t) => ({
          fetchImpl: t.fetchImpl,
          cnpj: t.cnpj,
        }))
      }
    } catch {
      lista = []
    }
    transporteCache.set(companyId, lista)
    return lista
  }
  const consultar = deps.consultarProtocolo ?? consultarProtocoloNfe

  for (const check of due) {
    if (!statusRepo.claim(db, check, nowIso, LEASE_MS)) continue
    const dentroDoLease = await withCompanyLease(db, check.companyId, async () => {
      try {
        await processarCheck({
          deps,
          check,
          nowMs,
          rootPath,
          resolverTransportes: transportesDe,
          consultar,
          result,
          pacingMs,
          sleep,
        })
      } catch (err) {
        // processarCheck nunca deveria lançar; se lançar, o lease da linha não
        // pode ficar preso até o vencimento.
        statusRepo.release(deps.db, check, {
          situacao: 'erro',
          attempts: check.attempts + 1,
          proximaConsultaAt: new Date(nowMs + retryMs(check.attempts + 1)).toISOString(),
          lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
        })
        result.erros += 1
      }
      return true
    })
    if (!dentroDoLease) {
      // Outra lane usa o certificado agora: devolve sem consumir tentativa.
      statusRepo.release(db, check, { situacao: 'pendente', proximaConsultaAt: nowIso })
    }
  }

  logger.info('dfe.status_check.tick', {
    consultados: result.consultados,
    autorizadas: result.autorizadas,
    canceladas: result.canceladas,
    denegadas: result.denegadas,
    inexistentes: result.inexistentes,
    bloqueados: result.bloqueados,
    erros: result.erros,
    xmlsIngeridos: result.xmlsIngeridos,
    eventosAbsorvidos: result.eventosAbsorvidos,
    divergencias: result.divergencias,
    pausadas: result.pausadas,
    bloqueadasPorModo: result.bloqueadasPorModo,
  })
  return result
}

export interface StatusDoCasoResultado {
  situacao: string
  detalhe?: string
}

/**
 * Consulta o status de UMA chave específica de um caso do orquestrador.
 *
 * Não escolhe linha por `listDue` nem toma o lease de empresa: o orquestrador
 * já é dono do despacho e do lease. A agenda continua sendo a fonte da chave.
 */
export async function processarStatusDoCaso(
  deps: DfeStatusRunnerDeps,
  input: { companyId: string; chaveAcesso: string; ambiente?: string },
): Promise<StatusDoCasoResultado | null> {
  const settings = deps.getSettings()
  const ambiente = input.ambiente ?? 'producao'
  if (settings.dfeModuleEnabled === false) return { situacao: 'desativado' }
  if (!deps.isVaultUnlocked()) return { situacao: 'cofre-bloqueado' }
  const nowMs = deps.now?.() ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const check = statusRepo.getPorChave(deps.db, input.companyId, input.chaveAcesso, ambiente)
  if (!check) return null
  if (!statusRepo.claim(deps.db, check, nowIso, LEASE_MS)) return null

  const rootPath =
    deps.rootPath ?? settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const consultar = deps.consultarProtocolo ?? consultarProtocoloNfe
  const transportesDe = async (companyId: string) => {
    try {
      if (deps.resolveTransport) {
        const t = await deps.resolveTransport(companyId)
        return t ? [{ fetchImpl: t.fetchImpl, cnpj: t.cnpj }] : []
      }
      return (await resolveDfeTransportsAsync(deps.db, deps.vault, companyId)).map((t) => ({
        fetchImpl: t.fetchImpl,
        cnpj: t.cnpj,
      }))
    } catch {
      return []
    }
  }
  const result: DfeStatusRunnerResult = { ...vazio(''), ran: true, skipped: undefined }
  try {
    await processarCheck({
      deps,
      check,
      nowMs,
      rootPath,
      resolverTransportes: transportesDe,
      consultar,
      result,
      pacingMs: 0,
      sleep: async () => undefined,
    })
  } catch (err) {
    statusRepo.release(deps.db, check, {
      situacao: 'erro',
      attempts: check.attempts + 1,
      proximaConsultaAt: new Date(nowMs + retryMs(check.attempts + 1)).toISOString(),
      lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
    })
  }
  const depois = statusRepo.getPorChave(deps.db, input.companyId, input.chaveAcesso, ambiente)
  return { situacao: depois?.situacao ?? 'erro', detalhe: depois?.lastError ?? undefined }
}

async function processarCheck(input: {
  deps: DfeStatusRunnerDeps
  check: DfeStatusCheck
  nowMs: number
  rootPath: string
  resolverTransportes: (
    companyId: string,
  ) => Promise<Array<{ fetchImpl: typeof fetch; cnpj: string }>>
  consultar: NonNullable<DfeStatusRunnerDeps['consultarProtocolo']>
  result: DfeStatusRunnerResult
  pacingMs: number
  sleep: (ms: number) => Promise<void>
}): Promise<void> {
  const { deps, check, nowMs, result } = input
  const db = deps.db
  const transportes = await input.resolverTransportes(check.companyId)
  // Prefere um certificado que não seja o emitente da chave (o polo
  // destinatário/tomador é quem tem acesso à nota) e rotaciona pelo último usado.
  const emitenteDaChave = check.chaveAcesso.slice(6, 20)
  const transport = [...transportes].sort(
    (a, b) =>
      Number(a.cnpj === emitenteDaChave) - Number(b.cnpj === emitenteDaChave) ||
      Number(a.cnpj === check.cnpjConsulta) - Number(b.cnpj === check.cnpjConsulta),
  )[0]
  if (!transport) {
    statusRepo.release(db, check, {
      situacao: 'erro',
      attempts: check.attempts + 1,
      proximaConsultaAt: new Date(nowMs + 24 * HORA_MS).toISOString(),
      lastError: 'Nenhum certificado e-CNPJ com PFX disponível para esta empresa.',
    })
    result.erros += 1
    return
  }
  const cnpjConsulta = transport.cnpj

  const bloqueio = nsuRepo.emBackoff(db, check.companyId, cnpjConsulta, 'producao', nowMs)
  if (bloqueio) {
    statusRepo.release(db, check, {
      situacao: 'bloqueada',
      cnpjConsulta,
      proximaConsultaAt: bloqueio,
      lastError: `Consumo indevido: aguardando janela da SEFAZ até ${bloqueio}.`,
    })
    result.bloqueados += 1
    return
  }
  const quota = nsuRepo.consumirConsulta(db, check.companyId, cnpjConsulta, 'producao', nowMs)
  if (!quota.permitido) {
    const fim = new Date(Date.parse(quota.janelaInicio) + HORA_MS).toISOString()
    statusRepo.release(db, check, {
      situacao: 'bloqueada',
      cnpjConsulta,
      proximaConsultaAt: fim,
      lastError: 'Orçamento horário de consultas à SEFAZ esgotado para este CNPJ.',
    })
    result.bloqueados += 1
    return
  }

  if (input.pacingMs > 0) await input.sleep(input.pacingMs)

  let protocolo: ConsultaProtocoloResultado
  try {
    protocolo = await input.consultar({
      chave: check.chaveAcesso,
      fetchImpl: transport.fetchImpl,
      tpAmb: '1',
    })
  } catch (err) {
    const attempts = check.attempts + 1
    statusRepo.release(db, check, {
      situacao: 'erro',
      cnpjConsulta,
      attempts,
      proximaConsultaAt: new Date(nowMs + retryMs(attempts)).toISOString(),
      lastError: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 500),
    })
    result.erros += 1
    return
  }

  result.consultados += 1
  if (protocolo.cStat === '656') {
    const until = nsuRepo.registrarBackoff(
      db,
      check.companyId,
      cnpjConsulta,
      'producao',
      nowMs,
      HORA_MS,
      `656 consumo indevido (status): ${protocolo.xMotivo ?? ''}`,
    )
    statusRepo.release(db, check, {
      situacao: 'bloqueada',
      cnpjConsulta,
      cstat: protocolo.cStat,
      xmotivo: protocolo.xMotivo,
      proximaConsultaAt: until,
      lastError: 'Consumo indevido (656) na consulta de status.',
    })
    result.bloqueados += 1
    return
  }

  const doc = docRepo.getByChave(db, check.companyId, check.chaveAcesso)
  let proxima: string | null = null
  let situacao: statusRepo.DfeStatusCheckSituacao = 'autorizada'

  if (protocolo.situacao === 'cancelada') {
    situacao = 'cancelada'
    result.canceladas += 1
    if (doc) {
      const status = resolverStatusPersistido(doc.status, 'CANCELADO')
      if (status !== doc.status) docRepo.updateStatus(db, doc.id, status)
    }
  } else if (protocolo.situacao === 'denegada') {
    situacao = 'denegada'
    result.denegadas += 1
    if (doc) {
      const status = resolverStatusPersistido(doc.status, 'DENEGADO')
      if (status !== doc.status) docRepo.updateStatus(db, doc.id, status)
    }
  } else if (protocolo.situacao === 'inexistente') {
    situacao = 'inexistente'
    result.inexistentes += 1
    // Divergência: temos XML local de uma chave que o autorizador não conhece.
    if (doc?.xmlPath) result.divergencias += 1
    // Rechecagem longa: a autorização pode ainda estar propagando.
    proxima = new Date(nowMs + 7 * 24 * HORA_MS).toISOString()
  } else if (protocolo.situacao === 'autorizada') {
    situacao = 'autorizada'
    result.autorizadas += 1
    proxima = new Date(nowMs + RECHECK_AUTORIZADA_MS + jitterMs(check.chaveAcesso)).toISOString()
    // Terminal local (CANCELADO/DENEGADO) × SEFAZ autorizada: não regride;
    // registra divergência para o operador (nunca correção silenciosa).
    if (doc && (doc.status === 'CANCELADO' || doc.status === 'DENEGADO')) {
      result.divergencias += 1
      logger.warn('dfe.status.divergencia', {
        documentId: doc.id,
        local: doc.status,
        sefaz: protocolo.cStat,
      })
    }
  } else {
    // 217/999/108/109 etc.: não altera status local; retry conforme a classe.
    situacao = 'erro'
    result.erros += 1
    const attempts = check.attempts + 1
    const cls = classificarCStat(protocolo.cStat, protocolo.xMotivo)
    proxima = new Date(nowMs + (cls.retryMs ?? 24 * HORA_MS)).toISOString()
    statusRepo.release(db, check, {
      situacao,
      cnpjConsulta,
      cstat: protocolo.cStat,
      xmotivo: protocolo.xMotivo,
      attempts,
      proximaConsultaAt: proxima,
      lastError: `Consulta de status sem veredito (${protocolo.cStat || 'sem cStat'}): ${cls.acao}`,
    })
    return
  }

  // Eventos devolvidos (cancelamento/CC-e): trilha + efeito na política.
  if (doc) {
    for (const evento of protocolo.eventos ?? []) {
      if (evento.chaveAcesso && evento.chaveAcesso !== check.chaveAcesso) continue
      try {
        const nome = `${check.chaveAcesso}-ev-${evento.tpEvento}`
        // Ponto único: XMLDSig do evento antes de absorver. Evento sem
        // assinatura válida não muda status nem entra na trilha.
        const ingestao = await ingerirEventoDfe({
          db,
          companyId: doc.companyId,
          xml: evento.xml,
          posse: 'evento',
          chaveEsperada: check.chaveAcesso,
          rootPath: input.rootPath,
          subDir: resolveDfeEventoSubDir(db, check.companyId, check.chaveAcesso, doc, 'ENTRADA'),
          fileName: `${nome}.xml`,
          dfeDocumentId: doc.id,
        })
        if (!ingestao.ok) {
          logger.warn('dfe.status.evento_quarentena', {
            documentId: doc.id,
            motivo: ingestao.motivo,
            detalhe: ingestao.detalhe,
          })
          await registrarQuarentenaDfe({
            db,
            rootPath: input.rootPath,
            companyId: doc.companyId,
            service: 'nfe',
            ambiente: 'producao',
            cnpjConsulta,
            xml: evento.xml,
            falha: ingestao,
          })
        } else if (ingestao.absorvido.novo) {
          result.eventosAbsorvidos += 1
        }
      } catch (err) {
        // E2: falha de quarentena/gravação do evento não pode sumir em silêncio;
        // o status da nota segue pela consulta (a trilha é acessória).
        logger.warn('dfe.status.evento_falhou', {
          documentId: doc.id,
          erro: sanitizeDfePortalError(err instanceof Error ? err.message : String(err), 240),
        })
      }
    }
  }

  // Se o protocolo devolveu a nota completa, arquiva (idempotente) pelo ponto
  // único: DV, limites, XMLDSig e posse antes de qualquer gravação.
  if (protocolo.xml && doc) {
    const texto = protocolo.xml.toString('utf8')
    const validado = validarXmlDfe({
      db,
      companyId: check.companyId,
      xml: texto,
      posse: 'polos',
      chaveEsperada: check.chaveAcesso,
    })
    if (validado.ok && validado.tipo === 'documento') {
      try {
        const stored = await saveRawXml(input.rootPath, check.companyId, check.chaveAcesso, texto, {
          overwriteIfComplete: true,
        })
        // updateStatus aplica a política (terminal nunca regride).
        docRepo.updateStatus(
          db,
          doc.id,
          statusDeXmlCompleto(validado.resumo.status),
          stored.relativePath,
          stored.hash,
        )
        result.xmlsIngeridos += 1
      } catch {
        /* XML do protocolo é bônus */
      }
    } else {
      const falha = validado.ok
        ? {
            ok: false as const,
            motivo: 'nao_classificavel' as const,
            detalhe: 'documento completo esperado',
            chaveAcesso: check.chaveAcesso,
            quarentena: true,
          }
        : validado
      logger.warn('dfe.status.xml_quarentena', {
        documentId: doc.id,
        motivo: falha.motivo,
        detalhe: falha.detalhe,
      })
      await registrarQuarentenaDfe({
        db,
        rootPath: input.rootPath,
        companyId: check.companyId,
        service: 'nfe',
        ambiente: 'producao',
        cnpjConsulta,
        xml: texto,
        falha,
      })
    }
  }

  // Status confirmou que a nota existe (autorizada ou cancelada) mas o XML
  // ainda não está no acervo: garante a tentativa por chave (idempotente).
  if (
    doc &&
    !doc.xmlPath &&
    (protocolo.situacao === 'autorizada' || protocolo.situacao === 'cancelada')
  ) {
    try {
      chaveJobsRepo.enqueue(db, {
        companyId: check.companyId,
        cnpj: cnpjConsulta,
        chaves: [check.chaveAcesso],
        origem: 'status',
      })
    } catch {
      /* a fila de chaves não bloqueia o status */
    }
  }

  statusRepo.release(db, check, {
    situacao,
    cnpjConsulta,
    cstat: protocolo.cStat,
    xmotivo: protocolo.xMotivo,
    nprot: protocolo.nProt,
    dhRecbto: protocolo.dhRecbto,
    proximaConsultaAt: proxima,
  })
}
