import { readFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { AppDatabase } from '../db/database'
import type { AppSettings } from '../../../shared/types'
import {
  companySaidaCnpjSet,
  emitentePertenceAEmpresa,
  ingestEmittedBatch,
  type DfeSaidaIngestResult,
} from './dfe-saida-ingest'
import { dfeDocuments } from '../db/schema'
import { eq } from 'drizzle-orm'
import * as coverageRepo from './repositories/dfe-saida-coverage'
import * as saidaRunsRepo from './repositories/dfe-saida-runs'
import type { SessionOpenRequest, SessionOpenResult } from '../../../shared/types'

/**
 * Coleta de NF-e EMITIDAS (SAIDA) pelo portal SEFAZ-CE (DT-e/SIGET).
 *
 * A distribuicao nacional nunca entrega a NF-e ao emitente (NT 2014.002).
 * No Ceara, o caminho oficial e o Portal SIGET dentro do DT-e:
 * Documentos Fiscais -> Solicitar XML (por competencia, tipo "emitidas pela
 * sua empresa"), processamento assincrono na SEFAZ e download posterior.
 *
 * Este modulo cuida do robo assistido: a sessao autenticada com certificado
 * e a existente de portais (uiltin-dte-sefaz-ce, SessionManager) e os
 * passos sao scripts defensivos por texto visivel. O download concluido na
 * sessao e capturado pelo registro pendente e ingerido como SAIDA.
 *
 * Modo autonomo: sem revelacao de janela e sem intervencao humana; falhas
 * viram erro classificado para retry/backoff.
 */

export const DTE_SEFAZ_CE_SERVICE_ID = 'builtin-dte-sefaz-ce'

export type DfeSaidaPortalStage = 'solicitar' | 'baixar'
export type DfeSaidaPortalStepOutcome = 'ok' | 'manual' | 'erro'

export interface DfeSaidaPortalPending {
  companyId: string
  cnpj: string
  competencia: string
  sessionId: string
  etapa: DfeSaidaPortalStage
  requestedAt: string
  expiresAt: number
}

export const SAIDA_PORTAL_PENDING_TTL_MS = 30 * 60_000
export const SAIDA_PORTAL_CLAIM_TTL_MS = 5 * 60_000

let pendingCollection: DfeSaidaPortalPending | null = null
let collectionClaim: { expiresAt: number } | null = null

function activePending(nowMs: number = Date.now()): DfeSaidaPortalPending | null {
  if (pendingCollection && pendingCollection.expiresAt <= nowMs) pendingCollection = null
  return pendingCollection
}

export function getPendingSaidaCollection(): DfeSaidaPortalPending | null {
  return activePending()
}

export function isSaidaCollectionBusy(nowMs: number = Date.now()): boolean {
  return (
    Boolean(activePending(nowMs)) || Boolean(collectionClaim && collectionClaim.expiresAt > nowMs)
  )
}

export function acquireSaidaCollectionSlot(nowMs: number = Date.now()): boolean {
  if (activePending(nowMs)) return false
  if (collectionClaim && collectionClaim.expiresAt > nowMs) return false
  collectionClaim = { expiresAt: nowMs + SAIDA_PORTAL_CLAIM_TTL_MS }
  return true
}

export function releaseSaidaCollectionSlot(): void {
  collectionClaim = null
}

export function beginSaidaPortalCollection(
  input: Omit<DfeSaidaPortalPending, 'requestedAt' | 'expiresAt'> & { expiresAt?: number },
): DfeSaidaPortalPending {
  const requestedAt = new Date().toISOString()
  pendingCollection = {
    ...input,
    requestedAt,
    expiresAt: input.expiresAt ?? Date.now() + SAIDA_PORTAL_PENDING_TTL_MS,
  }
  return pendingCollection
}

export function clearSaidaPortalCollection(): void {
  pendingCollection = null
}

export function clearSaidaPortalCollectionFor(sessionId: string): void {
  if (pendingCollection?.sessionId === sessionId) pendingCollection = null
}

export const SAIDA_PORTAL_CAPTURE_GRACE_MS = 60_000

export function extendSaidaPortalCollectionFor(
  sessionId: string,
  ttlMs: number = SAIDA_PORTAL_CAPTURE_GRACE_MS,
): void {
  if (pendingCollection?.sessionId === sessionId) {
    pendingCollection.expiresAt = Date.now() + ttlMs
  }
}

export interface SaidaDownloadProgress {
  filename: string
  state: string
  savePath: string | null
  sessionId?: string
}

export function matchSaidaDownload(progress: SaidaDownloadProgress): DfeSaidaPortalPending | null {
  const pending = activePending()
  if (!pending) return null
  if (progress.state !== 'completed' || !progress.savePath) return null
  if (pending.sessionId && progress.sessionId !== pending.sessionId) return null
  if (!/\.(zip|xml)$/i.test(progress.filename || progress.savePath)) return null
  return pending
}

export function parsePortalStepResult(raw: unknown): {
  outcome: DfeSaidaPortalStepOutcome
  detail: string
} {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (text.startsWith('ok:')) return { outcome: 'ok', detail: text.slice(3) }
  if (text.startsWith('manual:')) return { outcome: 'manual', detail: text.slice(7) }
  if (text.startsWith('erro:')) return { outcome: 'erro', detail: text.slice(5) }
  return { outcome: 'erro', detail: text ? text.slice(0, 160) : 'sem-resposta-do-portal' }
}

export interface SaidaPortalSessionsDep {
  open(input: SessionOpenRequest): Promise<SessionOpenResult>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  list(): Array<{ id: string; status: string; background?: boolean }>
  reveal?(id: string): void
  focus?(id: string): void
  close?(id: string): void
  navigate?(id: string, url: string): void
}

export interface ExecuteSaidaPortalStepInput {
  sessions: SaidaPortalSessionsDep
  companyId: string
  certificateId: string
  competencia: string
  etapa: DfeSaidaPortalStage
  onOpened?: (sessionId: string) => void
  pollTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
  background?: boolean
  reveal?: boolean
  forceNew?: boolean
  /** Modo autonomo: nunca revela janela, nunca pede intervencao humana. */
  autonomous?: boolean
}

export interface ExecuteSaidaPortalStepResult {
  ok: boolean
  stage: 'solicitado' | 'baixando' | 'manual' | 'erro' | 'ocupado'
  detail: string
  sessionId: string
  message: string
}

async function pollSessionAuthenticated(
  sessions: SaidaPortalSessionsDep,
  sessionId: string,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  let lastStatus = 'desconhecido'
  while (Date.now() < deadline) {
    const found = sessions.list().find((s) => s.id === sessionId)
    if (!found) return 'sessao-encerrada'
    lastStatus = found.status
    if (found.status === 'authenticated') return 'authenticated'
    if (found.status === 'manual' || found.status === 'error') return found.status
    await sleep(1000)
  }
  return lastStatus === 'authenticated' ? 'authenticated' : 'timeout'
}
const PORTAL_HELPERS = String.raw`
const __norm = (v) => (v || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();
const __visible = (el) => {
  try {
    const s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  } catch { return false; }
};
const __text = (el) => __norm((el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '') || '');
const __clickByText = (fragments) => {
  const els = Array.from(document.querySelectorAll('a,button,[role=button],[role=menuitem],li,label,input[type=submit],span,div[tabindex]'));
  const el = els.filter(__visible).find((node) => {
    const t = __text(node);
    return fragments.some((f) => t.includes(f));
  });
  if (!el) return false;
  try { el.click(); return true; } catch { return false; }
};
const __setValue = (el, value) => {
  try {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  } catch { return false; }
};
const __clickControl = (fragments) => {
  const matches = (node) => {
    const t = __text(node);
    return fragments.some((f) => t.includes(f));
  };
  const inMenu = (node) => Boolean(node.closest('nav,aside,header,[role=menu],[role=menubar],[role=menuitem]'));
  const submit = Array.from(document.querySelectorAll('button[type=submit], input[type=submit]'))
    .filter(__visible).find((node) => !inMenu(node) && matches(node));
  if (submit) { try { submit.click(); return true; } catch { return false; } }
  const els = Array.from(document.querySelectorAll('button, input[type=submit], [role=button], a.btn, a[class*="btn"]'));
  const el = els.filter(__visible).find((node) => !inMenu(node) && matches(node));
  if (!el) return false;
  try { el.click(); return true; } catch { return false; }
};
const __hasPeriodoField = () => {
  const month = document.querySelector('input[type="month"]');
  if (month && __visible(month)) return true;
  const inputs = Array.from(document.querySelectorAll('input')).filter(__visible);
  return inputs.some((el) => {
    const hint = __norm((el.getAttribute('name') || '') + ' ' + (el.getAttribute('id') || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || ''));
    return /compet|periodo|mes|data|inicio|final/.test(hint);
  });
};
`

export function buildSolicitarXmlScript(competencia: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competencia)) {
    throw new Error('competencia invalida (use AAAA-MM)')
  }
  const [ano, mes] = competencia.split('-')
  return `
(() => {
${PORTAL_HELPERS}
  const anoMes = ${JSON.stringify(competencia)};
  const mesAno = ${JSON.stringify(`${mes}/${ano}`)};
  const ultimoDia = new Date(Number(${JSON.stringify(ano)}), Number(${JSON.stringify(mes)}), 0).getDate();
  const dia = (d) => String(d).padStart(2, '0') + '/' + ${JSON.stringify(mes)} + '/' + ${JSON.stringify(ano)};

  const formJaVisivel = __hasPeriodoField();
  if (!formJaVisivel) {
    const menuOk = __clickByText(['documentos fiscais', 'documento fiscal', 'nfe emitidas', 'xml de documentos']);
    if (!menuOk && !__hasPeriodoField()) return 'manual:menu-documentos-fiscais-nao-encontrado';
    const itemOk = __clickByText(['solicitar xml', 'solicitacao de xml', 'solicitar download', 'solicitar']);
    if (!itemOk && !__hasPeriodoField()) return 'manual:item-solicitar-xml-nao-encontrado';
  }

  let periodoOk = false;
  const monthInput = document.querySelector('input[type="month"]');
  if (monthInput && __visible(monthInput)) periodoOk = __setValue(monthInput, anoMes);
  if (!periodoOk) {
    const inputs = Array.from(document.querySelectorAll('input')).filter(__visible);
    const textoAlvo = inputs.filter((el) => {
      const hint = __norm((el.getAttribute('name') || '') + ' ' + (el.getAttribute('id') || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || ''));
      return /compet|periodo|mes|data|inicio|inicial|final/.test(hint);
    });
    if (textoAlvo.length >= 2) {
      periodoOk = __setValue(textoAlvo[0], dia(1)) && __setValue(textoAlvo[1], dia(ultimoDia));
    } else if (textoAlvo.length === 1) {
      periodoOk = __setValue(textoAlvo[0], mesAno) || __setValue(textoAlvo[0], anoMes);
    }
  }
  if (!periodoOk) return 'manual:campo-de-periodo-nao-encontrado';

  const tipoOk = __clickByText(['emitidas pela sua empresa', 'notas emitidas', 'emitidas por sua empresa', 'nfe emitidas', 'emitida pela empresa']);
  if (!tipoOk) {
    const selects = Array.from(document.querySelectorAll('select')).filter(__visible);
    let selected = false;
    for (const select of selects) {
      const opt = Array.from(select.options || []).find((o) => /emitid/i.test((o.textContent || '') + ' ' + (o.value || '')));
      if (opt) {
        try { select.value = opt.value; select.dispatchEvent(new Event('change', { bubbles: true })); selected = true; break; } catch { /* tenta proximo */ }
      }
    }
    if (!selected) {
      const radioLike = Array.from(document.querySelectorAll('input[type=radio], input[type=checkbox], [role=radio], [role=option]'))
        .find((el) => {
          const label = el.closest('label') || (el.id ? document.querySelector('label[for="' + el.id + '"]') : null);
          const t = __norm((label?.textContent || '') + ' ' + (el.getAttribute('aria-label') || ''));
          return /emitid/.test(t);
        });
      if (radioLike) {
        try { radioLike.click(); } catch { return 'manual:tipo-notas-emitidas-nao-selecionavel'; }
      } else {
        return 'manual:tipo-notas-emitidas-nao-encontrado';
      }
    }
  }

  if (!__clickControl(['solicitar xml', 'solicitar', 'enviar', 'pesquisar', 'consultar'])) return 'manual:botao-solicitar-nao-encontrado';
  return 'ok:solicitacao-enviada';
})()
`
}

