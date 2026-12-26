import { IPC } from '../../../shared/contracts'
import type { AppDatabase } from '../db/database'
import { AppError } from '../errors'
import { acquireCompanyLease, releaseCompanyLease, renewCompanyLease } from './dfe-company-lease'
import { sanitizeDfePortalError } from './dfe-error-sanitize'
import { ingerirXmlCompletoDfe } from './dfe-sync'
import {
  get as obterJob,
  listarRequerHumano,
  patchUnlessCancelled,
} from './repositories/dfe-chave-jobs'
import { devolver, registrarSucesso } from './repositories/dfe-orcamentos'
import {
  consumirPortal,
  portalBloqueadoAte,
  proximaConsultaSvrsPermitida,
  registrarBloqueioPortal,
  resolverIpPortal,
} from './repositories/dfe-portal-consumo'
import {
  classificarMensagemSvrs,
  extrairMensagemErro,
  extrairXmlDaResposta,
  sincronizarBloqueioSvrs,
  svrsModeloDaChave,
  svrsPaginaTemCaptcha,
  svrsUrlDoModeloTipada,
  type SvrsModelo,
} from './svrs-download-xml-client'

/**
 * Resolução MANUAL do captcha do Portal SVRS, dentro do app.
 *
 * O job estacionado em `requer_humano` (captcha detectado pela lane
 * automática) ganha uma sessão VISÍVEL do portal: o operador resolve o
 * captcha e envia a consulta na própria janela; o main captura a resposta
 * (polling da view principal), ingere o XML pelo caminho único e fecha o
 * job. O app nunca resolve captcha sozinho — nenhum clique/submit automático.
 *
 * Defesas mantidas idênticas às da lane automática:
 * - UMA sessão manual por vez no processo (a segunda chamada foca a atual);
 * - lease durável de empresa durante toda a sessão (renovado a cada 60 s),
 *   para nenhuma lane usar o mesmo A1 ao mesmo tempo;
 * - orçamento SVRS por IP: bloqueio/intervalo checados antes de abrir e uma
 *   consulta debitada via `consumirPortal` — desistir sem enviar devolve.
 *
 * Desfechos espelham `dfe-chave-recovery.ts`: XML → `baixado`; quarentena →
 * `erro` terminal; bloqueio do portal → `bloqueado` com o lock real;
 * não-encontrado/sem-acesso → status real com tentativas; janela fechada ou
 * timeout → o job PERMANECE `requer_humano`, sem retry automático.
 */

export interface SvrsSessaoManual {
  open(input: {
    serviceId: string
    clientId: string
    certificateId?: string | null
    authMethod: 'certificate'
    forceNew?: boolean
    startUrl?: string
  }): Promise<{ sessionId: string; reused: boolean }>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  list(): Array<{ id: string; clientId?: string; status?: string }>
  reveal?(id: string): void
  focus?(id: string): void
  close?(id: string): void
}

export interface ResolucaoCaptchaSvrsDeps {
  db: AppDatabase
  sessions: SvrsSessaoManual
  serviceId: string
  /** Certificado e-CNPJ do emitente da chave (fail-closed se null). */
  resolveCertificate: (
    companyId: string,
    chaveAcesso: string,
  ) => { certificateId: string; cnpj: string } | null
  getRootPath: () => string
  audit?: (
    type: string,
    entity: string,
    entityId: string | null,
    metadata?: Record<string, unknown>,
  ) => void
  broadcast?: (channel: string, payload: unknown) => void
  now?: () => number
}

export interface ResolucaoCaptchaResultado {
  sessionId: string
  jobId: string
  reused: boolean
}

const POLL_MS = 1_500
const TIMEOUT_MS = 15 * 60_000
const LEASE_RENEW_MS = 60_000
const LEASE_TTL_MS = 5 * 60_000
const HORA_MS = 60 * 60_000
const MAX_ATTEMPTS_NAO_ENCONTRADO = 3
const MAX_ATTEMPTS_ERRO = 5

function backoffMs(attempts: number): number {
  const table = [HORA_MS, 4 * HORA_MS, 12 * HORA_MS, 24 * HORA_MS, 72 * HORA_MS]
  return table[Math.min(Math.max(attempts - 1, 0), table.length - 1)]!
}

