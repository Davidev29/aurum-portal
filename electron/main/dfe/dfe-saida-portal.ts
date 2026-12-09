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
import type { SessionOpenRequest, SessionOpenResult } from '../../../shared/types'

/**
 * Coleta de NF-e EMITIDAS (SAÍDA) pelo portal SEFAZ-CE (DT-e/SIGET).
 *
 * A distribuição nacional nunca entrega a NF-e ao emitente (NT 2014.002).
 * No Ceará, o caminho oficial é o Portal SIGET dentro do DT-e:
 * Documentos Fiscais → Solicitar XML (por competência, tipo "emitidas pela
 * sua empresa"), processamento assíncrono na SEFAZ e download posterior.
 *
 * Este módulo cuida do robô assistido: a sessão autenticada com certificado
 * é a existente de portais (`builtin-dte-sefaz-ce`, SessionManager) e os
 * passos são scripts defensivos por texto visível — se qualquer alvo não for
 * encontrado, o fluxo devolve `manual` para o operador terminar na tela,
 * nunca clica às cegas. O download concluído na sessão é capturado pelo
 * registro pendente abaixo e ingerido como SAÍDA (ver dfe-saida-ingest.ts).
 */

export const DTE_SEFAZ_CE_SERVICE_ID = 'builtin-dte-sefaz-ce'

export type DfeSaidaPortalStage = 'solicitar' | 'baixar'
export type DfeSaidaPortalStepOutcome = 'ok' | 'manual' | 'erro'

export interface DfeSaidaPortalPending {
  companyId: string
  /** CNPJ-âncora (emitente esperado) — usado para reconciliar a cobertura. */
  cnpj: string
  competencia: string
  sessionId: string
  etapa: DfeSaidaPortalStage
  requestedAt: string
}

let pendingCollection: DfeSaidaPortalPending | null = null

export function getPendingSaidaCollection(): DfeSaidaPortalPending | null {
  return pendingCollection
}

/** Arma a captura do próximo download XML/ZIP. Uma coleta por vez (single-flight). */
export function beginSaidaPortalCollection(
  input: Omit<DfeSaidaPortalPending, 'requestedAt'>,
): DfeSaidaPortalPending {
  pendingCollection = { ...input, requestedAt: new Date().toISOString() }
  return pendingCollection
}

export function clearSaidaPortalCollection(): void {
  pendingCollection = null
}

export interface SaidaDownloadProgress {
  filename: string
  state: string
  savePath: string | null
}

