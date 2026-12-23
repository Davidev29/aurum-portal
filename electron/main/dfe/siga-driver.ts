/**
 * Camada adaptativa de condução do SIGA/SEFAZ-CE.
 *
 * Em vez de uma sequência fixa de seletores, o driver fecha um ciclo:
 *
 *   PERCEBER  -> estado estruturado da página (localização, bloqueios,
 *                contribuintes, competências, menus)
 *   DECIDIR   -> política pura (estado + alvo) para UMA ação conservadora
 *   AGIR      -> script idempotente (clique agendado quando pode navegar)
 *   VERIFICAR -> re-percebe o estado antes da próxima decisão
 *
 * Guardrails: nunca resolve captcha, nunca paga DAE, nunca aceita termo,
 * nunca revela a janela, desiste no teto de tempo/ações e devolve um traço de
 * diagnóstico com fases e ações (nunca token, cookie ou URL com query).
 */

export type SigaFase =
  'sso' | 'broker' | 'callback' | 'selecao' | 'contribuinte' | 'downloads' | 'desconhecida'

export interface SigaBloqueio {
  tipo: 'dialogo' | 'termo' | 'captcha' | 'sessao-expirada'
  texto: string
  botoes: string[]
}

export interface SigaEstadoPagina {
  host: string
  path: string
  fase: SigaFase
  bloqueios: SigaBloqueio[]
  botoesCertificado: boolean
  contribuintes: string[]
  competencias: string[]
  /** CNPJ (14 dígitos) da unidade atual, quando a rota é /ui/contribuinte/... */
  cnpjAtual: string | null
  menus: string[]
}

export type SigaAcao =
  | { tipo: 'clicar-certificado' }
  | { tipo: 'dispensar-aviso'; botao: string }
  | { tipo: 'selecionar-contribuinte'; cnpj: string }
  | { tipo: 'abrir-downloads'; cnpj: string }
  | { tipo: 'aguardar'; motivo: string }
  | { tipo: 'pronto' }
  | { tipo: 'desistir'; motivo: string }

export interface SigaPlanoInput {
  cnpjFormatado: string
  cnpjDigitos: string
  /** Onde parar: só entrar, ou já abrir a página de Downloads (fila). */
  alvo: 'selecao' | 'downloads'
  /** Ações já executadas nesta condução (para desistir sem progresso). */
  tentativas: number
}

/**
 * Rótulos que a automação pode clicar sozinha em um aviso. `Sim`, `Aceitar`,
 * `Concordar`, `Prosseguir` e `Confirmar` ficam de fora de propósito: podem
 * consumar um ato jurídico ou destrutivo.
 */
const BOTOES_SEGUROS = /^(ok|entendi|ci[êe]ncia|fechar|continuar)$/i

/** Textos de diálogo que exigem decisão humana (nunca clicar no afirmativo). */
const DIALOGO_PERIGOSO =
  /(excluir|remover|apagar|cancelar|desistir|encerrar|sair|pagar|dae|guia|transmitir|assinar|enviar|salvar|substituir|baixar|download|confirmar|sobrescrever)/i

/** Botões neutros aceitáveis quando o diálogo é perigoso. */
const BOTOES_NEUTROS = /^(fechar|cancelar|voltar)$/i

export function escolherBotaoSeguro(botoes: string[], textoDialogo = ''): string | null {
  const limpos = botoes.map((b) => b.trim()).filter(Boolean)
  if (DIALOGO_PERIGOSO.test(textoDialogo)) {
    return limpos.find((b) => BOTOES_NEUTROS.test(b)) ?? null
  }
  return limpos.find((b) => BOTOES_SEGUROS.test(b)) ?? null
}

function classificarBloqueio(texto: string, botoes: string[]): SigaBloqueio {
  const t = semAcento(texto)
  const tipo: SigaBloqueio['tipo'] = /captcha|nao sou um robo|verificacao de seguranca/.test(t)
    ? 'captcha'
    : /termo|aceite|condicoes de uso/.test(t)
      ? 'termo'
      : /sessao expirada|expirad|reautentic/.test(t)
        ? 'sessao-expirada'
        : 'dialogo'
  return { tipo, texto: texto.slice(0, 200), botoes }
}