export function buildBaixarXmlSolicitadoScript(): string {
  return `
(() => {
${PORTAL_HELPERS}
  const hasDownloadHint = Array.from(document.querySelectorAll('a,button,[role=button],input[type=submit]'))
    .some((el) => __visible(el) && /download|baixar/.test(__text(el)));
  if (!hasDownloadHint) {
    __clickByText(['documentos fiscais', 'documento fiscal', 'xml de documentos']);
    __clickByText(['xml solicitados', 'baixar xml', 'download xml', 'consultar solicitacoes', 'solicitacoes']);
  }
  const baixar =
    __clickControl(['baixar xml', 'download xml', 'baixar documento', 'download do documento', 'baixar arquivo']) ||
    __clickControl(['baixar', 'download']);
  if (!baixar) return 'manual:nenhum-download-disponivel-na-lista';
  return 'ok:download-iniciado';
})()
`
}
function safeReveal(sessions: SaidaPortalSessionsDep, sessionId: string): void {
  try {
    sessions.reveal?.(sessionId)
  } catch {
    /* operador pode revelar pela lista de sessoes */
  }
}
function safeFocus(sessions: SaidaPortalSessionsDep, sessionId: string): void {
  try {
    sessions.focus?.(sessionId)
  } catch {
    /* noop */
  }
}