/** O download é da coleta de emitidas? Somente com coleta pendente e arquivo XML/ZIP concluído. */
export function matchSaidaDownload(progress: SaidaDownloadProgress): DfeSaidaPortalPending | null {
  if (!pendingCollection) return null
  if (progress.state !== 'completed' || !progress.savePath) return null
  if (!/\.(zip|xml)$/i.test(progress.filename || progress.savePath)) return null
  return pendingCollection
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

/** Superfície estrutural mínima do SessionManager usada pelo robô de emitidas. */
export interface SaidaPortalSessionsDep {
  open(input: SessionOpenRequest): Promise<SessionOpenResult>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  list(): Array<{ id: string; status: string }>
  reveal?(id: string): void
  focus?(id: string): void
}

export interface ExecuteSaidaPortalStepInput {
  sessions: SaidaPortalSessionsDep
  companyId: string
  certificateId: string
  competencia: string
  etapa: DfeSaidaPortalStage
  /** Chamado logo após abrir a sessão (armar captura de download). */
  onOpened?: (sessionId: string) => void
  pollTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export interface ExecuteSaidaPortalStepResult {
  ok: boolean
  stage: 'solicitado' | 'baixando' | 'manual' | 'erro'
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

/**
 * Núcleo compartilhado do robô de emitidas (usado pelo handler manual e pelo
 * worker autônomo): abre a sessão DT-e com o certificado, aguarda o login,
 * revela a janela e executa o passo (solicitar/baixar). Qualquer etapa não
 * localizada vira `manual` — o operador termina na tela e o download
 * continua sendo capturado pelo registro pendente.
 */
export async function executeSaidaPortalStep(
  input: ExecuteSaidaPortalStepInput,
): Promise<ExecuteSaidaPortalStepResult> {
  const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const opened = await input.sessions.open({
    serviceId: DTE_SEFAZ_CE_SERVICE_ID,
    clientId: input.companyId,
    certificateId: input.certificateId,
    authMethod: 'certificate',
  })
  input.onOpened?.(opened.sessionId)
  const auth = await pollSessionAuthenticated(
    input.sessions,
    opened.sessionId,
    input.pollTimeoutMs ?? 90_000,
    sleep,
  )
  try {
    input.sessions.reveal?.(opened.sessionId)
  } catch {
    /* operador pode revelar pela lista de sessões */
  }
  if (auth !== 'authenticated') {
    return {
      ok: false,
      stage: 'manual',
      detail: auth,
      sessionId: opened.sessionId,
      message:
        'Sessão do portal aberta: conclua o login/certificado na janela e termine a solicitação manualmente — o download será capturado automaticamente ao concluir.',
    }
  }
  const script =
    input.etapa === 'solicitar'
      ? buildSolicitarXmlScript(input.competencia)
      : buildBaixarXmlSolicitadoScript()
  let parsed: ReturnType<typeof parsePortalStepResult>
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
  if (parsed.outcome === 'ok') {
    return {
      ok: true,
      stage: input.etapa === 'solicitar' ? 'solicitado' : 'baixando',
      detail: parsed.detail,
      sessionId: opened.sessionId,
      message:
        input.etapa === 'solicitar'
          ? 'Solicitação enviada à SEFAZ. Os XMLs ficam disponíveis após o processamento — use "Baixar emitidas solicitadas" para concluir.'
          : 'Download iniciado no portal. Os XMLs serão incorporados à Central assim que concluírem.',
    }
  }
  return {
    ok: false,
    stage: parsed.outcome === 'manual' ? 'manual' : 'erro',
    detail: parsed.detail,
    sessionId: opened.sessionId,
    message:
      'O robô não encontrou um alvo no portal (ele pode ter mudado). A sessão ficou aberta: termine manualmente — o download continua sendo capturado automaticamente.',
  }
}

const PORTAL_HELPERS = String.raw`
const __visible = (el) => {
  try {
    const s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  } catch { return false; }
};
const __text = (el) => (((el.innerText || el.textContent || el.getAttribute('aria-label') || '') || ''))
  .replace(/\s+/g, ' ').trim().toLowerCase();
const __clickByText = (fragments) => {
  const els = Array.from(document.querySelectorAll('a,button,[role=button],[role=menuitem],li,label,input[type=submit]'));
  const el = els.filter(__visible).find((node) => fragments.some((f) => __text(node).includes(f)));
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
    return true;
  } catch { return false; }
};
`

/**
 * Passo "Solicitar XML" do SIGET/DT-e para a competência informada e tipo
 * notas emitidas pela própria empresa. Defensivo: qualquer alvo ausente
 * devolve `manual:<etapa>` para o operador concluir na tela revelada.
 */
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
  const ultimoDia = new Date(Number(${JSON.stringify(ano)}), Number(${JSON.stringify(mes)}, 0).getDate();
  const dia = (d) => String(d).padStart(2, '0') + '/' + ${JSON.stringify(mes)} + '/' + ${JSON.stringify(ano)};

  if (!__clickByText(['documentos fiscais'])) return 'manual:menu-documentos-fiscais-nao-encontrado';
  if (!__clickByText(['solicitar xml'])) return 'manual:item-solicitar-xml-nao-encontrado';

  let periodoOk = false;
  const monthInput = document.querySelector('input[type="month"]');
  if (monthInput && __visible(monthInput)) periodoOk = __setValue(monthInput, anoMes);
  if (!periodoOk) {
    const inputs = Array.from(document.querySelectorAll('input')).filter(__visible);
    const textoAlvo = inputs.filter((el) => {
      const hint = ((el.getAttribute('name') || '') + ' ' + (el.getAttribute('id') || '') + ' ' + (el.getAttribute('placeholder') || '')).toLowerCase();
      return /compet|periodo|mes|data/.test(hint);
    });
    if (textoAlvo.length >= 2) {
      periodoOk = __setValue(textoAlvo[0], dia(1)) && __setValue(textoAlvo[1], dia(ultimoDia.getDate()));
    } else if (textoAlvo.length === 1) {
      periodoOk = __setValue(textoAlvo[0], mesAno) || __setValue(textoAlvo[0], anoMes);
    }
  }
  if (!periodoOk) return 'manual:campo-de-periodo-nao-encontrado';

  const tipoOk = __clickByText(['emitidas pela sua empresa', 'notas emitidas', 'emitidas por sua empresa']);
  if (!tipoOk) {
    const select = Array.from(document.querySelectorAll('select')).find(__visible);
    const opt = select ? Array.from(select.options || []).find((o) => /emitid/i.test(o.textContent || '')) : null;
    if (!opt) return 'manual:tipo-notas-emitidas-nao-encontrado';
    try { select.value = opt.value; select.dispatchEvent(new Event('change', { bubbles: true })); } catch { return 'manual:tipo-notas-emitidas-nao-selecionavel'; }
  }

  if (!__clickByText(['solicitar', 'enviar'])) return 'manual:botao-solicitar-nao-encontrado';
  return 'ok:solicitacao-enviada';
})()
`
}

/** Passo "Baixar" do XML já processado pela SEFAZ (lista de solicitações). */
export function buildBaixarXmlSolicitadoScript(): string {
  return `
(() => {
${PORTAL_HELPERS}
  __clickByText(['documentos fiscais']);
  const baixar = __clickByText(['baixar xml', 'download do documento', 'download']);
  if (!baixar) return 'manual:nenhum-download-disponivel-na-lista';
  return 'ok:download-iniciado';
})()
`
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

/**
 * Gancho do `will-download` das sessões: se houver coleta de emitidas
 * pendente e o arquivo baixado for XML/ZIP, ingere como SAÍDA da empresa
 * dona da coleta. Fora do fluxo pendente é no-op total (outros downloads de
 * portais não são tocados).
 */
export async function handleSaidaPortalDownload(
  db: AppDatabase,
  settings: AppSettings,
  progress: SaidaDownloadProgress,
  deps: SaidaPortalDownloadDeps = {},
): Promise<DfeSaidaIngestResult | null> {
  const pending = matchSaidaDownload(progress)
  if (!pending || !progress.savePath) return null
  const rootPath = settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
  const data = await readFile(progress.savePath)
  const result = await ingestEmittedBatch(db, rootPath, pending.companyId, [
    { name: path.basename(progress.savePath), data },
  ])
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
  if (result.importados > 0 || result.atualizados > 0) {
    // Autocorreção da cobertura: meses com SAÍDA arquivada viram "baixado".
    try {
      const companySet = companySaidaCnpjSet(db, pending.companyId, pending.cnpj)
      const docsByMonth = new Map<string, number>()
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
      /* reconciliação roda de novo no tick do worker */
    }
    clearSaidaPortalCollection()
    if (deps.broadcast && deps.dfeChangedChannel) {
      deps.broadcast(deps.dfeChangedChannel, {
        importedSaidas: result.importados + result.atualizados,
        companyId: pending.companyId,
      })
    }
  }
  return result
}
