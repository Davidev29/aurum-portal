import { BUILTIN_SERVICE_IDS } from '../../../shared/constants'
import { formatDocument } from '../../../shared/validation'
import { logger } from '../logger'
import type { SigaXlsxArquivo, SigaXlsxFonte } from './dfe-siga-coleta'
import {
  avaliarSolicitacao,
  casarSolicitacao,
  classificarFalhaSiga,
  maiorListaDeObjetos,
  mascararSegredos,
  mesesDoPeriodo,
  parseSigaBaixarResult,
  parseSigaItensResult,
  parseSigaListarResult,
  parseSigaSolicitarResult,
  scriptBaixarSiga,
  scriptItensSiga,
  scriptListarSiga,
  scriptSolicitarSiga,
  sigaModeloSlug,
  situacaoSolicitacao,
  solicitacaoExpirada,
  SigaNaoContribuinteError,
  SigaSessaoError,
  type SigaListarResult,
  type SigaSolicitacaoItem,
  type SigaTipoOperacao,
} from './siga-api-client'
import {
  conduzirSiga,
  interpretarEstadoSiga,
  planejarAcaoSiga,
  scriptAcaoSiga,
  SIGA_PERCEBER_SCRIPT,
} from './siga-driver'

/**
 * O contrato tipado da API do SIGA (scripts, schemas Zod, códigos de erro e
 * situação da fila) vive em `siga-api-client.ts`. Este módulo mantém o ciclo
 * de vida da sessão e reexporta a superfície histórica para os chamadores.
 */
export {
  avaliarSolicitacao,
  casarSolicitacao,
  classificarFalhaSiga,
  maiorListaDeObjetos,
  mascararSegredos,
  mesesDoPeriodo,
  situacaoSolicitacao,
  SigaNaoContribuinteError,
  SigaSessaoError,
}
export type {
  AvaliacaoSolicitacao,
  SigaCodigoErro,
  SigaFalhaClasse,
  SigaModelo,
  SigaModeloSlug,
  SigaSolicitacaoItem,
  SituacaoSolicitacao,
} from './siga-api-client'

/**
 * Fonte SIGA baseada na SESSÃO invisível do app (builtin-siga-sefaz-ce).
 *
 * A sessão Electron autentica por certificado (Keycloak + broker) e termina em
 * `/ui/selecao-contribuinte`. Dentro dela, o executor intra-página chama a API
 * da própria SPA (`/api/v1`) com os cookies da sessão:
 *
 *   1. navega até `/ui/contribuinte/<cnpj>/downloads-assincronos` (14 dígitos);
 *   2. `POST /api/v1/unidades/<cnpj>/documentos-fiscais/<nf-e|nfc-e>/download`
 *      (formato-arquivo=XLSX, dat-referencia=AAAA-MM, tipo-operacao=SAIDA);
 *   3. acompanha `GET /api/v1/solicitacoes?sort=criacao,desc` pela solicitação
 *      nova até o status "Concluído";
 *   4. baixa o blob em `GET /api/v1/solicitacoes/<id>/download` e devolve os
 *      bytes ao orquestrador (`executarColetaSiga`).
 *
 * Com janela de período, repete 2–4 mês a mês na MESMA sessão. A sessão é
 * sempre fechada ao final; nada é exibido ao usuário.
 */

/** Superfície mínima do SessionManager usada pela fonte (testável). */
export interface SigaSessaoManager {
  open(request: {
    serviceId: string
    clientId: string
    certificateId?: string | null
    authMethod: 'certificate'
    forceNew?: boolean
    background?: boolean
    injectScripts?: string[]
    captureAuthorization?: boolean
  }): Promise<{ sessionId: string; reused: boolean }>
  executeInSession(id: string, script: string, timeoutMs?: number): Promise<unknown>
  /** Bearer observado na partição da sessão (memória do main; opcional). */
  authorizationFor?(id: string): string | null
  /** Descarta o Bearer capturado antes de forçar renovação (opcional). */
  esquecerAuthorization?(id: string, geracao?: number): void
  /** Expiração (ms) do Bearer capturado (opcional). */
  authorizationExpiraEm?(id: string): number | null
  /** Geração do Bearer atual: um 401 só invalida o token que ele usou (opcional). */
  authorizationGeneration?(id: string): number | null
  /** Contadores de diagnóstico da captura de Bearer (opcional; nunca valores). */
  authorizationDiagnosticsFor?(id: string): {
    apiRequests: number
    apiWithAuth: number
    tokenEndpoint: number
  } | null
  /**
   * Reinício duro da autenticação da sessão (limpa cookies/storage da partição
   * e recarrega). Usado só quando o SSO persistido está morto e a reautenticação
   * por certificado é a única saída automática. Opcional em testes.
   */
  limparArmazenamento?(id: string): Promise<void>
  close?(id: string): void
  list(): Array<{ id: string; status: string }>
}

export interface SigaSessaoFonteDeps {
  sessions: SigaSessaoManager
  /** Certificado vinculado da empresa (null = empresa inelegível). */
  resolveCertificateId: (companyId: string) => string | null
  serviceId?: string
  /** Relógio injetável (mês corrente do `dat-referencia` quando sem período). */
  now?: () => Date
  /** Tempo máximo para a receita autenticar (default 120 s). */
  authTimeoutMs?: number
  authPollMs?: number
  /** Tempo máximo aguardando o XLSX ficar pronto (default 5 min por mês). */
  downloadTimeoutMs?: number
  downloadPollMs?: number
  /** Espera pelo Bearer depois de recarregar a página (default 8 s). */
  tokenWaitMs?: number
  /** Espera pelo Bearer depois de limpar a partição (default 12 s). */
  tokenWaitAfterResetMs?: number
  /** Teto de meses por chamada (default 36). */
  maxMeses?: number
  /** Teto de páginas da listagem por documento (itens, size 100). */
  maxPaginasItens?: number
  sleep?: (ms: number) => Promise<void>
}