export async function executeSaidaPortalStep(
  input: ExecuteSaidaPortalStepInput,
): Promise<ExecuteSaidaPortalStepResult> {
  if (!acquireSaidaCollectionSlot()) {
    return {
      ok: false,
      stage: 'ocupado',
      detail: 'coleta-ja-em-andamento',
      sessionId: '',
      message:
        'Ja existe uma coleta de notas emitidas em andamento. Conclua o download, feche a pendencia ou aguarde a expiracao (30 min).',
    }
  }
  try {
    const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const opened = await input.sessions.open({
      serviceId: DTE_SEFAZ_CE_SERVICE_ID,
      clientId: input.companyId,
      certificateId: input.certificateId,
      authMethod: 'certificate',
      background: input.background === true,
      forceNew: input.forceNew === true,
    })
    input.onOpened?.(opened.sessionId)
    const auth = await pollSessionAuthenticated(
      input.sessions,
      opened.sessionId,
      input.pollTimeoutMs ?? 150_000,
      sleep,
    )
    if (auth !== 'authenticated') {
      if (input.reveal !== false && !input.autonomous) {
        safeReveal(input.sessions, opened.sessionId)
        safeFocus(input.sessions, opened.sessionId)
      }
      return {
        ok: false,
        stage: input.autonomous ? 'erro' : 'manual',
        detail: 'auth:' + auth,
        sessionId: opened.sessionId,
        message: input.autonomous
          ? 'Autenticacao do portal nao concluida (' +
            auth +
            '). Sera tentado novamente com backoff.'
          : 'Sessao do portal aberta: conclua o login/certificado na janela e termine a solicitacao manualmente - o download sera capturado automaticamente ao concluir.',
      }
    }

    await waitPortalReady(input.sessions, opened.sessionId, sleep)

    const script =
      input.etapa === 'solicitar'
        ? buildSolicitarXmlScript(input.competencia)
        : buildBaixarXmlSolicitadoScript()

    let parsed
    try {
      parsed = parsePortalStepResult(
        await input.sessions.executeInSession(opened.sessionId, script, 30_000),
      )
    } catch (err) {
      parsed = {
        outcome: 'erro',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 160),
      }
    }

    if (parsed.outcome === 'manual') {
      await sleep(2000)
      try {
        parsed = parsePortalStepResult(
          await input.sessions.executeInSession(opened.sessionId, script, 30_000),
        )
      } catch {
        /* mantem */
      }
    }
    if (parsed.outcome === 'manual') {
      try {
        await input.sessions.executeInSession(
          opened.sessionId,
          "(() => { try { location.hash = location.hash || '#/'; return 'ok'; } catch { return 'noop'; } })()",
          5_000,
        )
      } catch {
        /* ignore */
      }
      await sleep(2500)
      try {
        parsed = parsePortalStepResult(
          await input.sessions.executeInSession(opened.sessionId, script, 30_000),
        )
      } catch {
        /* mantem */
      }
    }

    if (parsed.outcome === 'ok') {
      return {
        ok: true,
        stage: input.etapa === 'solicitar' ? 'solicitado' : 'baixando',
        detail: parsed.detail,
        sessionId: opened.sessionId,
        message:
          input.etapa === 'solicitar'
            ? 'Solicitacao enviada a SEFAZ. Os XMLs ficam disponiveis apos o processamento - use "Baixar emitidas solicitadas" para concluir.'
            : 'Download iniciado no portal. Os XMLs serao incorporados a Central assim que concluirem.',
      }
    }

    if (input.autonomous) {
      return {
        ok: false,
        stage: 'erro',
        detail: parsed.detail || parsed.outcome,
        sessionId: opened.sessionId,
        message:
          'Portal nao concluiu o passo automaticamente (' +
          (parsed.detail || parsed.outcome) +
          '). Sera retentado com backoff.',
      }
    }

    if (input.reveal !== false) {
      safeReveal(input.sessions, opened.sessionId)
      safeFocus(input.sessions, opened.sessionId)
    }
    return {
      ok: false,
      stage: parsed.outcome === 'manual' ? 'manual' : 'erro',
      detail: parsed.detail,
      sessionId: opened.sessionId,
      message:
        'O robo nao encontrou um alvo no portal (ele pode ter mudado). A sessao ficou aberta: termine manualmente - o download continua sendo capturado automaticamente.',
    }
  } finally {
    releaseSaidaCollectionSlot()
  }
}

