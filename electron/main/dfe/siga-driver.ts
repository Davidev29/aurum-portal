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
  | 'sso'
  | 'broker'
  | 'callback'
  | 'selecao'
  | 'contribuinte'
  | 'downloads'
  | 'desconhecida'
  | 'dte-portal'

/**
 * Memória para evitar falso-positivo de "não contribuinte".
 * Armazena por 24h o CNPJ já verificado, permitindo que o operador
 * tente novamente depois sem receber o mesmo erro repetidamente.
 *
 * Em produção esse Map seria inicializado a partir de persistência
 * (banco de dados / localStorage). Aqui fica em memória de process.
 */
export const memoriaNaoContribuinte = new Map<
  string,
  {
    timestamp: number
    motivo: string
    evidencia: any
  }
>()

export function verificarMemoriaEmpresa(cnpjDigitos: string, agoraMs: number) {
  const mem = memoriaNaoContribuinte.get(cnpjDigitos)
  if (!mem) return null
  if (agoraMs - mem.timestamp > TTL_MEMORIA_Nao_CONTRIBUINTE) {
    memoriaNaoContribuinte.delete(cnpjDigitos)
    return null
  }
  return mem
}

export function gravarMemoriaEmpresa(cnpjDigitos: string, motivo: string, evidencia: any) {
  memoriaNaoContribuinte.set(cnpjDigitos, {
    timestamp: Date.now(),
    motivo,
    evidencia,
  })
}

const TTL_MEMORIA_Nao_CONTRIBUINTE = 24 * 60 * 60 * 1000 // 24h

// (função removida - não utilizada)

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
  /** Verdadeiro se a SPA ainda está carregando a lista (spinner/aria-busy). */
  carregando: boolean
  /** Total esperado de contribuintes, quando a paginação/contador o expõe. */
  totalContribuintesEsperado: number | null
  /** Timestamp (ms) da última mudança observada na lista de contribuintes. */
  estavelDesdeMs: number | null
  /** A SPA renderizou "Página não encontrada!" / "Não autorizado!". */
  naoEncontrada: boolean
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
  // Hosts conhecidos que NÃO são o SIGA (portais DTE/SVRS).
  // O driver deve reconhecer e tratar esses casos como "não-SIGA", não como
  // "desconhecido" que gera loop infinito de aguardar.
  if (h.includes('portal-dte.sefaz.ce.gov.br')) return 'dte-portal'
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
    // SPA ainda roteando ou página inicial: trata como SSO para permitir
    // clique no certificado quando o botão existir, em vez de travar em
    // "desconhecida" até o timeout.
    if (p === '' || p === '/' || p === '/ui' || p === '/ui/') return 'sso'
  }
  return 'desconhecida'
}