/**
 * Variantes da listagem por documento, da mais eficiente à mais fiel à SPA.
 * A SPA usa página 1-based e 10 linhas; a API pode aceitar páginas maiores.
 * A camada tenta na ordem e segue com a primeira que responder.
 */
const VARIANTES_ITENS = [
  { tamanho: 100, paginaBase: 1 },
  { tamanho: 50, paginaBase: 1 },
  { tamanho: 10, paginaBase: 1 },
  { tamanho: 10, paginaBase: 0 },
] as const

/**
 * Injetado a cada `dom-ready` da sessão oculta: a SPA do SIGA usa Keycloak e
 * envia `Authorization: Bearer <token>` em toda chamada `/api/v1`. Sem repetir
 * esse header, o fetch intra-página leva 401. O hook apenas OBSERVA os headers
 * que a própria SPA já envia (fetch/XHR) e guarda o último token em `window`;
 * nunca cria, altera ou vaza credencial.
 */
export const SIGA_TOKEN_HOOK_SCRIPT = String.raw`(() => {
  // Só o frame principal: o refresh do Keycloak em iframe oculto não é nosso.
  if (window.top !== window) return;
  if (window.__pvSigaTokenHookV2) return;
  window.__pvSigaTokenHookV2 = true;
  // Slot ÚNICO, não-enumerável e só em memória: some na navegação e nunca vai
  // a storage, cookie, window.name ou histórico.
  let atual = null;
  let atualExp = 0;
  try {
    Object.defineProperty(window, '__pvSigaToken', {
      configurable: true,
      enumerable: false,
      get: () => atual,
      set: (v) => { atual = typeof v === 'string' && /^Bearer\s+\S+/i.test(v) ? v : null; },
    });
  } catch {}
  try {
    window.addEventListener('pagehide', () => { atual = null; atualExp = 0; });
  } catch {}
  const expDoToken = (valor) => {
    try {
      const partes = String(valor || '').replace(/^Bearer\s+/i, '').split('.');
      if (partes.length !== 3) return null;
      const b64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(b64 + '==='.slice((b64.length + 3) % 4)));
      return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
    } catch { return null; }
  };
  // Só guarda JWT vivo e nunca regride para um token mais velho.
  const guardarToken = (valor) => {
    const v = typeof valor === 'string' ? valor.trim() : '';
    if (!/^Bearer\s+\S+/i.test(v)) return;
    const exp = expDoToken(v);
    if (exp === null || exp <= Date.now() || exp <= atualExp) return;
    atual = v;
    atualExp = exp;
  };
  // Só aceita o Bearer de chamadas da PRÓPRIA origem para /api/v1: nunca
  // reutiliza token de outra audiência/host que a página venha a contactar.
  const aceitar = (url) => {
    try {
      const u = new URL(String(url || ''), location.href);
      return u.origin === location.origin && u.pathname.startsWith('/api/v1');
    } catch { return false; }
  };
  const guardar = (valor, url) => {
    if (!aceitar(url)) return;
    guardarToken(valor);
  };
  // O access_token também nasce na resposta do endpoint de token do Keycloak
  // (refresh/silent SSO). Observar a RESPOSTA dá o Bearer antes de a SPA usá-lo
  // em /api/v1 — sem esperar a corrida da primeira chamada.
  const ehEndpointDeToken = (url) => {
    try {
      const u = new URL(String(url || ''), location.href);
      return u.hostname === 'sso.sefaz.ce.gov.br' &&
        u.pathname.endsWith('/protocol/openid-connect/token');
    } catch { return false; }
  };
  const guardarResposta = (texto) => {
    try {
      const dados = JSON.parse(texto);
      if (dados && typeof dados.access_token === 'string' && dados.access_token) {
        guardarToken('Bearer ' + dados.access_token);
      }
    } catch {}
  };
  try {
    const fetchOriginal = window.fetch;
    window.fetch = function (...args) {
      try {
        const entrada = args[0];
        const url = entrada && typeof entrada === 'object' && 'url' in entrada ? entrada.url : entrada;
        const init = args[1] || {};
        const headers = init.headers || (entrada && typeof entrada === 'object' ? entrada.headers : null);
        if (headers) {
          if (typeof headers.get === 'function') guardar(headers.get('Authorization'), url);
          else guardar(headers.Authorization || headers.authorization, url);
        }
        if (ehEndpointDeToken(url)) {
          const promessa = fetchOriginal.apply(this, args);
          try {
            // Lê uma CÓPIA da resposta: a SPA recebe a original intacta e a
            // mesma promise (nada é aguardado no caminho dela).
            promessa.then((res) => {
              try { res.clone().text().then(guardarResposta, () => {}); } catch {}
            }, () => {});
          } catch {}
          return promessa;
        }
        return fetchOriginal.apply(this, args);
      } catch {
        return fetchOriginal.apply(this, args);
      }
    };
  } catch {}
  try {
    const openOriginal = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (metodo, url) {
      try { this.__pvSigaUrl = url; } catch {}
      if (ehEndpointDeToken(url) && !this.__pvSigaTokenObs) {
        try {
          this.__pvSigaTokenObs = true;
          this.addEventListener('load', function () {
            try { guardarResposta(this.responseText); } catch {}
          });
        } catch {}
      }
      return openOriginal.apply(this, arguments);
    };
    const setOriginal = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (nome, valor) {
      try {
        if (String(nome).toLowerCase() === 'authorization') guardar(String(valor), this.__pvSigaUrl);
      } catch {}
      return setOriginal.apply(this, arguments);
    };
  } catch {}
})()`