interface ResolucaoAtiva {
  jobId: string
  companyId: string
  chave: string
  ambiente: string
  certCnpj: string
  sessionId: string
  ator: string
  abertoEmMs: number
  preparado: boolean
  submeteu: boolean
  xmlErradoTicks: number
  tickEmCurso: boolean
  encerrando: boolean
  timer: NodeJS.Timeout
  renovacao: NodeJS.Timeout
}

export function criarResolucaoCaptchaSvrs(deps: ResolucaoCaptchaSvrsDeps) {
  const db = deps.db
  const agora = () => deps.now?.() ?? Date.now()
  const ativas = new Map<string, ResolucaoAtiva>()

  const auditar = (
    tipo: string,
    state: Pick<ResolucaoAtiva, 'companyId' | 'jobId' | 'ator'>,
    extra: Record<string, unknown> = {},
  ): void => {
    try {
      deps.audit?.(tipo, 'dfe_chave_job', state.jobId, {
        companyId: state.companyId,
        ator: state.ator,
        ...extra,
      })
    } catch {
      /* auditoria nunca bloqueia a resolução */
    }
  }

  const avisar = (companyId: string, stage: 'completed' | 'error' | 'info', message: string): void => {
    try {
      deps.broadcast?.(IPC.events.dfeChanged, { companyId })
      deps.broadcast?.(IPC.events.dfeProgress, { stage, message })
    } catch {
      /* broadcast nunca derruba o fluxo */
    }
  }

  const devolverCota = (): void => {
    try {
      devolver(db, {
        dimensao: 'svrs',
        chave: resolverIpPortal(),
        n: 1,
        agoraIso: new Date(agora()).toISOString(),
      })
    } catch {
      /* devolver é best-effort: a janela conservadora protege o IP */
    }
  }

  function encerrar(state: ResolucaoAtiva, fecharSessao: boolean): void {
    if (state.encerrando) return
    state.encerrando = true
    clearInterval(state.timer)
    clearInterval(state.renovacao)
    ativas.delete(state.jobId)
    try {
      releaseCompanyLease(db, state.companyId)
    } catch {
      /* lease expira sozinho pelo TTL */
    }
    if (fecharSessao) {
      try {
        deps.sessions.close?.(state.sessionId)
      } catch {
        /* janela já fechada */
      }
    }
  }

  async function concluirComXml(state: ResolucaoAtiva, xml: string): Promise<void> {
    state.submeteu = true
    try {
      registrarSucesso(db, {
        dimensao: 'svrs',
        chave: resolverIpPortal(),
        agoraIso: new Date(agora()).toISOString(),
      })
    } catch {
      /* telemetria nunca bloqueia a ingestão */
    }
    const job = obterJob(db, state.jobId)
    const attempts = (job?.attempts ?? 0) + 1
    try {
      const ing = await ingerirXmlCompletoDfe({
        db,
        companyId: state.companyId,
        cnpjConsulta: state.certCnpj,
        chaveSolicitada: state.chave,
        xml,
        rootPath: deps.getRootPath(),
        ambiente: state.ambiente === 'homologacao' ? 'homologacao' : 'producao',
      })
      if (ing.saved) {
        patchUnlessCancelled(db, state.jobId, {
          status: 'baixado',
          attempts,
          cstat: 'svrs-manual',
          documentId: ing.documentId ?? null,
          lastError: null,
          nextRetryAt: null,
        })
        auditar('dfe.svrs_captcha.resolvido', state, { cstat: ing.documentId ?? null })
        avisar(state.companyId, 'completed', 'Nota resolvida no portal: XML arquivado.')
        return
      }
      if (ing.quarentena) {
        // XML rejeitado pelo ponto único: terminal com motivo, nunca retry cego.
        patchUnlessCancelled(db, state.jobId, {
          status: 'erro',
          attempts: Math.max(attempts, MAX_ATTEMPTS_ERRO),
          cstat: 'quarentena',
          nextRetryAt: null,
          lastError: `quarentena: ${ing.reason ?? 'XML rejeitado na ingestão'}`,
        })
        auditar('dfe.svrs_captcha.quarentena', state, {
          motivo: sanitizeDfePortalError(ing.reason ?? 'xml rejeitado', 300),
        })
        avisar(state.companyId, 'error', 'XML resolvido no portal foi rejeitado na conferência.')
        return
      }
      patchUnlessCancelled(db, state.jobId, {
        status: 'requer_humano',
        attempts,
        nextRetryAt: null,
        lastError: `Portal SVRS (manual): ${sanitizeDfePortalError(ing.reason ?? 'XML não arquivado', 300)}`,
      })
      auditar('dfe.svrs_captcha.nao_arquivado', state, {
        motivo: sanitizeDfePortalError(ing.reason ?? 'xml nao arquivado', 300),
      })
    } catch (err) {
      // Falha de infra ao arquivar: o job continua estacionado com o motivo —
      // o XML capturado não é persistido fora do caminho único.
      const detalhe = sanitizeDfePortalError(
        err instanceof Error ? err.message : String(err),
        300,
      )
      patchUnlessCancelled(db, state.jobId, {
        status: 'requer_humano',
        attempts,
        nextRetryAt: null,
        lastError: `Falha ao arquivar o XML resolvido no portal: ${detalhe}`,
      })
      auditar('dfe.svrs_captcha.falha_ingestao', state, { motivo: detalhe })
      avisar(state.companyId, 'error', 'Não foi possível arquivar o XML resolvido no portal.')
    }
  }

  function concluirRecusa(
    state: ResolucaoAtiva,
    mensagemPortal: string,
    classe: 'bloqueado' | 'nao-encontrado' | 'sem-acesso' | 'erro',
  ): void {
    state.submeteu = true
    const msg = sanitizeDfePortalError(mensagemPortal, 300)
    const job = obterJob(db, state.jobId)
    const attempts = (job?.attempts ?? 0) + 1
    const agoraMs = agora()
    if (classe === 'bloqueado') {
      const ate = registrarBloqueioPortal(db, agoraMs, HORA_MS, msg, undefined, resolverIpPortal())
      sincronizarBloqueioSvrs(ate)
      patchUnlessCancelled(db, state.jobId, {
        status: 'bloqueado',
        nextRetryAt: ate,
        lastError: `Portal SVRS (manual): ${msg}`,
      })
      auditar('dfe.svrs_captcha.bloqueado', state, { motivo: msg, bloqueadoAte: ate })
      avisar(state.companyId, 'error', `Portal SVRS bloqueado até ${ate}.`)
      return
    }
    // Resposta definitiva do portal (não é recusa de cota): reinicia a escalação.
    try {
      registrarSucesso(db, {
        dimensao: 'svrs',
        chave: resolverIpPortal(),
        agoraIso: new Date(agoraMs).toISOString(),
      })
    } catch {
      /* telemetria nunca bloqueia */
    }
    if (classe === 'nao-encontrado') {
      const terminal = attempts >= MAX_ATTEMPTS_NAO_ENCONTRADO
      patchUnlessCancelled(db, state.jobId, {
        status: terminal ? 'nao_encontrado' : 'erro',
        attempts,
        cstat: 'svrs-manual',
        nextRetryAt: terminal ? null : new Date(agoraMs + backoffMs(attempts)).toISOString(),
        lastError: `Portal SVRS (manual): ${msg}`,
      })
      auditar('dfe.svrs_captcha.nao_encontrado', state, { motivo: msg, terminal })
    } else if (classe === 'sem-acesso') {
      patchUnlessCancelled(db, state.jobId, {
        status: 'sem_acesso',
        attempts,
        cstat: 'svrs-manual',
        nextRetryAt: new Date(agoraMs + 48 * HORA_MS).toISOString(),
        lastError: `Portal SVRS (manual): ${msg}`,
      })
      auditar('dfe.svrs_captcha.sem_acesso', state, { motivo: msg })
    } else {
      patchUnlessCancelled(db, state.jobId, {
        status: 'requer_humano',
        attempts,
        nextRetryAt: null,
        lastError: `Portal SVRS (manual): ${msg}`,
      })
      auditar('dfe.svrs_captcha.recusado', state, { motivo: msg })
    }
    avisar(state.companyId, 'error', 'O portal recusou a consulta resolvida manualmente.')
  }

  async function tick(state: ResolucaoAtiva): Promise<void> {
    if (state.encerrando || state.tickEmCurso) return
    state.tickEmCurso = true
    try {
      if (agora() - state.abertoEmMs > TIMEOUT_MS) {
        if (!state.submeteu) devolverCota()
        auditar('dfe.svrs_captcha.timeout', state)
        avisar(
          state.companyId,
          'error',
          'Sessão de resolução do captcha encerrada por tempo limite; a nota continua aguardando.',
        )
        encerrar(state, true)
        return
      }
      const sessaoViva = deps.sessions.list().some((s) => s.id === state.sessionId)
      if (!sessaoViva) {
        if (!state.submeteu) devolverCota()
        auditar('dfe.svrs_captcha.cancelada', state, { motivo: 'janela fechada pelo usuario' })
        encerrar(state, false)
        return
      }
      if (!state.preparado) {
        const codigoAmbiente = state.ambiente === 'homologacao' ? '2' : '1'
        const preparou = await deps.sessions
          .executeInSession(
            state.sessionId,
            `(() => {
              const input = document.querySelector('input[name="ChaveAcessoDfe"]');
              if (!input) return false;
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
              if (setter) setter.call(input, ${JSON.stringify(state.chave)}); else input.value = ${JSON.stringify(state.chave)};
              input.dispatchEvent(new Event('input', { bubbles: true }));
              input.dispatchEvent(new Event('change', { bubbles: true }));
              const radio = document.querySelector('input[name="Ambiente"][value="${codigoAmbiente}"]');
              if (radio && !radio.checked) radio.click();
              return true;
            })()`,
            8_000,
          )
          .catch(() => false)
        if (preparou === true) state.preparado = true
      }
      const html = await deps.sessions
        .executeInSession(state.sessionId, 'document.documentElement.outerHTML', 8_000)
        .catch(() => null)
      if (typeof html !== 'string' || state.encerrando) return
      const xml = extrairXmlDaResposta(html)
      if (xml && xml.includes(state.chave)) {
        await concluirComXml(state, xml)
        encerrar(state, true)
        return
      }
      if (xml) {
        state.xmlErradoTicks += 1
        if (state.xmlErradoTicks >= 3) {
          concluirRecusa(state, 'XML devolvido não corresponde à chave pedida', 'erro')
          encerrar(state, true)
        }
        return
      }
      state.xmlErradoTicks = 0
      const msg = extrairMensagemErro(html)
      if (!msg || svrsPaginaTemCaptcha(html)) return
      // Mensagem definitiva do portal SEM widget presente: se houver widget, a
      // falha é de validação/captcha e o operador tenta de novo na mesma sessão.
      const classe = classificarMensagemSvrs(msg)
      if (classe === 'captcha') return
      concluirRecusa(state, msg, classe)
      encerrar(state, true)
    } catch {
      // Navegação/contexto destruído entre ticks: o próximo ciclo relê a página.
    } finally {
      state.tickEmCurso = false
    }
  }

  async function resolver(input: {
    companyId: string
    jobId?: string
    ator: string
  }): Promise<ResolucaoCaptchaResultado> {
    const ativa = [...ativas.values()][0]
    if (ativa) {
      try {
        deps.sessions.focus?.(ativa.sessionId)
      } catch {
        /* foco é best-effort */
      }
      return { sessionId: ativa.sessionId, jobId: ativa.jobId, reused: true }
    }

    let job = input.jobId ? obterJob(db, input.jobId) : undefined
    if (input.jobId) {
      if (!job || job.companyId !== input.companyId) {
        throw new AppError('NOT_FOUND', 'Nota não encontrada para esta empresa')
      }
      if (job.status !== 'requer_humano') {
        throw new AppError(
          'CONFLICT',
          'Esta nota não está aguardando resolução de captcha',
          'A nota já voltou para a fila ou foi concluída.',
        )
      }
    } else {
      job = listarRequerHumano(db, { companyId: input.companyId, limite: 1 })[0]
      if (!job) {
        throw new AppError(
          'CONFLICT',
          'Nenhuma nota desta empresa aguarda resolução de captcha',
          'Retome ou importe o XML das notas paradas.',
        )
      }
    }

    const modelo: SvrsModelo | null = svrsModeloDaChave(job.chaveAcesso)
    if (!modelo) {
      throw new AppError(
        'CONFLICT',
        'Modelo desta nota não é atendido pelo Portal SVRS',
        'Importe o XML manualmente para arquivar a nota.',
      )
    }
    const cert = deps.resolveCertificate(input.companyId, job.chaveAcesso)
    if (!cert) {
      throw new AppError(
        'CERTIFICATE_MISSING',
        'Empresa sem certificado e-CNPJ válido para o emitente desta nota',
        'Vincule um certificado e-CNPJ do emitente à empresa e tente de novo.',
      )
    }
    // Contexto de certificado é POR PARTIÇÃO (cliente+certificado): outra
    // sessão da mesma empresa (ex.: SIGA) sobrescreveria a identidade.
    const sessaoDaEmpresa = deps.sessions
      .list()
      .some((s) => (s as { clientId?: string }).clientId === input.companyId)
    if (sessaoDaEmpresa) {
      throw new AppError(
        'CONFLICT',
        'Já há uma sessão de portal aberta para esta empresa',
        'Feche a sessão aberta e tente resolver o captcha de novo.',
      )
    }

    const agoraMs = agora()
    const bloqueado = portalBloqueadoAte(db, agoraMs)
    if (bloqueado) {
      throw new AppError(
        'CONFLICT',
        `Portal SVRS bloqueado até ${bloqueado} por excesso de consultas`,
        'Aguarde o bloqueio terminar para resolver pelo portal.',
      )
    }
    const proxima = proximaConsultaSvrsPermitida(db)
    if (proxima !== null && agoraMs < proxima) {
      throw new AppError(
        'CONFLICT',
        `O portal aceita a próxima consulta a partir de ${new Date(proxima).toISOString()} (intervalo antiabuso)`,
        'Aguarde o intervalo entre consultas ao Portal SVRS.',
      )
    }
    const quota = consumirPortal(db, agoraMs)
    if (!quota.permitido) {
      throw new AppError(
        'CONFLICT',
        quota.bloqueadoAte
          ? `Portal SVRS bloqueado até ${quota.bloqueadoAte} por excesso de consultas`
          : 'Limite horário de consultas ao Portal SVRS atingido; aguarde a próxima janela',
        'Aguarde a janela de consultas ao Portal SVRS.',
      )
    }

    if (!acquireCompanyLease(db, input.companyId, { nowMs: agoraMs, ttlMs: LEASE_TTL_MS })) {
      devolverCota()
      throw new AppError(
        'CONFLICT',
        'Empresa em uso por outra coleta neste momento',
        'Aguarde a coleta em andamento terminar e tente de novo.',
      )
    }

    let sessionId: string
    try {
      const aberta = await deps.sessions.open({
        serviceId: deps.serviceId,
        clientId: input.companyId,
        certificateId: cert.certificateId,
        authMethod: 'certificate',
        forceNew: true,
        startUrl: svrsUrlDoModeloTipada(modelo),
      })
      sessionId = aberta.sessionId
    } catch (err) {
      devolverCota()
      try {
        releaseCompanyLease(db, input.companyId)
      } catch {
        /* lease expira sozinho */
      }
      throw err
    }
    try {
      deps.sessions.reveal?.(sessionId)
    } catch {
      /* a janela aparece pelo ready-to-show; o poll corrige a seguir */
    }

    const state: ResolucaoAtiva = {
      jobId: job.id,
      companyId: input.companyId,
      chave: job.chaveAcesso,
      ambiente: job.ambiente,
      certCnpj: cert.cnpj,
      sessionId,
      ator: input.ator,
      abertoEmMs: agoraMs,
      preparado: false,
      submeteu: false,
      xmlErradoTicks: 0,
      tickEmCurso: false,
      encerrando: false,
      timer: setInterval(() => void tick(state), POLL_MS),
      renovacao: setInterval(() => {
        try {
          renewCompanyLease(db, input.companyId, { nowMs: agora(), ttlMs: LEASE_TTL_MS })
        } catch {
          /* lease perdido aparece como conflito na lane; a sessão segue manual */
        }
      }, LEASE_RENEW_MS),
    }
    state.timer.unref?.()
    state.renovacao.unref?.()
    ativas.set(state.jobId, state)
    auditar('dfe.svrs_captcha.sessao_aberta', state, {
      modelo,
      ambiente: job.ambiente,
    })
    return { sessionId, jobId: job.id, reused: false }
  }

  return { resolver }
}

export type ResolucaoCaptchaSvrs = ReturnType<typeof criarResolucaoCaptchaSvrs>
