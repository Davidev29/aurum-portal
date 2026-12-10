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
  /** Expiração da captura: download que nunca chega não bloqueia para sempre. */
  expiresAt: number
}

/** Teto de vida da captura de download (uma coleta pendente não é eterna). */
export const SAIDA_PORTAL_PENDING_TTL_MS = 30 * 60_000
/** Reserva síncrona do slot entre a checagem e a abertura da sessão. */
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

/** true quando há coleta pendente OU abertura de sessão em andamento. */
export function isSaidaCollectionBusy(nowMs: number = Date.now()): boolean {
  return (
    Boolean(activePending(nowMs)) || Boolean(collectionClaim && collectionClaim.expiresAt > nowMs)
  )
}

/**
 * Reserva ATÔMICA (síncrona no event loop) do slot de coleta. Fecha a corrida
 * entre dois fluxos que checam a pendência antes de abrir a sessão (worker ×
 * operador). Devolve false quando já há coleta pendente ou abertura em curso.
 */
export function acquireSaidaCollectionSlot(nowMs: number = Date.now()): boolean {
  if (activePending(nowMs)) return false
  if (collectionClaim && collectionClaim.expiresAt > nowMs) return false
  collectionClaim = { expiresAt: nowMs + SAIDA_PORTAL_CLAIM_TTL_MS }
  return true
}

export function releaseSaidaCollectionSlot(): void {
  collectionClaim = null
}

/** Arma a captura do próximo download XML/ZIP. Uma coleta por vez (single-flight). */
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

/** Limpa a captura pendente somente se ela pertence à sessão informada. */
export function clearSaidaPortalCollectionFor(sessionId: string): void {
  if (pendingCollection?.sessionId === sessionId) pendingCollection = null
}

/**
 * Mantém a captura armada por uma janela curta após um download que rendeu
 * notas: o SIGET pode entregar os XMLs em vários arquivos seguidos.
 */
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
  /** Sessão de origem (quando identificável): só a dona da coleta pode capturar. */
  sessionId?: string
}

/** O download é da coleta de emitidas? Coleta pendente + sessão + XML/ZIP concluído. */
export function matchSaidaDownload(progress: SaidaDownloadProgress): DfeSaidaPortalPending | null {
  const pending = activePending()
  if (!pending) return null
  if (progress.state !== 'completed' || !progress.savePath) return null
  // Estrito: download de sessão ambígua (sem id) NUNCA é capturado. Melhor
  // deixar expirar e reimportar do que arquivar XML de outra empresa.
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

/** Superfície estrutural mínima do SessionManager usada pelo robô de emitidas. */
export interface SaidaPortalSessionsDep {
  open(input: SessionOpenRequest): Promise<SessionOpenResult>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  list(): Array<{ id: string; status: string; background?: boolean }>
  reveal?(id: string): void
  focus?(id: string): void
  close?(id: string): void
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
  /**
   * Sessão headless: a janela do portal nasce oculta e não é revelada/focada.
   * Usado pelo worker autônomo, que nunca pode roubar a atenção do operador.
   */
  background?: boolean
  /** Revela a janela quando o login exigir ação humana (default true). */
  reveal?: boolean
  /** Abre sessão nova em vez de reutilizar a existente (worker autônomo). */
  forceNew?: boolean
}

export interface ExecuteSaidaPortalStepResult {
  ok: boolean
  /** `ocupado`: outra coleta já detém o slot — não é falha do portal. */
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

/**
 * Núcleo compartilhado do robô de emitidas (usado pelo handler manual e pelo
 * worker autônomo): abre a sessão DT-e com o certificado, aguarda o login,
 * revela a janela e executa o passo (solicitar/baixar). Qualquer etapa não
 * localizada vira `manual` — o operador termina na tela e o download
 * continua sendo capturado pelo registro pendente.
 *
 * A reserva do slot é síncrona (antes do primeiro await): worker e operador
 * nunca disputam a mesma captura nem sobrescrevem a pendência um do outro.
 */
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
        'Já existe uma coleta de notas emitidas em andamento. Conclua o download, feche a pendência ou aguarde a expiração (30 min).',
    }
  }
  try {
    const sleep = input.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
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
    if (input.reveal !== false) {
      try {
        input.sessions.reveal?.(opened.sessionId)
      } catch {
        /* operador pode revelar pela lista de sessões */
      }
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
  } finally {
    releaseSaidaCollectionSlot()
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
// Clique restrito a controles de ação (evita reclicar o item de menu que
// abriu o formulário quando o texto do botão de envio é parecido).
const __clickControl = (fragments) => {
  const matches = (node) => fragments.some((f) => __text(node).includes(f));
  const noMenu = (node) => Boolean(node.closest('nav,aside,header,[role=menu],[role=menubar],[role=menuitem]'));
  const submit = Array.from(document.querySelectorAll('button[type=submit], input[type=submit]'))
    .filter(__visible).find((node) => !noMenu(node) && matches(node));
  if (submit) { try { submit.click(); return true; } catch { return false; } }
  const els = Array.from(document.querySelectorAll('button, input[type=submit], [role=button]'));
  const el = els.filter(__visible).find((node) => !noMenu(node) && matches(node));
  if (!el) return false;
  try { el.click(); return true; } catch { return false; }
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
  const ultimoDia = new Date(Number(${JSON.stringify(ano)}), Number(${JSON.stringify(mes)}), 0).getDate();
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
      periodoOk = __setValue(textoAlvo[0], dia(1)) && __setValue(textoAlvo[1], dia(ultimoDia));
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

  if (!__clickControl(['solicitar', 'enviar'])) return 'manual:botao-solicitar-nao-encontrado';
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
  // Prefere o controle específico de download do XML; o fallback genérico
  // fica restrito a controles de ação visíveis (nunca um link qualquer).
  const baixar =
    __clickControl(['baixar xml', 'download do documento', 'baixar documento']) ||
    __clickControl(['download']);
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
let downloadInFlight = false

export async function handleSaidaPortalDownload(
  db: AppDatabase,
  settings: AppSettings,
  progress: SaidaDownloadProgress,
  deps: SaidaPortalDownloadDeps = {},
): Promise<DfeSaidaIngestResult | null> {
  const pending = matchSaidaDownload(progress)
  if (!pending || !progress.savePath) return null
  // Dois downloads concluídos ao mesmo tempo não ingerem a mesma pendência em
  // paralelo (o segundo seria duplicado e disputaria a limpeza).
  if (downloadInFlight) return null
  downloadInFlight = true
  let importou = false
  try {
    const rootPath = settings.filesRoot?.path ?? path.join(os.homedir(), 'AurumBit', 'dfe-storage')
    const data = await readFile(progress.savePath)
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
    // Autocorreção da cobertura mesmo quando o arquivo é duplicado: o mês
    // pode já ter documentos e a linha ainda estar pendente/solicitada.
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
    if (deps.broadcast && deps.dfeChangedChannel) {
      deps.broadcast(deps.dfeChangedChannel, {
        importedSaidas: result.importados + result.atualizados,
        companyId: pending.companyId,
        competencia: pending.competencia,
      })
    }
    importou = result.importados > 0 || result.atualizados > 0
    return result
  } finally {
    // Download duplicado/rejeitado/falho libera na hora (nunca trava a
    // próxima coleta); download que rendeu notas mantém a captura por uma
    // janela curta, pois o SIGET pode entregar vários arquivos seguidos.
    if (importou) extendSaidaPortalCollectionFor(pending.sessionId)
    else clearSaidaPortalCollectionFor(pending.sessionId)
    downloadInFlight = false
  }
}