/** Classifica o 401 sem expor o token: ausente × inválido/expirado × recusado. */
function classificarAuth(comAuth: boolean, wwwAuth?: string | null): string {
  if (!comAuth) return 'Bearer ausente'
  if (/invalid_token/i.test(wwwAuth ?? '')) return 'Bearer inválido/expirado'
  return 'Bearer recusado'
}

const sleepPadrao = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Quantas sessões novas a condução pode abrir na mesma empresa. */
const TENTATIVAS_SESSAO = 2
/** Quantas vezes uma sessão manual/erro é reiniciada antes de desistir dela. */
const MAX_RECUPERACOES_SESSAO = 2

/**
 * Erro transitório (sessão/entrada/lista/download) merece uma segunda sessão.
 * Recusa determinística da API (parâmetro, permissão) não adianta repetir.
 */
function erroTransitorioSiga(err: unknown): boolean {
  if (!(err instanceof SigaSessaoError)) return false
  return /^siga-(sessao|contribuinte|lista|download-timeout)/.test(err.code)
}

function mesCorrente(data: Date): string {
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}`
}

export function createSigaSessaoFonte(deps: SigaSessaoFonteDeps): SigaXlsxFonte {
  const serviceId = deps.serviceId ?? BUILTIN_SERVICE_IDS.sigaSefazCe
  const authTimeoutMs = deps.authTimeoutMs ?? 120_000
  const authPollMs = deps.authPollMs ?? 2_000
  const downloadTimeoutMs = deps.downloadTimeoutMs ?? 2 * 60_000
  const downloadPollMs = deps.downloadPollMs ?? 5_000
  const maxMeses = deps.maxMeses ?? 36
  const maxPaginasItens = deps.maxPaginasItens ?? 50
  const tokenWaitMs = deps.tokenWaitMs ?? 8_000
  const tokenWaitAfterResetMs = deps.tokenWaitAfterResetMs ?? 12_000
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? sleepPadrao

  /**
   * Bearer inválido/expirado: descarta o token velho, recarrega a página para
   * o Keycloak renovar a sessão. Se o reload cair no SSO, reconduz pelo
   * certificado digital (o driver clica no provedor quando ele existe) e volta
   * à página de Downloads. Uma vez por coleta (o chamador controla).
   */
  async function renovarPagina(sessionId: string, cnpjDigitos: string): Promise<void> {
    // Só descarta o token que está sendo substituído: se outra lane renovou
    // entre a decisão e aqui, a geração mudou e o token novo é preservado.
    const geracao = deps.sessions.authorizationGeneration?.(sessionId) ?? undefined
    deps.sessions.esquecerAuthorization?.(sessionId, geracao)
    try {
      await deps.sessions.executeInSession(sessionId, 'location.reload(); "recarregando"', 3_000)
    } catch {
      /* o reload destrói o contexto de execução */
    }
    await sleep(Math.min(Math.max(authPollMs * 2, 1_000), 5_000))
    try {
      const onde = String(
        await deps.sessions.executeInSession(
          sessionId,
          'location.hostname + " " + location.pathname',
          3_000,
        ),
      )
      if (onde && onde.includes('sso.sefaz.ce.gov.br')) {
        // SSO expirado: refaz o login por certificado na mesma sessão oculta.
        logger.info('dfe.siga.renovacao_sso', { onde: onde.slice(0, 120) })
        await garantirContribuinte(
          sessionId,
          cnpjDigitos ? formatDocument(cnpjDigitos) : '',
          cnpjDigitos,
        )
      }
    } catch (err) {
      if (err instanceof SigaSessaoError) throw err
      /* página navegando: sem veredito */
    }
  }

  /**
   * Renova proativamente quando o Bearer está perto de expirar.
   *
   * Margem de 60 s (não 5 min fixos): o access token do Keycloak vive ~5 min,
   * então uma margem de 5 min faria reload em TODA chamada. Depois de renovar,
   * espera o novo Bearer: repetir a chamada sem token seria um 401 garantido.
   */
  async function renovarSeNecessario(sessionId: string, cnpjDigitos: string): Promise<void> {
    const exp = deps.sessions.authorizationExpiraEm?.(sessionId) ?? null
    if (exp === null || exp > Date.now() + 60_000) return
    await renovarComProva(sessionId, cnpjDigitos)
  }

  /** Renova a página UMA vez e só segue com Bearer comprovado. */
  async function renovarComProva(sessionId: string, cnpjDigitos: string): Promise<void> {
    // Outra lane já renovou (token com folga)? Não recarrega por um 401
    // atrasado: só comprova o Bearer e segue.
    const exp = deps.sessions.authorizationExpiraEm?.(sessionId) ?? null
    const folgado = exp !== null && exp > Date.now() + 60_000
    if (!folgado) await renovarPagina(sessionId, cnpjDigitos)
    if (await esperarBearer(sessionId, tokenWaitMs)) return
    logger.warn('dfe.siga.sem_token', diagnosticoToken(sessionId))
    throw new SigaSessaoError(
      'siga-sessao-sem-token',
      'A sessão SIGA não emitiu Bearer após a renovação; a coleta será retentada.',
    )
  }

  /** Bearer utilizável: capturado no main ou observado pela página (fallback). */
  async function temBearer(sessionId: string): Promise<boolean> {
    if (deps.sessions.authorizationFor?.(sessionId)) return true
    try {
      return Boolean(
        await deps.sessions.executeInSession(sessionId, 'Boolean(window.__pvSigaToken)', 2_000),
      )
    } catch {
      return false
    }
  }

  /** Espera o Bearer aparecer sem martelar a página. */
  async function esperarBearer(sessionId: string, ms: number): Promise<boolean> {
    const limite = Date.now() + ms
    for (;;) {
      if (await temBearer(sessionId)) return true
      if (Date.now() >= limite) return false
      await sleep(250)
    }
  }

  /** Diagnóstico sem segredo: só contadores e expiração. */
  function diagnosticoToken(sessionId: string): Record<string, unknown> {
    const d = deps.sessions.authorizationDiagnosticsFor?.(sessionId) ?? null
    return {
      apiRequests: d?.apiRequests ?? null,
      apiWithAuth: d?.apiWithAuth ?? null,
      tokenEndpoint: d?.tokenEndpoint ?? null,
      expiraEm: deps.sessions.authorizationExpiraEm?.(sessionId) ?? null,
    }
  }

  /**
   * Garante um Bearer utilizável antes do mês.
   *
   * Ordem determinística: chega à página de Downloads (é ela que dispara a
   * chamada autenticada da SPA), recarrega a rota para reinicializar o adapter
   * Keycloak, e espera o Bearer (captura no main ou resposta do endpoint de
   * token observada pelo hook). Só então reinicia a partição isolada. Nunca
   * chama a API sem token.
   */
  async function garantirToken(sessionId: string, cnpjDigitos: string): Promise<void> {
    if (await temBearer(sessionId)) {
      await renovarSeNecessario(sessionId, cnpjDigitos)
      return
    }
    // 1) Rota de Downloads primeiro: é ela que dispara GET /api/v1/solicitacoes.
    try {
      await garantirContribuinte(sessionId, formatDocument(cnpjDigitos), cnpjDigitos)
    } catch {
      /* a falha real aparece na espera seguinte */
    }
    // 2) Reload NA rota certa: reinicializa o Keycloak e remonta a SPA. Se cair
    // no SSO, `renovarPagina` reconduz pelo certificado antes de qualquer
    // reinício duro da partição.
    await renovarPagina(sessionId, cnpjDigitos)
    if (await esperarBearer(sessionId, tokenWaitMs)) return
    // 3) Último recurso: partição isolada envenenada. Limpa e refaz o login.
    if (deps.sessions.limparArmazenamento) {
      let limpou = false
      try {
        await deps.sessions.limparArmazenamento(sessionId)
        limpou = true
      } catch (err) {
        logger.warn('dfe.siga.reinicio_recusado', {
          motivo: mascararSegredos(err instanceof Error ? err.message : String(err)).slice(0, 200),
        })
      }
      // Sem limpeza não há por que repetir o login no mesmo estado: falha como
      // sessão e deixa o backoff durável (L3/L4) conduzir a próxima tentativa.
      if (limpou) {
        await sleep(Math.min(Math.max(authPollMs, 1_000), 5_000))
        try {
          await garantirContribuinte(sessionId, formatDocument(cnpjDigitos), cnpjDigitos)
        } catch {
          /* a falha real aparece na espera seguinte */
        }
        if (await esperarBearer(sessionId, tokenWaitAfterResetMs)) return
      }
    }
    logger.warn('dfe.siga.sem_token', diagnosticoToken(sessionId))
    // Sem Bearer não há chamada que possa dar certo: falha como sessão
    // (retentável), nunca como 401 garantido na API.
    throw new SigaSessaoError(
      'siga-sessao-sem-token',
      'A sessão SIGA não emitiu Bearer após reiniciar a partição; a coleta será retentada.',
    )
  }

  async function esperarAutenticada(sessionId: string, cnpjDigitos: string): Promise<void> {
    const limite = Date.now() + authTimeoutMs
    let recuperacoes = 0
    for (;;) {
      // Aviso modal do SIGA bloqueia a navegação: usa a MESMA política
      // conservadora do driver (só diálogo, só rótulo seguro, nunca termo).
      try {
        const bruto = await deps.sessions.executeInSession(sessionId, SIGA_PERCEBER_SCRIPT, 3_000)
        const acao = planejarAcaoSiga(interpretarEstadoSiga(bruto), {
          cnpjFormatado: '',
          cnpjDigitos: '',
          alvo: 'selecao',
          tentativas: 0,
        })
        if (acao.tipo === 'dispensar-aviso') {
          const script = scriptAcaoSiga(acao, '')
          if (script) await deps.sessions.executeInSession(sessionId, script, 3_000)
        }
      } catch {
        // Página navegando: o próximo ciclo tenta de novo.
      }
      const sessao = deps.sessions.list().find((s) => s.id === sessionId)
      if (sessao?.status === 'authenticated') return
      const travada = sessao?.status === 'manual' || sessao?.status === 'error'
      // Sessão travada em worker oculto: ninguém vai clicar por ela. Reinicia
      // a partição isolada (cookies/SSO velhos) e refaz o login por certificado
      // sozinho, sem revelar nada e sem pedir nada ao usuário.
      if (travada && recuperacoes < MAX_RECUPERACOES_SESSAO && deps.sessions.limparArmazenamento) {
        recuperacoes += 1
        logger.info('dfe.siga.sessao_reinicio', {
          tentativa: recuperacoes,
          estado: sessao?.status,
        })
        deps.sessions.esquecerAuthorization?.(sessionId)
        try {
          await deps.sessions.limparArmazenamento(sessionId)
        } catch (err) {
          // Orçamento de reinício esgotado ou partição indisponível: não gasta
          // novo login no mesmo estado; o backoff durável decide a retomada.
          logger.warn('dfe.siga.sessao_reinicio_recusado', {
            motivo: mascararSegredos(err instanceof Error ? err.message : String(err)).slice(
              0,
              200,
            ),
          })
          throw new SigaSessaoError(
            'siga-sessao-nao-autenticada',
            `Sessão SIGA em "${sessao?.status}" sem permissão de reinício; a coleta será retentada.`,
          )
        }
        await sleep(Math.min(Math.max(authPollMs, 500), 3_000))
        try {
          await garantirContribuinte(
            sessionId,
            cnpjDigitos ? formatDocument(cnpjDigitos) : '',
            cnpjDigitos,
          )
        } catch {
          /* a falha real aparece na chamada seguinte */
        }
        // Bearer capturado é prova de sessão utilizável, mesmo se a linha de
        // status atrasar a atualização.
        if (deps.sessions.authorizationFor?.(sessionId)) return
        await sleep(authPollMs)
        continue
      }
      if (travada) {
        throw new SigaSessaoError(
          'siga-sessao-nao-autenticada',
          `Sessão SIGA terminou em "${sessao?.status}" (certificado, captcha ou desafio do portal).`,
        )
      }
      if (Date.now() >= limite) {
        throw new SigaSessaoError(
          'siga-sessao-timeout',
          'Tempo esgotado aguardando a autenticação da sessão SIGA.',
        )
      }
      await sleep(authPollMs)
    }
  }

  /**
   * Conduz a sessão até a página de Downloads do contribuinte pela camada
   * adaptativa (perceber → decidir → agir → verificar), em vez de seletores
   * fixos. Devolve as competências vistas na página para o planejamento.
   */
  async function garantirContribuinte(
    sessionId: string,
    cnpjFormatado: string,
    cnpjDigitos: string,
  ): Promise<string[]> {
    const resultado = await conduzirSiga(
      {
        execute: (script, timeoutMs) =>
          deps.sessions.executeInSession(sessionId, script, timeoutMs),
        sleep,
        timeoutMs: 90_000,
        pollMs: Math.max(authPollMs, 500),
      },
      { cnpjFormatado, cnpjDigitos, alvo: 'downloads' },
    )
    if (!resultado.ok) {
      if (resultado.semContribuinte) {
        // A evidência positiva (contagem, URL, amostra sanitizada) acompanha o
        // veredito: nunca "não contribuinte" sem prova.
        const ev = resultado.evidencia
        const amostra = ev?.amostra ? ` "${ev.amostra.replace(/\d/g, '#').slice(0, 80)}"` : ''
        const detalhe = ev
          ? ` [${ev.tipo}; ${ev.contagem} itens; página ${ev.url ?? 'desconhecida'}${amostra}]`
          : ''
        throw new SigaNaoContribuinteError(detalhe)
      }
      throw new SigaSessaoError(
        'siga-contribuinte-nao-abriu',
        `A sessão SIGA não chegou à página de Downloads (${resultado.motivo ?? 'sem progresso'}): ${resultado.trace
          .slice(-8)
          .join(' > ')} | ultimoEstado=${JSON.stringify(resultado.ultimoEstado ?? null)}`,
      )
    }
    return resultado.competencias
  }

  /** Listagem por documento (chaves) quando a exportação XLSX não responder. */
  async function obterItens(input: {
    sessionId: string
    cnpj: string
    modeloSlug: 'nf-e' | 'nfc-e'
    periodo: string
    tipoOperacao: SigaTipoOperacao
  }): Promise<{
    itens: Array<Record<string, unknown>>
    completa: boolean
    falha: string | null
    /** Total informado pelo portal (totalElements), quando presente. */
    total: number | null
  }> {
    const acumulado: Array<Record<string, unknown>> = []
    let total: number | null = null
    const consultar = async (
      pagina: number,
      tamanho: number,
    ): Promise<{
      ok?: boolean
      status?: number
      total?: unknown
      corpo?: unknown
      erro?: string
    }> => {
      try {
        return parseSigaItensResult(
          await deps.sessions.executeInSession(
            input.sessionId,
            scriptItensSiga({
              ...input,
              pagina,
              tamanho,
              token: deps.sessions.authorizationFor?.(input.sessionId) ?? null,
            }),
          ),
        )
      } catch (err) {
        // Navegação/contexto destruído não pode virar "HTTP ?" mudo.
        return { ok: false, erro: err instanceof Error ? err.message : String(err) }
      }
    }

    // Descobre a variante aceita (tamanho de página e base da paginação).
    let variante: { tamanho: number; paginaBase: number } | null = null
    let ultimaFalha = 'sem resposta'
    let renovada = false
    for (const v of VARIANTES_ITENS) {
      let res = await consultar(v.paginaBase, v.tamanho)
      if (res?.status === 401 && !renovada) {
        // Bearer expirou no meio do range: renova UMA vez e repete.
        renovada = true
        await renovarComProva(input.sessionId, input.cnpj)
        res = await consultar(v.paginaBase, v.tamanho)
      } else if (!res?.ok && res?.status === undefined) {
        // Contexto pode ter sido destruído pela navegação: uma retentativa
        // (o token é relido do main dentro de `consultar`).
        await sleep(1_000)
        res = await consultar(v.paginaBase, v.tamanho)
      }
      if (!res?.ok) {
        ultimaFalha = res?.status ? `HTTP ${res.status}` : (res?.erro ?? 'sem resposta')
        // Auth/rate limit/indisponibilidade: outras variantes só pioram.
        if (res?.status === 401 || res?.status === 429 || res?.status === 503) break
        continue
      }
      variante = { tamanho: v.tamanho, paginaBase: v.paginaBase }
      if (typeof res.total === 'number') total = res.total
      const itens = maiorListaDeObjetos(res.corpo)
      acumulado.push(...itens)
      if (itens.length < v.tamanho) return { itens: acumulado, completa: true, falha: null, total }
      break
    }
    if (!variante) return { itens: [], completa: false, falha: ultimaFalha, total }

    for (let n = 1; n < maxPaginasItens; n += 1) {
      let res = await consultar(variante.paginaBase + n, variante.tamanho)
      if (res?.status === 401 && !renovada) {
        renovada = true
        await renovarComProva(input.sessionId, input.cnpj)
        res = await consultar(variante.paginaBase + n, variante.tamanho)
      }
      if (!res?.ok) {
        // Página N falhou: preserva o parcial e informa o motivo.
        return {
          itens: acumulado,
          completa: false,
          falha: res?.status ? `HTTP ${res.status}` : (res?.erro ?? 'sem resposta'),
          total,
        }
      }
      if (typeof res.total === 'number') total = res.total
      const itens = maiorListaDeObjetos(res.corpo)
      acumulado.push(...itens)
      if (itens.length < variante.tamanho) break
    }
    return { itens: acumulado, completa: true, falha: null, total }
  }

  async function obterMes(input: {
    sessionId: string
    /** CNPJ da unidade em 14 dígitos: o path da API quebra com pontuação. */
    cnpj: string
    modeloSlug: 'nf-e' | 'nfc-e'
    periodo?: string
    /** Formato pedido ao endpoint de downloads; XLSX é a visão analítica. */
    formato?: 'XLSX' | 'XML'
    /** Direção da consulta: SAIDA (emitidas) ou ENTRADA (destinadas). */
    tipoOperacao?: SigaTipoOperacao
  }): Promise<SigaXlsxArquivo> {
    const { sessionId, cnpj, modeloSlug, periodo } = input
    const formato = input.formato ?? 'XLSX'
    const tipoOperacao = input.tipoOperacao ?? 'SAIDA'
    const datReferencia = periodo ?? mesCorrente(now())
    // Token lido da memória do main no momento de cada chamada: navegação não
    // apaga (o global da página é só fallback do hook).
    const tokenAtual = (): string | null => deps.sessions.authorizationFor?.(sessionId) ?? null
    // Bearer utilizável antes do mês (range longo pode durar mais que o token).
    await garantirToken(sessionId, cnpj)

    // 1) Listagem por documento (JSON): caminho direto e rápido para as chaves.
    //    Só faz sentido no modo XLSX: o pedido de XML é uma exportação
    //    assíncrona de arquivos fiscais.
    let itens: Awaited<ReturnType<typeof obterItens>> | null = null
    if (formato === 'XLSX') {
      itens = await obterItens({
        sessionId,
        cnpj,
        modeloSlug,
        periodo: datReferencia,
        tipoOperacao,
      })
      if (itens.falha === null) {
        // O portal pode dizer que há documentos (totalElements) e a extração não
        // achar chave nenhuma: isso precisa aparecer na auditoria, nunca virar
        // "zero notas" silencioso.
        const aviso =
          itens.itens.length === 0 && (itens.total ?? 0) > 0
            ? `itens-total-${itens.total}-sem-chaves`
            : undefined
        return {
          bytes: Buffer.alloc(0),
          nomeArquivo: `siga-${modeloSlug}-itens-${datReferencia}.json`,
          itens: itens.itens,
          aviso,
        }
      }
    }

    // 2) Exportação XLSX assíncrona (fallback quando a listagem falha).
    try {
      // Snapshot da fila antes de solicitar (para achar a solicitação nova).
      // Falha de lista NUNCA vira snapshot vazio: isso faria uma solicitação
      // antiga (outro mês/visão) ser confundida com a nova.
      let listaAntes: SigaListarResult | null = null
      for (let tentativa = 0; tentativa < 2; tentativa += 1) {
        listaAntes = parseSigaListarResult(
          await deps.sessions.executeInSession(sessionId, scriptListarSiga(tokenAtual())),
        )
        if (listaAntes?.ok !== false) break
        // 401 = token ainda não observado/vencido: re-semeia e tenta de novo.
        if (listaAntes.status === 401 && tentativa === 0) {
          await renovarComProva(sessionId, cnpj)
          continue
        }
        throw new SigaSessaoError(
          'siga-lista-falhou',
          `A fila de downloads do SIGA não respondeu (HTTP ${listaAntes.status ?? '?'}, ${classificarAuth(
            Boolean(listaAntes.comAuth),
            listaAntes.wwwAuth,
          )}).`,
        )
      }
      const alvoCnj = { cnpj, periodo: datReferencia, modeloSlug, tipoOperacao }
      let alvo: SigaSolicitacaoItem | null =
        (listaAntes?.itens ?? []).find(
          (i) =>
            casarSolicitacao(i, alvoCnj) &&
            !solicitacaoExpirada(i) &&
            situacaoSolicitacao(i.status) !== 'erro',
        ) ?? null

      if (!alvo) {
        const solicitar = async (formatoPedido: 'XLSX' | 'XML') =>
          parseSigaSolicitarResult(
            await deps.sessions.executeInSession(
              sessionId,
              scriptSolicitarSiga({
                cnpj,
                modeloSlug,
                periodo: datReferencia,
                formato: formatoPedido,
                tipoOperacao,
                token: tokenAtual(),
              }),
            ),
          )
        let solicitacao = await solicitar(formato)
        // Bearer expirou no meio do range: renova UMA vez e repete o POST.
        if (solicitacao?.status === 401) {
          await renovarComProva(sessionId, cnpj)
          solicitacao = await solicitar(formato)
        }
        // XML pode não ser aceito para a visão/modelo: cai para XLSX na mesma
        // execução (o consumidor detecta o tipo real pelos bytes).
        if (
          formato === 'XML' &&
          !solicitacao?.ok &&
          solicitacao?.status !== 401 &&
          solicitacao?.status !== 409
        ) {
          solicitacao = await solicitar('XLSX')
        }
        // Exportação síncrona: o POST já devolveu o arquivo.
        if (solicitacao?.arquivoBase64) {
          return {
            bytes: Buffer.from(solicitacao.arquivoBase64, 'base64'),
            nomeArquivo: `siga-${modeloSlug}-${datReferencia}.arquivo`,
          }
        }
        if (!solicitacao?.ok && solicitacao?.status !== 409) {
          throw new SigaSessaoError(
            'siga-exportacao-falhou',
            `O SIGA recusou a exportação (HTTP ${solicitacao?.status ?? '?'}, ${classificarAuth(
              Boolean(solicitacao?.comAuth),
              solicitacao?.wwwAuth,
            )}): ${mascararSegredos(String(solicitacao?.body ?? '')).slice(0, 300)}`,
          )
        }
        // 409 = pedido idêntico já existe (execução anterior): procura na
        // fila por até 60 s (a lista pode demorar a refletir o pedido).
        const limiteBusca = Date.now() + Math.min(downloadTimeoutMs, 60_000)
        let ultimaFila: SigaSolicitacaoItem[] = []
        for (;;) {
          const depois = parseSigaListarResult(
            await deps.sessions.executeInSession(sessionId, scriptListarSiga(tokenAtual())),
          )
          ultimaFila = depois.itens
          alvo =
            ultimaFila.find((i) => casarSolicitacao(i, alvoCnj) && !solicitacaoExpirada(i)) ?? null
          if (alvo || Date.now() >= limiteBusca) break
          await sleep(downloadPollMs)
        }
        if (!alvo) {
          // Diagnóstico sem segredo: por que a fila não casou (CNPJ mascarado).
          const amostra = ultimaFila.slice(0, 5).map((i) => {
            const av = avaliarSolicitacao(i, alvoCnj)
            return {
              id: i.id,
              cnpj: `${String(i.cnpj ?? '').slice(0, 8)}/${String(i.cnpj ?? '').length}`,
              status: i.status,
              ref: String(i.filtro?.['dat-referencia'] ?? ''),
              exp: i.expiracao ? String(i.expiracao).slice(0, 19) : null,
              desc: String(i.descricao ?? '').slice(0, 70),
              casa: av.casa,
              cnpjOk: av.cnpjOk,
              periodoOk: av.periodoOk,
              modeloItem: av.modeloItem,
              refDig: av.refDig,
              alvoDig: av.alvoDig,
              expirada: solicitacaoExpirada(i),
            }
          })
          throw new SigaSessaoError(
            'siga-solicitacao-duplicada',
            `O SIGA informou que a solicitação já existe, mas ela não apareceu na fila (alvo ${cnpj.slice(0, 8)} ${datReferencia} ${modeloSlug}; fila ${ultimaFila.length}: ${JSON.stringify(amostra)}).`,
          )
        }
      }

      let alvoAtual: SigaSolicitacaoItem = alvo
      const limite = Date.now() + downloadTimeoutMs
      let renovada = false
      for (;;) {
        const situacao = situacaoSolicitacao(alvoAtual.status)
        if (situacao === 'pronta') {
          const baixado = parseSigaBaixarResult(
            await deps.sessions.executeInSession(
              sessionId,
              scriptBaixarSiga(String(alvoAtual.id), tokenAtual()),
            ),
          )
          if (baixado?.base64) {
            const sufixo = periodo ? `-${periodo}` : ''
            const original = alvoAtual.nomeArquivo || `siga-${modeloSlug}-download.arquivo`
            const ponto = original.lastIndexOf('.')
            const nomeArquivo =
              ponto > 0
                ? `${original.slice(0, ponto)}${sufixo}${original.slice(ponto)}`
                : `${original}${sufixo}`
            return {
              bytes: Buffer.from(baixado.base64, 'base64'),
              nomeArquivo,
            }
          }
        } else if (situacao === 'erro') {
          throw new SigaSessaoError(
            'siga-solicitacao-falhou',
            `A solicitação do SIGA terminou em "${alvoAtual.status}".`,
          )
        }
        if (Date.now() >= limite) {
          throw new SigaSessaoError(
            'siga-download-timeout',
            `Tempo esgotado aguardando o SIGA gerar o arquivo XLSX (solicitação #${alvoAtual.id}, status ${alvoAtual.status}).`,
          )
        }
        await sleep(downloadPollMs)
        const atualizada = parseSigaListarResult(
          await deps.sessions.executeInSession(sessionId, scriptListarSiga(tokenAtual())),
        )
        if (atualizada?.ok === false) {
          if (atualizada.status === 401 && !renovada) {
            renovada = true
            await renovarComProva(sessionId, cnpj)
          }
          continue
        }
        const atual = atualizada.itens.find((i) => String(i.id) === String(alvoAtual.id))
        if (!atual) {
          throw new SigaSessaoError(
            'siga-solicitacao-sumiu',
            'A solicitação do SIGA desapareceu da fila (expirada ou cancelada).',
          )
        }
        alvoAtual = atual
      }
    } catch (err) {
      // A exportação pode não existir para o modelo/visão: preserva o parcial
      // da listagem (se houver) ou compõe as duas causas.
      const original = err instanceof Error ? err.message : String(err)
      if (itens && itens.itens.length > 0) {
        return {
          bytes: Buffer.alloc(0),
          nomeArquivo: `siga-${modeloSlug}-itens-${datReferencia}.json`,
          itens: itens.itens,
          aviso: `itens-parcial (${itens.falha})`,
        }
      }
      throw new SigaSessaoError(
        'siga-exportacao-e-itens-falharam',
        `${original}${itens ? ` Listagem por documento: ${itens.falha}.` : ''}`,
      )
    }
  }

  // Sessões mantidas abertas entre meses (uma por empresa) quando o chamador
  // pede `manterAberta`; o runner encerra com `encerrar(companyId)`.
  const sessoesMantidas = new Map<string, { sessionId: string; reused: boolean }>()

  const fecharSessao = (
    companyId: string,
    sessao: { sessionId: string; reused: boolean },
  ): void => {
    sessoesMantidas.delete(companyId)
    if (sessao.reused) return
    try {
      deps.sessions.close?.(sessao.sessionId)
    } catch {
      /* já encerrada */
    }
  }

  return {
    async obter({
      companyId,
      cnpj,
      modelo,
      periodoIni,
      periodoFim,
      manterAberta,
      formatoArquivo,
      tipoOperacao,
    }): Promise<SigaXlsxArquivo[]> {
      const certificateId = deps.resolveCertificateId(companyId)
      if (!certificateId) {
        throw new SigaSessaoError(
          'siga-certificado-ausente',
          'Empresa sem e-CNPJ vinculado válido para abrir a sessão SIGA.',
        )
      }
      // A rota da SPA (/ui/contribuinte/:cnpj) e a API
      // (/api/v1/unidades/{cnpj}/...) exigem os 14 dígitos crus: com pontuação
      // a barra quebra o path e a SPA cai em "Página não encontrada!" ou o SIGA
      // responde "No static resource .../unidades/54.509.552/0001-59/...".
      const cnpjFormatado = formatDocument(cnpj)
      const cnpjDigitos = cnpj.replace(/\D/g, '')
      const modeloSlug = sigaModeloSlug(modelo)
      const manter = manterAberta === true

      let ultimoErro: unknown = null
      for (let tentativa = 1; tentativa <= TENTATIVAS_SESSAO; tentativa += 1) {
        let sessao = manter ? sessoesMantidas.get(companyId) : undefined
        const veioDoCache = Boolean(sessao)
        if (!sessao) {
          sessao = await deps.sessions.open({
            serviceId,
            clientId: companyId,
            certificateId,
            authMethod: 'certificate',
            forceNew: true,
            background: true,
            // Captura o Bearer no nível de rede do main (imune à corrida do
            // bootstrap Angular) além do hook de página como fallback.
            captureAuthorization: true,
            // Captura o Bearer que a SPA envia em /api/v1 (sem isso o fetch
            // intra-página responde 401, como visto no log de 17/dez).
            injectScripts: [SIGA_TOKEN_HOOK_SCRIPT],
          })
          if (manter) sessoesMantidas.set(companyId, sessao)
        }
        try {
          await esperarAutenticada(sessao.sessionId, cnpjDigitos)
          const competencias = await garantirContribuinte(
            sessao.sessionId,
            cnpjFormatado,
            cnpjDigitos,
          )
          // Período aberto (só inicio): completa o fim com a competência mais
          // recente que a própria página conhece. Sem descoberta, mês corrente.
          const fimDescoberto = !periodoFim && periodoIni ? competencias[0] : undefined
          const meses = mesesDoPeriodo(periodoIni, periodoFim ?? fimDescoberto, maxMeses)
          const periodos: Array<string | undefined> = meses.length > 0 ? meses : [undefined]
          const arquivos: SigaXlsxArquivo[] = []
          for (const periodo of periodos) {
            arquivos.push(
              await obterMes({
                sessionId: sessao.sessionId,
                cnpj: cnpjDigitos,
                modeloSlug,
                periodo,
                formato: formatoArquivo,
                tipoOperacao,
              }),
            )
          }
          return arquivos
        } catch (err) {
          ultimoErro = err
          // Sessão de cache contaminada: descarta antes de retentar com nova.
          if (veioDoCache) fecharSessao(companyId, sessao)
          // Auto-recuperação limitada: erro transitório reabre a sessão UMA
          // vez. Sessão reusada e erro determinístico sobem na hora.
          if (sessao.reused || tentativa >= TENTATIVAS_SESSAO || !erroTransitorioSiga(err)) {
            throw err
          }
        } finally {
          if (!manter) fecharSessao(companyId, sessao)
        }
      }
      throw ultimoErro instanceof Error
        ? ultimoErro
        : new SigaSessaoError('siga-falhou', String(ultimoErro))
    },
    async encerrar(companyId: string): Promise<void> {
      const sessao = sessoesMantidas.get(companyId)
      if (sessao) fecharSessao(companyId, sessao)
    },
  }
}