function faseSiga(host: string, path: string, temCallback: boolean): SigaFase {
  const h = host.toLowerCase()
  const p = path.toLowerCase()
  if (h.includes('sso.sefaz.ce.gov.br')) {
    return p.includes('/broker/certificado-digital') ? 'broker' : 'sso'
  }
  if (h.includes('cert-sso.sefaz.ce.gov.br')) return 'sso'
  if (h.includes('siga.sefaz.ce.gov.br') || h === '') {
    if (p.includes('selecao-contribuinte')) return 'selecao'
    if (p.includes('/ui/contribuinte/')) {
      return p.includes('downloads-assincronos') ? 'downloads' : 'contribuinte'
    }
    if (temCallback) return 'callback'
  }
  return 'desconhecida'
}

/** Normaliza o retorno bruto do script de percepção (nunca confia no shape). */
export function interpretarEstadoSiga(raw: unknown): SigaEstadoPagina {
  const r = (raw ?? {}) as Record<string, unknown>
  const host = String(r.host ?? '')
  const path = String(r.path ?? '')
  const bloqueios: SigaBloqueio[] = Array.isArray(r.dialogs)
    ? r.dialogs
        .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object')
        .map((d) =>
          classificarBloqueio(
            String(d.texto ?? ''),
            Array.isArray(d.botoes) ? d.botoes.map(String).slice(0, 10) : [],
          ),
        )
        .filter((b) => b.botoes.length > 0)
    : []
  const textos = Array.isArray(r.textos) ? r.textos.map(String) : []
  const depoisDoContribuinte = path.split('/ui/contribuinte/')[1] ?? ''
  const cnpjAtual =
    (depoisDoContribuinte.match(/^[\d./-]+/) ?? [''])[0].replace(/\D/g, '').slice(0, 14) || null
  return {
    host,
    path,
    fase: faseSiga(host, path, r.temCallback === true || r.temState === true),
    bloqueios,
    botoesCertificado: r.botoesCertificado === true,
    contribuintes: Array.isArray(r.contribuintes) ? r.contribuintes.map(String).slice(0, 20) : [],
    competencias: extrairCompetencias(textos),
    cnpjAtual: cnpjAtual && cnpjAtual.length === 14 ? cnpjAtual : null,
    menus: Array.isArray(r.menus) ? r.menus.map(String).slice(0, 30) : [],
  }
}

const MESES_NOME: Record<string, number> = {
  janeiro: 1,
  jan: 1,
  fevereiro: 2,
  fev: 2,
  marco: 3,
  mar: 3,
  abril: 4,
  abr: 4,
  maio: 5,
  mai: 5,
  junho: 6,
  jun: 6,
  julho: 7,
  jul: 7,
  agosto: 8,
  ago: 8,
  setembro: 9,
  set: 9,
  outubro: 10,
  out: 10,
  novembro: 11,
  nov: 11,
  dezembro: 12,
  dez: 12,
}