async function waitPortalReady(
  sessions: SaidaPortalSessionsDep,
  sessionId: string,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  for (let i = 0; i < 8; i++) {
    try {
      const ready = await sessions.executeInSession(
        sessionId,
        "(() => { const href = (location.href||'').toLowerCase(); const hasShell = !!(document.querySelector('app-sidebar') || document.querySelector('app-breadcrumb') || document.querySelector('nav') || document.querySelector('main')); const loaded = document.readyState === 'complete' || document.readyState === 'interactive'; return (href.includes('portal-dte.sefaz.ce.gov.br') && (hasShell || loaded)) ? 'ok' : 'wait'; })()",
        5_000,
      )
      if (ready === 'ok' || (typeof ready === 'string' && /^(ok:|manual:|erro:)/.test(ready)))
        return
    } catch {
      /* tenta novamente */
    }
    await sleep(1000)
  }
}

export interface SaidaPortalDownloadDeps {
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  broadcast?: (channel: string, payload: unknown) => void
  dfeChangedChannel?: string
}

let downloadInFlight = false

export async function handleSaidaPortalDownload(
  db: AppDatabase,
  settings: AppSettings,
  progress: SaidaDownloadProgress,
  deps: SaidaPortalDownloadDeps = {},
): Promise<DfeSaidaIngestResult | null> {
  const pending = matchSaidaDownload(progress)
  if (!pending || !progress.savePath) return null
  if (downloadInFlight) return null
  downloadInFlight = true
  let importou = false
  try {
    const rootPath = settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
    let data: Buffer
    try {
      data = await readFile(progress.savePath)
    } catch (err) {
      try {
        saidaRunsRepo.recordDfeSaidaRun(db, {
          companyId: pending.companyId,
          cnpj: pending.cnpj,
          competencia: pending.competencia,
          action: 'download_capture',
          origin: 'download',
          status: 'erro',
          reasonCode: 'arquivo_download_inacessivel',
          detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
          sessionId: pending.sessionId,
        })
      } catch {
        /* ignore */
      }
      return null
    }
    if (!data || data.length === 0) {
      try {
        saidaRunsRepo.recordDfeSaidaRun(db, {
          companyId: pending.companyId,
          cnpj: pending.cnpj,
          competencia: pending.competencia,
          action: 'download_capture',
          origin: 'download',
          status: 'erro',
          reasonCode: 'arquivo_download_vazio',
          detail: path.basename(progress.savePath),
          sessionId: pending.sessionId,
        })
      } catch {
        /* ignore */
      }
      return null
    }
    const result = await ingestEmittedBatch(
      db,
      rootPath,
      pending.companyId,
      [{ name: path.basename(progress.savePath), data }],
      { consultaCnpj: pending.cnpj },
    )
    try {
      deps.audit?.('dfe.saidas_portal_baixadas', 'dfe_document', pending.companyId, {
        competencia: pending.competencia,
        etapa: pending.etapa,
        importados: result.importados,
        atualizados: result.atualizados,
        rejeitados: result.rejeitados.length,
      })
    } catch {
      /* auditoria nunca bloqueia a coleta */
    }
    try {
      saidaRunsRepo.recordDfeSaidaRun(db, {
        companyId: pending.companyId,
        cnpj: pending.cnpj,
        competencia: pending.competencia,
        action: 'download_capture',
        origin: 'download',
        status:
          result.importados > 0 || result.atualizados > 0
            ? 'ok'
            : result.rejeitados.length > 0
              ? 'erro'
              : 'skipped',
        reasonCode:
          result.importados > 0 || result.atualizados > 0
            ? 'capturado_importado'
            : result.rejeitados.length > 0
              ? 'capturado_rejeitado'
              : 'capturado_sem_novidade',
        detail:
          'arquivo=' +
          path.basename(progress.savePath) +
          ' importados=' +
          result.importados +
          ' atualizados=' +
          result.atualizados +
          ' rejeitados=' +
          result.rejeitados.length,
        sessionId: pending.sessionId,
        docsImported: result.importados,
        docsUpdated: result.atualizados,
        docsRejected: result.rejeitados.length,
      })
    } catch {
      /* rastreabilidade nunca bloqueia a coleta */
    }
    try {
      const companySet = companySaidaCnpjSet(db, pending.companyId, pending.cnpj)
      const docsByMonth = new Map()
      const rows = db
        .select({ emitenteCnpj: dfeDocuments.emitenteCnpj, emissionYmd: dfeDocuments.emissionYmd })
        .from(dfeDocuments)
        .where(eq(dfeDocuments.companyId, pending.companyId))
        .all()
      for (const row of rows) {
        const mes = (row.emissionYmd ?? '').slice(0, 7)
        if (!mes) continue
        if (emitentePertenceAEmpresa((row.emitenteCnpj ?? '').replace(/\D/g, ''), companySet)) {
          docsByMonth.set(mes, (docsByMonth.get(mes) ?? 0) + 1)
        }
      }
      coverageRepo.reconcileWithDocs(db, pending.companyId, pending.cnpj, docsByMonth)
    } catch {
      /* reconciliacao roda de novo no tick do worker */
    }
    if (deps.broadcast && deps.dfeChangedChannel) {
      deps.broadcast(deps.dfeChangedChannel, {
        importedSaidas: result.importados + result.atualizados,
        companyId: pending.companyId,
        competencia: pending.competencia,
      })
    }
    importou = result.importados > 0 || result.atualizados > 0
    return result
  } catch (err) {
    try {
      saidaRunsRepo.recordDfeSaidaRun(db, {
        companyId: pending.companyId,
        cnpj: pending.cnpj,
        competencia: pending.competencia,
        action: 'download_capture',
        origin: 'download',
        status: 'erro',
        reasonCode: 'falha_processar_download',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
        sessionId: pending.sessionId,
      })
    } catch {
      /* ignore */
    }
    return null
  } finally {
    if (importou) extendSaidaPortalCollectionFor(pending.sessionId)
    else clearSaidaPortalCollectionFor(pending.sessionId)
    downloadInFlight = false
  }
}