/** Normaliza o retorno bruto do script de percepção (nunca confia no shape). */
export function interpretarEstadoSiga(raw: unknown): SigaEstadoPagina {
  const r = (raw ?? {}) as Record<string, unknown>
  const host = String(r.host ?? '')
  // Path nunca carrega query/hash para o diagnóstico (sanitização defensiva).
  const path = String(r.path ?? '').split(/[?#]/)[0] ?? ''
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
  // Carregamento: por padrão assume true (fail-safe: não classifica como
  // não-contribuinte enquanto não tivermos certeza de que terminou).
  const carregando = r.carregando === undefined ? true : r.carregando === true
  const totalRaw = r.totalContribuintesEsperado
  const totalContribuintesEsperado =
    typeof totalRaw === 'number' && Number.isFinite(totalRaw) && totalRaw >= 0 ? totalRaw : null
  const estavelRaw = r.estavelDesdeMs
  const estavelDesdeMs =
    typeof estavelRaw === 'number' && Number.isFinite(estavelRaw) && estavelRaw > 0
      ? estavelRaw
      : null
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
    carregando,
    totalContribuintesEsperado,
    estavelDesdeMs,
    naoEncontrada: r.naoEncontrada === true,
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

  // Rota inválida/negada não pode ser confundida com "pronto" só porque o
  // pathname parece o de Downloads (ex.: /ui/contribuinte/<cnpj formatado>/...).
  if (estado.naoEncontrada) return { tipo: 'desistir', motivo: 'pagina-nao-encontrada' }
  // Portal DTE (distribuição CT-e/MDF-e/NF-e) não é o SIGA: nunca agir nele,
  // mesmo que o pathname contenha algo parecido com /ui/contribuinte/.
  if (estado.fase === 'dte-portal') return { tipo: 'desistir', motivo: 'portal-nao-siga' }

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
    // A rota Angular é contribuinte/:cnpj (um segmento, 14 dígitos crus).
    return { tipo: 'abrir-downloads', cnpj: input.cnpjDigitos }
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
  // --- Sinal de fim de renderização da lista de contribuintes (PrimeNG) ---
  const spinners = Array.from(document.querySelectorAll('.p-progress-spinner, .p-datatable-loading, [aria-busy="true"], .p-paginator-loading, .ui-progress-spinner'));
  const carregando = spinners.some((el) => {
    try {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch { return false; }
  });
  // Total esperado via contador/paginação, quando presente.
  let totalContribuintesEsperado = null;
  for (const el of document.querySelectorAll('.p-paginator, .p-datatable, [aria-label*="total"], .p-paginator-current')) {
    const t = (el.textContent || '').replace(/\\s+/g, ' ');
    const m = t.match(/of\\s+(\\d+)/i) || t.match(/de\\s+(\\d+)/i) || t.match(/total[^\\d]*(\\d+)/i);
    if (m) { totalContribuintesEsperado = Number(m[1]); break; }
  }
  // Estabilidade: armazena o último snapshot da lista em window para detectar mudanças.
  const snapshot = contribuintes.join('|');
  const prev = window.__pvSigaListaSnap ?? null;
  const prevTs = window.__pvSigaListaTs ?? 0;
  let estavelDesdeMs = prevTs;
  if (prev !== snapshot) {
    window.__pvSigaListaSnap = snapshot;
    window.__pvSigaListaTs = Date.now();
    estavelDesdeMs = Date.now();
  } else if (!prevTs) {
    window.__pvSigaListaTs = Date.now();
    estavelDesdeMs = Date.now();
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
  // A rota curinga do Angular mantém o pathname inválido na URL e renderiza
  // <app-unauthorized> com "Página não encontrada!" (ou "Não autorizado!").
  const semAcento = (s) => ((s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')).toLowerCase();
  const naoEncontrada = Array.from(document.querySelectorAll('app-unauthorized, .text-5xl, ed-message, .p-message, h1, h2'))
    .some((el) => visivel(el) && /pagina nao encontrada|nao autorizado/.test(semAcento(texto(el))));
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
    carregando,
    totalContribuintesEsperado,
    estavelDesdeMs,
    naoEncontrada,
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
    return ((el && el.tagName) || '?').toLowerCase() + cls;
  };
  const casa = (el) => {
    const numeros = ((el.textContent || '') + '').match(/\\d[\\d./-]*\\d/g) || [];
    return numeros.map((n) => n.replace(/\\D/g, '')).some((n) => n.length === 14 && n === digitos);
  };
  // Só uma URL do próprio SIGA (/ui/...) pode ser seguida. O href da âncora
  // "Pai D'Égua" aponta para o portal DTE (ou ASTRA) e NUNCA deve ser seguido.
  const hrefPermitido = (href) => {
    if (!href || /^(?:javascript:|#|mailto:|tel:)/i.test(String(href).trim())) return null;
    try {
      const u = new URL(href, location.href);
      const h = u.hostname.toLowerCase();
      if (/portal-dte|astra|intranet2/.test(h)) return null;
      if (u.origin !== location.origin && h !== 'siga.sefaz.ce.gov.br') return null;
      if (!u.pathname.startsWith('/ui/')) return null;
      return u.pathname + u.search + u.hash;
    } catch { return null; }
  };
  // Só a linha MAIS EXTERNA de cada árvore casa (tr, não tr + âncora interna).
  const brutas = Array.from(document.querySelectorAll('tr, a, button, li, .p-menuitem-link'))
    .filter(visivel)
    .filter(casa);
  const candidatas = brutas.filter((el) => !brutas.some((outro) => outro !== el && outro.contains(el)));
  if (candidatas.length !== 1) return 'sem-alvo';
  const linha = candidatas[0];
  const tr = linha.tagName === 'TR' ? linha : (linha.closest ? linha.closest('tr') : null);
  let alvo = null;
  if (tr) {
    // 1) Tabela do SIGA: o handler Angular (onItemLineClick) vive no <td>.
    // A última coluna (Pai D'Égua) é TEXT_LINK e ignora o handler; clicamos
    // na célula de dado com o CNPJ (ou na primeira célula sem link externo).
    const tds = Array.from(tr.querySelectorAll('td')).filter(visivel);
    const linkExterno = (el) => Array.from(el.querySelectorAll('a[href]'))
      .some((a) => !hrefPermitido(a.getAttribute('href')));
    alvo = tds.find((td) => casa(td)) || tds.find((td) => !linkExterno(td)) || null;
    if (!alvo) return 'sem-alvo-seguro';
  } else {
    // 2) Fora de tabela: só segue href relativo/same-origin do SIGA.
    const ancora = linha.matches('a[href]') ? linha : linha.querySelector('a[href]');
    const href = ancora ? hrefPermitido(ancora.getAttribute('href')) : null;
    if (href) {
      try { location.assign(href); return 'navegou-href'; } catch {}
    }
    const interno = linha.querySelector('button, [role=button], .p-button, .p-row-toggler, input');
    if (interno && visivel(interno)) {
      alvo = interno;
    } else if (!(linha.matches('a[href]') && !hrefPermitido(linha.getAttribute('href')))) {
      alvo = linha;
    }
  }
  if (!alvo) return 'sem-alvo-seguro';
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
    case 'abrir-downloads': {
      const cnpj = cnpjDigitos.replace(/\D/g, '').slice(0, 14)
      return `(() => {
  const cnpj = ${JSON.stringify(cnpj)};
  const alvo = ${JSON.stringify(`/ui/contribuinte/${cnpj}/downloads-assincronos`)};
  if (!/^\\d{14}$/.test(cnpj)) return 'cnpj-invalido';
  // A rota Angular é contribuinte/:cnpj (um segmento): com pontuação a SPA
  // cai no curinga "Página não encontrada!" e nunca renderiza os Downloads.
  if (location.pathname === alvo) return 'ja-no-alvo';
  location.assign(alvo);
  return 'navegando';
})()`
    }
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
   * certificado não representa nenhum contribuinte no SIGA (default 30 s).
   */
  semContribuinteMs?: number
  /**
   * Override por empresa (company_id → ms). Tem prioridade sobre o global.
   * Permite ajustar empresas sabidamente lentas sem tocar no padrão.
   */
  semContribuinteMsByCompany?: (companyId: string) => number | undefined
  /** Recebe o traço a cada passo (log/auditoria do chamador). */
  onPasso?: (passo: { fase: SigaFase; acao: SigaAcao['tipo']; motivo?: string }) => void
  /** Log estruturado opcional (JSON) para observabilidade barata. */
  log?: (evento: string, payload: Record<string, unknown>) => void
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
  /** Último estado percebido (host/path) para diagnóstico de timeout. */
  ultimoEstado?: { host: string; path: string; carregando: boolean; contribuintes: number }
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
  const timeoutMs = deps.timeoutMs ?? 180_000
  const pollMs = deps.pollMs ?? 1_000
  const maxAcoes = deps.maxAcoes ?? 40
  const semContribuinteMs = Math.max(30_000, deps.semContribuinteMs ?? 30_000)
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
      const estado = interpretarEstadoSiga(await deps.execute(SIGA_PERCEBER_SCRIPT, 15_000))
      if (estado.competencias.length > 0) {
        competencias = [...new Set([...competencias, ...estado.competencias])].sort().reverse()
      }
      return estado
    } catch {
      return interpretarEstadoSiga(null)
    }
  }

  let estado = await perceber()
  let ultimoEstado = {
    host: estado.host,
    path: estado.path,
    carregando: estado.carregando,
    contribuintes: estado.contribuintes.length,
  }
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
      return {
        ok: false,
        fase: estado.fase,
        competencias,
        trace,
        motivo: acao.motivo,
        ultimoEstado,
      }
    }
    // Causas distintas do veredito "não é contribuinte": a lista vazia
    // estável, a lista sem o CNPJ alvo e a seleção que nunca navega.
    if (estado.fase === 'selecao') {
      // Enquanto carregando, NUNCA classifica como não-contribuinte (evita
      // falso-positivo em portal lento / PrimeNG em blocos). A estabilidade
      // é medida pelo timer interno (selecaoVaziaDesde), não pelo contador.
      const carregando = estado.carregando === true
      const listaVaziaCandidata =
        !carregando &&
        estado.contribuintes.length === 0 &&
        (estado.totalContribuintesEsperado === null || estado.totalContribuintesEsperado === 0)
      if (listaVaziaCandidata) {
        if (selecaoVaziaDesde === null) {
          selecaoVaziaDesde = agora()
        } else if (agora() - selecaoVaziaDesde >= semContribuinteMs) {
          deps.log?.('dfe.siga_veredito_sem_contribuinte', {
            tipo: 'lista-vazia',
            contagem: estado.contribuintes.length,
            carregando: estado.carregando,
            esperado: estado.totalContribuintesEsperado,
            estavelHaMs: estado.estavelDesdeMs ? agora() - estado.estavelDesdeMs : null,
            semContribuinteMs,
            duracaoMs: agora() - (limite - timeoutMs),
            url: estado.path,
          })
          // Memorizar que esta empresa é não-contribuinte (para 24h)
          const cnpjParaMemorizar = input?.cnpjDigitos ?? ''
          gravarMemoriaEmpresa(input.cnpjDigitos, 'lista-vazia', {
            cnpjDigitos: cnpjParaMemorizar,
            url: estado.path,
            contagem: estado.contribuintes.length,
          })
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
            ultimoEstado,
          }
        }
      } else if (estado.carregando) {
        // Aguarda o fim da renderização; não consome conferência.
        selecaoVaziaDesde = null
      } else if (
        !estado.carregando &&
        estado.contribuintes.length > 0 &&
        !contemAlvoNaLista(estado, input.cnpjDigitos)
      ) {
        // Lista estável e sem o CNPJ alvo: conta conferência.
        listaSemAlvo += 1
        if (listaSemAlvo >= 3) {
          deps.log?.('dfe.siga_veredito_sem_contribuinte', {
            tipo: 'lista-sem-alvo',
            contagem: estado.contribuintes.length,
            carregando: estado.carregando,
            esperado: estado.totalContribuintesEsperado,
            estavelHaMs: estado.estavelDesdeMs ? agora() - estado.estavelDesdeMs : null,
            semContribuinteMs,
            duracaoMs: agora() - (limite - timeoutMs),
            url: estado.path,
          })
          // Memorizar que esta empresa é não-contribuinte (para 24h)
          // Grava antes do return para garantir execução
          const companyKey = input.cnpjDigitos
          const existente = memoriaNaoContribuinte.get(companyKey)
          if (!existente) {
            gravarMemoriaEmpresa(companyKey, 'lista-sem-alvo', {
              cnpjDigitos: input?.cnpjDigitos ? input.cnpjDigitos : '',
              url: estado.path,
              contagem: estado.contribuintes.length,
              amostra: estado.contribuintes[0] ?? null,
            })
          }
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
            ultimoEstado,
          }
        }
      } else {
        // Lista parcial ou ainda não estável: aguarda, não consome conferência.
        listaSemAlvo = 0
        selecaoVaziaDesde = null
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
          ultimoEstado,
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
          // (clicado:<elemento>, interceptado:<elemento>, navegou-href, sem-alvo).
          if (acao.tipo === 'selecionar-contribuinte') {
            trace.push(`selecao:${String(res).slice(0, 80)}`)
          }
        } catch {
          /* navegação destruiu o contexto: a percepção seguinte decide */
        }
      }
      acoes += 1
      if (acoes > maxAcoes) {
        return {
          ok: false,
          fase: estado.fase,
          competencias,
          trace,
          motivo: 'teto de ações',
          ultimoEstado,
        }
      }
    }
    if (agora() >= limite) {
      return {
        ok: false,
        fase: estado.fase,
        competencias,
        trace,
        motivo: 'tempo esgotado',
        ultimoEstado,
      }
    }
    await sleep(pollMs)
    estado = await perceber()
    ultimoEstado = {
      host: estado.host,
      path: estado.path,
      carregando: estado.carregando,
      contribuintes: estado.contribuintes.length,
    }
  }
}