function semAcento(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

/**
 * Competências (AAAA-MM) citadas em textos da página: `2026-01`, `01/2026`,
 * `Janeiro de 2026`, `jan/26`. É só uma DICA da UI: nunca limita o período
 * pedido. Datas completas (`dd/mm/aaaa`) e mês sem ano são descartados.
 */
export function extrairCompetencias(textos: string[]): string[] {
  const encontradas = new Set<string>()
  for (const bruto of textos) {
    const original = String(bruto ?? '')
    if (!original || /\d{2}\/\d{2}\/\d{4}/.test(original)) continue
    const texto = semAcento(original)
    for (const m of texto.matchAll(/(20\d{2})[^\d]?(0[1-9]|1[0-2])(?!\d)/g)) {
      encontradas.add(`${m[1]}-${m[2]}`)
    }
    for (const m of texto.matchAll(/(0[1-9]|1[0-2])[^\d](20\d{2})/g)) {
      encontradas.add(`${m[2]}-${m[1]}`)
    }
    for (const [nome, mes] of Object.entries(MESES_NOME)) {
      const re = new RegExp(`\\b${nome}\\b[^0-9]{0,12}(20\\d{2}|\\d{2})(?!\\d)`)
      const m = texto.match(re)
      if (!m) continue
      const anoBruto = m[1]!
      const ano = anoBruto.length === 2 ? 2000 + Number(anoBruto) : Number(anoBruto)
      encontradas.add(`${ano}-${String(mes).padStart(2, '0')}`)
    }
  }
  return [...encontradas].sort().reverse()
}

/**
 * CNPJ alvo presente no texto de uma linha? Tokeniza números como o script de
 * clique (`\d[\d./-]*\d`): uma linha com CNPJ + CGF/data não invalida o match.
 * Fallback: o alvo como sequência contígua em qualquer posição dos dígitos.
 */
function contemCnpjAlvo(texto: string, alvo: string): boolean {
  if (!alvo) return true
  const tokens = texto.match(/\d[\d./-]*\d/g) ?? []
  if (tokens.some((t) => t.replace(/\D/g, '') === alvo)) return true
  return texto.replace(/\D/g, '').includes(alvo)
}

/** A lista de contribuintes contém o CNPJ alvo? */
function contemAlvoNaLista(estado: SigaEstadoPagina, cnpjDigitos: string): boolean {
  if (!cnpjDigitos) return true
  return estado.contribuintes.some((c) => contemCnpjAlvo(c, cnpjDigitos))
}

/** Política pura: estado da página + alvo -> UMA ação conservadora. */
export function planejarAcaoSiga(estado: SigaEstadoPagina, input: SigaPlanoInput): SigaAcao {
  // Bloqueios primeiro: podem impedir qualquer navegação.
  for (const bloqueio of estado.bloqueios) {
    if (bloqueio.tipo !== 'dialogo') {
      return { tipo: 'desistir', motivo: `bloqueio ${bloqueio.tipo} exige humano` }
    }
    const botao = escolherBotaoSeguro(bloqueio.botoes, bloqueio.texto)
    if (botao) return { tipo: 'dispensar-aviso', botao }
    return { tipo: 'desistir', motivo: 'diálogo exige decisão humana' }
  }

  const naEmpresa = estado.cnpjAtual === input.cnpjDigitos

  if (estado.fase === 'sso' && estado.botoesCertificado) return { tipo: 'clicar-certificado' }
  if (estado.fase === 'selecao') {
    // Lista vazia ainda pode estar carregando: espera. Quem conclui "não é
    // contribuinte" é o ciclo fechado, depois de uma janela estável sem itens.
    if (estado.contribuintes.length === 0) return { tipo: 'aguardar', motivo: 'selecao-vazia' }
    // Lista com itens, mas sem o CNPJ alvo: causa distinta (lista-sem-alvo),
    // nunca "selecionar" e nunca navegar para uma unidade que não existe.
    if (!contemAlvoNaLista(estado, input.cnpjDigitos)) {
      return { tipo: 'aguardar', motivo: 'lista-sem-alvo' }
    }
    return { tipo: 'selecionar-contribuinte', cnpj: input.cnpjFormatado }
  }
  if (naEmpresa) {
    if (input.alvo === 'selecao') return { tipo: 'pronto' }
    if (estado.fase === 'downloads') return { tipo: 'pronto' }
    return { tipo: 'abrir-downloads', cnpj: input.cnpjFormatado }
  }
  if (estado.fase === 'broker' || estado.fase === 'callback') {
    return { tipo: 'aguardar', motivo: estado.fase }
  }
  if (input.tentativas >= 40) return { tipo: 'desistir', motivo: 'sem progresso no portal' }
  return { tipo: 'aguardar', motivo: `fase ${estado.fase}` }
}

/**
 * Percepção da página: devolve só o necessário para decidir. Textos são
 * limitados e nenhum cookie/token/query sai daqui.
 */
export const SIGA_PERCEBER_SCRIPT = String.raw`(() => {
  const visivel = (el) => {
    try {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    } catch { return false; }
  };
  const texto = (el) => ((el && (el.textContent || el.value)) || '').replace(/\s+/g, ' ').trim();
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], .p-dialog, .p-confirm-dialog, .modal, .swal2-container, .ui-dialog, .p-component-overlay'))
    .filter(visivel)
    .map((el) => ({
      texto: texto(el).slice(0, 200),
      botoes: Array.from(el.querySelectorAll('button, a[role="button"], .p-button, input[type="button"], input[type="submit"]'))
        .filter(visivel)
        .map(texto)
        .filter(Boolean)
        .slice(0, 10),
    }))
    .filter((d) => d.botoes.length > 0);
  const VINCULAR = /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{14}/;
  const contribuintes = [];
  for (const el of document.querySelectorAll('a, button, tr, li, .p-menuitem-link')) {
    if (!visivel(el)) continue;
    // Linha de tabela (PrimeNG): o texto da linha é a concatenação das células.
    let t = '';
    if (el.tagName === 'TR') {
      t = Array.from(el.querySelectorAll('td, th')).map((c) => texto(c)).filter(Boolean).join(' ');
    } else {
      t = texto(el);
    }
    if (!t || !VINCULAR.test(t) || contribuintes.includes(t)) continue;
    contribuintes.push(t.slice(0, 160));
    if (contribuintes.length >= 20) break;
  }
  const textos = [];
  const alvos = document.querySelectorAll('option, label, th, td, .p-dropdown-label, .p-select-label, [role="option"], button, h1, h2, h3, span');
  for (const el of alvos) {
    if (textos.length >= 300) break;
    if (!visivel(el)) continue;
    const t = texto(el);
    if (t && t.length <= 80) textos.push(t);
  }
  const menus = Array.from(document.querySelectorAll('.p-menuitem-text, nav a, [role="menuitem"]'))
    .filter(visivel)
    .map(texto)
    .filter(Boolean)
    .slice(0, 30);
  return {
    host: location.hostname || '',
    path: location.pathname || '',
    temCallback: /[?&]code=/.test(location.search || ''),
    temState: /state=/.test(location.hash || ''),
    botoesCertificado: Boolean(document.getElementById('social-certificado-digital')),
    dialogs,
    contribuintes,
    textos,
    menus,
  };
})()`

/** Script de UMA ação. Vazio para ações de espera/fim. */
export function scriptAcaoSiga(acao: SigaAcao, cnpjDigitos: string): string | null {
  switch (acao.tipo) {
    case 'clicar-certificado':
      return String.raw`(() => {
  const button = document.getElementById('social-certificado-digital');
  if (!button) return 'sem-botao';
  if (window.__pvSigaCertClicked) return 'ja-clicado';
  window.__pvSigaCertClicked = true;
  try { button.click(); return 'clicado'; } catch { return 'falha'; }
})()`
    case 'dispensar-aviso':
      return `(() => {
  const desejado = ${JSON.stringify(acao.botao)};
  const PERIGOSO = ${DIALOGO_PERIGOSO.toString()};
  const SEGUROS = ${BOTOES_SEGUROS.toString()};
  const NEUTROS = ${BOTOES_NEUTROS.toString()};
  const visivel = (el) => {
    try {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch { return false; }
  };
  const podeClicar = (el) => {
    try {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const topo = document.elementFromPoint ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      return !topo || topo === el || el.contains(topo);
    } catch { return false; }
  };
  const dialogo = Array.from(document.querySelectorAll('[role="dialog"], .p-dialog, .p-confirm-dialog, .modal, .swal2-container, .ui-dialog'))
    .filter(visivel)
    .find((el) => {
      const botoes = Array.from(el.querySelectorAll('button, a[role="button"], .p-button, input[type="button"], input[type="submit"]'));
      return botoes.some((b) => visivel(b) && ((b.textContent || b.value || '') + '').trim().toLowerCase() === desejado.toLowerCase());
    });
  if (!dialogo) return 'sem-dialogo';
  const textoDialogo = (dialogo.textContent || '');
  const perigoso = PERIGOSO.test(textoDialogo);
  const botao = Array.from(dialogo.querySelectorAll('button, a[role="button"], .p-button, input[type="button"], input[type="submit"]'))
    .filter(visivel)
    .find((el) => {
      const rotulo = ((el.textContent || el.value || '') + '').trim();
      if (rotulo.toLowerCase() !== desejado.toLowerCase()) return false;
      return perigoso ? NEUTROS.test(rotulo) : SEGUROS.test(rotulo);
    });
  if (!botao) return 'botao-recusado';
  if (!podeClicar(botao)) return 'nao-clicavel';
  setTimeout(() => { try { botao.click(); } catch {} }, 50);
  return 'agendado';
})()`
    case 'selecionar-contribuinte':
      return `(() => {
  const digitos = ${JSON.stringify(cnpjDigitos)};
  const visivel = (el) => {
    try { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; } catch { return false; }
  };
  const descrever = (el) => {
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
      : '';
    return (el.tagName || '?').toLowerCase() + cls;
  };
  const casa = (el) => {
    const numeros = ((el.textContent || '') + '').match(/\\d[\\d./-]*\\d/g) || [];
    return numeros.map((n) => n.replace(/\\D/g, '')).some((n) => n.length === 14 && n === digitos);
  };
  // Só a linha MAIS EXTERNA de cada árvore casa (tr, não tr + âncora interna).
  const brutas = Array.from(document.querySelectorAll('a, button, tr, li, .p-menuitem-link'))
    .filter(visivel)
    .filter(casa);
  const candidatas = brutas.filter((el) => !brutas.some((outro) => outro !== el && outro.contains(el)));
  if (candidatas.length !== 1) return 'sem-alvo';
  const linha = candidatas[0];
  // 1) Âncora com href: navega pela URL real da linha, sem depender de handler.
  const ancora = linha.matches('a[href]') ? linha : linha.querySelector('a[href]');
  const href = ancora && ancora.getAttribute('href');
  if (href && !/^(?:javascript:|#)/i.test(href)) {
    try { location.assign(href); return 'navegou-href'; } catch {}
  }
  // 2) Elemento mais interno interativo; sem ele, a própria linha.
  const alvo = linha.querySelector('a, button, [role=button], .p-button, .p-row-toggler, input') || linha;
  const r = alvo.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const topo = (() => { try { return document.elementFromPoint ? document.elementFromPoint(x, y) : null; } catch { return null; } })();
  if (topo && topo !== alvo && !alvo.contains(topo)) return 'interceptado:' + descrever(topo);
  // 3) Sequência completa de ponteiro: Angular/PrimeNG observam mais que click().
  const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };
  for (const tipo of ['pointerover', 'pointerenter', 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    try {
      const Ev = tipo.indexOf('pointer') === 0 && window.PointerEvent ? window.PointerEvent : window.MouseEvent;
      alvo.dispatchEvent(new Ev(tipo, opts));
    } catch {}
  }
  return 'clicado:' + descrever(alvo);
})()`
    case 'abrir-downloads':
      return `(() => {
  location.assign('/ui/contribuinte/' + ${JSON.stringify(acao.cnpj)} + '/downloads-assincronos');
  return 'navegando';
})()`
    default:
      return null
  }
}

export interface SigaDriverDeps {
  execute: (script: string, timeoutMs?: number) => Promise<unknown>
  sleep?: (ms: number) => Promise<void>
  agora?: () => number
  timeoutMs?: number
  pollMs?: number
  maxAcoes?: number
  /**
   * Janela estável com a seleção de contribuintes VAZIA para concluir que o
   * certificado não representa nenhum contribuinte no SIGA (default 15 s).
   */
  semContribuinteMs?: number
  /** Recebe o traço a cada passo (log/auditoria do chamador). */
  onPasso?: (passo: { fase: SigaFase; acao: SigaAcao['tipo']; motivo?: string }) => void
}

export interface SigaDriverInput {
  cnpjFormatado: string
  cnpjDigitos: string
  alvo: 'selecao' | 'downloads'
}

export interface SigaDriverResultado {
  ok: boolean
  fase: SigaFase
  competencias: string[]
  trace: string[]
  motivo?: string
  /**
   * Veredito determinístico: a seleção de contribuintes ficou vazia e estável.
   * Não é falha de rede/sessão; o chamador deve encerrar a empresa e seguir.
   */
  semContribuinte?: boolean
  /**
   * Evidência do veredito "não é contribuinte": causa, contagem da lista,
   * URL da página e uma amostra sanitizada (nunca cookie/token/URL com query).
   */
  evidencia?: SigaEvidencia
}

export interface SigaEvidencia {
  tipo: 'lista-vazia' | 'lista-sem-alvo' | 'clique-nao-navegou' | 'api-falhou'
  contagem: number
  url: string | null
  amostra: string | null
}

const sleepPadraoDriver = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Conduz a sessão até o alvo. Cada ação é seguida de nova percepção; falha de
 * execução (navegação destrói o contexto) não aborta, só re-percebe.
 */
export async function conduzirSiga(
  deps: SigaDriverDeps,
  input: SigaDriverInput,
): Promise<SigaDriverResultado> {
  const agora = deps.agora ?? (() => Date.now())
  const sleep = deps.sleep ?? sleepPadraoDriver
  const timeoutMs = deps.timeoutMs ?? 90_000
  const pollMs = deps.pollMs ?? 1_000
  const maxAcoes = deps.maxAcoes ?? 40
  const semContribuinteMs = deps.semContribuinteMs ?? 15_000
  const limite = agora() + timeoutMs
  const trace: string[] = []
  let competencias: string[] = []
  let acoes = 0
  // Início da janela em que a seleção de contribuintes está vazia. Só vira
  // veredito depois de estável: página recém-carregada pode preencher a lista.
  let selecaoVaziaDesde: number | null = null
  // Tentativas de entrar pela seleção sem alcançar a empresa: a lista pode ter
  // itens e mesmo assim não oferecer este contribuinte. Depois de 3, encerra.
  let tentativasSelecao = 0
  // Conferências da lista sem o CNPJ alvo (causa lista-sem-alvo).
  let listaSemAlvo = 0

  const perceber = async (): Promise<SigaEstadoPagina> => {
    try {
      const estado = interpretarEstadoSiga(await deps.execute(SIGA_PERCEBER_SCRIPT, 10_000))
      if (estado.competencias.length > 0) {
        competencias = [...new Set([...competencias, ...estado.competencias])].sort().reverse()
      }
      return estado
    } catch {
      return interpretarEstadoSiga(null)
    }
  }

  let estado = await perceber()
  for (;;) {
    const acao = planejarAcaoSiga(estado, { ...input, tentativas: acoes })
    trace.push(`${estado.fase}:${acao.tipo}`)
    deps.onPasso?.({
      fase: estado.fase,
      acao: acao.tipo,
      motivo: acao.tipo === 'aguardar' || acao.tipo === 'desistir' ? acao.motivo : undefined,
    })
    if (acao.tipo === 'pronto') return { ok: true, fase: estado.fase, competencias, trace }
    if (acao.tipo === 'desistir') {
      return { ok: false, fase: estado.fase, competencias, trace, motivo: acao.motivo }
    }
    // Causas distintas do veredito "não é contribuinte": a lista vazia
    // estável, a lista sem o CNPJ alvo e a seleção que nunca navega.
    if (estado.fase === 'selecao') {
      if (estado.contribuintes.length === 0) {
        if (selecaoVaziaDesde === null) {
          selecaoVaziaDesde = agora()
        } else if (agora() - selecaoVaziaDesde >= semContribuinteMs) {
          return {
            ok: false,
            fase: estado.fase,
            competencias,
            trace,
            motivo: 'nao-contribuinte',
            semContribuinte: true,
            evidencia: {
              tipo: 'lista-vazia',
              contagem: estado.contribuintes.length,
              url: estado.path,
              amostra: null,
            },
          }
        }
      } else if (!contemAlvoNaLista(estado, input.cnpjDigitos)) {
        listaSemAlvo += 1
        if (listaSemAlvo >= 3) {
          return {
            ok: false,
            fase: estado.fase,
            competencias,
            trace,
            motivo: 'nao-contribuinte',
            semContribuinte: true,
            evidencia: {
              tipo: 'lista-sem-alvo',
              contagem: estado.contribuintes.length,
              url: estado.path,
              amostra: estado.contribuintes[0] ?? null,
            },
          }
        }
      } else {
        listaSemAlvo = 0
      }
    }
    if (estado.fase !== 'selecao') tentativasSelecao = 0
    if (acao.tipo === 'selecionar-contribuinte') {
      if (tentativasSelecao >= 3) {
        return {
          ok: false,
          fase: estado.fase,
          competencias,
          trace,
          motivo: 'nao-contribuinte',
          semContribuinte: true,
          evidencia: {
            tipo: 'clique-nao-navegou',
            contagem: estado.contribuintes.length,
            url: estado.path,
            amostra: estado.contribuintes[0] ?? null,
          },
        }
      }
      tentativasSelecao += 1
    }
    if (acao.tipo !== 'aguardar') {
      const script = scriptAcaoSiga(acao, input.cnpjDigitos)
      if (script) {
        try {
          const res = await deps.execute(script, 15_000)
          // Instrumentação: o que o clique da seleção realmente fez
          // (href, clicado:<elemento>, interceptado:<elemento>, sem-alvo).
          if (acao.tipo === 'selecionar-contribuinte') {
            trace.push(`selecao:${String(res).slice(0, 80)}`)
          }
        } catch {
          /* navegação destruiu o contexto: a percepção seguinte decide */
        }
      }
      acoes += 1
      if (acoes > maxAcoes) {
        return { ok: false, fase: estado.fase, competencias, trace, motivo: 'teto de ações' }
      }
    }
    if (agora() >= limite) {
      return { ok: false, fase: estado.fase, competencias, trace, motivo: 'tempo esgotado' }
    }
    await sleep(pollMs)
    estado = await perceber()
  }
}
