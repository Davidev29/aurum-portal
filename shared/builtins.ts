import type { RecipeDefinition, PostLogin, RecipeStep } from './recipe'
import type { AuthMethod, ServiceCategory } from './constants'

export interface BuiltinServiceSeed {
  id: string
  slug: string
  name: string
  category: ServiceCategory
  baseUrl: string
  allowedDomains: string[]
  authMethods: AuthMethod[]
  defaultAuth: AuthMethod
  notes: string
  /**
   * Logomarca empacotada em `public/portals/` (servida pelo app).
   * Usada como fallback quando o serviço nativo ainda não tem `logoPath`
   * customizado (data: URL) no banco. Não vai para o banco.
   */
  logoAsset?: string | null
  recipe: RecipeDefinition
}

/**
 * Pré-login para portais gov.br genéricos (hub www.gov.br, esocial, etc.).
 * Usa marcadores de área logada do gov.br como evidência de sessão; URL não
 * é usada como critério (a página de acesso já tem paths legitimamente
 * públicos, como /empresas-e-negocios/login_cidadao).
 *
 * Exportado para reuso por serviços personalizados (ver shared/custom-service.ts).
 */
export const postLoginGovBrHub: PostLogin = {
  selectors: [
    'text=Sair',
    'text=Sair do gov.br',
    'text=Sair da conta',
    'a[href*="logout"]',
    'a[href*="signout"]',
    'button[aria-label*="Sair" i]',
    'button[aria-label*="Logout" i]',
    '[aria-label*="Sair" i]',
    'text=Meus Serviços',
    'text=Meus serviços',
    'text=Minha conta',
    'text=Minha página',
    '[data-testid="logout"]',
  ],
  timeoutMs: 60_000,
  urlExcludes: ['login', 'autenticacao', 'auth/realms'],
}

/**
 * Pós-login do FGTS Digital. A área logada fica no MESMO host da landing
 * (`/portal/servicos`), portanto a detecção precisa exigir host + ausência de
 * `/login` — os marcadores genéricos do hub gov.br sozinhos são insuficientes
 * e podem marcar "autenticado" numa página pública.
 */
export const postLoginFgtsDigital: PostLogin = {
  // Marcadores reais da área logada (bundles do portal, 28/11/2026): o header
  // lib-fgtsd-info-perfil mostra "Empregador:" e "Trocar Perfil". O FGTS NÃO
  // tem "Sair", "Minha conta" ou "Meus Serviços" — reusar os do gov.br fazia
  // o pós-login nunca casar e o usuário ficar em "Aguardando autenticação".
  selectors: [
    'lib-fgtsd-info-perfil',
    '.botao-barra-perfil',
    'text=Empregador:',
    'text=Trocar Perfil',
    'text=Trocar perfil',
    'text=Gestão de Guias',
    'text=Gestao de Guias',
    'text=Início',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['fgtsdigital.sistema.gov.br'],
  urlExcludes: [
    '/portal/login',
    '/portal/acessogov',
    '/portal/escolhaPerfil',
    '/portal/logoff',
    'autenticacao',
  ],
}

/**
 * Pós-login do Redesim (medido ao vivo em 28/11/2026).
 *
 * Diferente dos demais portais gov.br, o Redesim retorna para a MESMA URL da
 * landing (`/empresas-e-negocios/login_cidadao`) depois do callback OIDC. A
 * área autenticada é marcada pelo bundle Volto no `<body>`:
 * `is-authenticated` presente e `is-anonymous` ausente. Por isso NÃO usamos
 * `urlExcludes: ['login']` aqui — ele casaria `login_cidadao` e
 * `loginunico_token` e manteria a animação presa para sempre. A URL só filtra
 * estados de trânsito (SSO/mTLS/callback); a prova de sessão é o marcador.
 */
export const postLoginRedesim: PostLogin = {
  selectors: ['body.is-authenticated:not(.is-anonymous)'],
  timeoutMs: 120_000,
  urlIncludes: ['www.gov.br/empresas-e-negocios'],
  urlExcludes: [
    'sso.acesso.gov.br',
    'certificado.sso.acesso.gov.br',
    'loginunico_token',
    'retorno-autenticacao-openid',
    'auth/realms',
  ],
}

/**
 * Pós-login do hub gov.br (28/11/2026). A SPA "Portal Logado" em
 * `sso.acesso.gov.br/login` troca o `code` por sessão e termina em
 * `servicos.acesso.gov.br`. A URL final contém `login?code=`, portanto
 * `urlExcludes` NÃO pode conter `login` solto: a prova é o avatar/logout no
 * DOM, nunca o path.
 */
export const postLoginGovBr: PostLogin = {
  selectors: [
    '.header-login .header-avatar:not(.d-none)',
    '[data-trigger="logout"]',
    '.header-avatar:not(.d-none)',
    'text=Consultar serviços solicitados',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['servicos.acesso.gov.br'],
  urlExcludes: [
    'sso.acesso.gov.br',
    'certificado.sso.acesso.gov.br',
    'auth/realms',
    '/front-channel-logout',
  ],
}

/**
 * Pós-login do JUcec-CE. `body` foi removido: na landing anônima (`/`) o
 * seletor casava imediatamente e o auditor media `ok:true` sem sessão.
 */
export const postLoginJucecCe: PostLogin = {
  selectors: ['text=Sair', 'text=Logout', 'a[href*="logout"]', 'a[href*="signout"]'],
  timeoutMs: 120_000,
  urlIncludes: ['portalservicos.jucec.ce.gov.br', '/Portal/pages/'],
  urlExcludes: ['/auth/realms/'],
}

/**
 * Pós-login do ISS SpeedGov (Paracuru). A landing `/paracuru/login` redireciona
 * para si mesma quando não há sessão, então a URL sozinha não prova login:
 * exigimos o host do portal e a ausência de `/login` e `/recupera`. O `body`
 * funciona como marcador de página carregada (o mesmo padrão do e-CAC); os
 * demais seletores são alternativas legíveis da área autenticada.
 */
export const postLoginSpeedGovParacuru: PostLogin = {
  selectors: [
    'body',
    'text=Sair',
    'text=Logout',
    'a[href*="logout"]',
    'a[href*="sair"]',
    'button:has-text("Sair")',
  ],
  timeoutMs: 60_000,
  urlIncludes: ['iss.speedgov.com.br/paracuru', 'servicos2.speedgov.com.br/paracuru'],
  urlExcludes: ['/paracuru/login', '/paracuru/recupera'],
}

/** Pós-login de Pendências CNPJ: banner + botão de sair da área analisada. */
export const postLoginPendenciasCnpj: PostLogin = {
  selectors: ['#btn-sair[title="Encerrar Sessão"]', '.banner-logado'],
  timeoutMs: 120_000,
  urlIncludes: ['servicos.receitafederal.gov.br/servico/pendencias/'],
  urlExcludes: [
    '/login/',
    'autenticacao',
    'auth/realms',
    'loginunico_token',
    'retorno-autenticacao-openid',
  ],
}

/**
 * Pós-login do eSocial. `sso.acesso.gov.br` é redundante aqui: `urlIncludes`
 * já exige `login.esocial.gov.br` (limite de 5 itens por guarda no schema).
 */
export const postLoginESocial: PostLogin = {
  selectors: [
    'a[href*="logoff"]',
    'a[href*="logout"]',
    'text=Sair',
    'text=Sair do sistema',
    'text=Alterar perfil',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['login.esocial.gov.br'],
  urlExcludes: [
    'login.aspx',
    'LoginGovBR.aspx',
    'CodigoAcesso.aspx',
    'autenticacao',
    'auth/realms',
  ],
}

/** Pós-login do DET: `body.nologin` é a marca da área anônima, nunca da logada. */
export const postLoginDetTrabalhista: PostLogin = {
  selectors: ['body.nologin br-button.logout', 'body.nologin:has-text("Sair")'],
  timeoutMs: 120_000,
  urlIncludes: ['det.sit.trabalho.gov.br'],
  urlExcludes: [
    'sso.acesso.gov.br',
    'certificado.sso.acesso.gov.br',
    '/acessogov',
    'authorize',
    'auth/realms',
  ],
}

/** Pós-login do SIGA SEFAZ-CE: avatar/menu de contribuinte. */
export const postLoginSigaSefazCe: PostLogin = {
  selectors: [
    'img[src*="avatar.png"]',
    '.p-menuitem-text:text-is("Logout")',
    'text=Logout',
    'text=Seleção de Contribuinte',
    'text=Selecao de Contribuinte',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['siga.sefaz.ce.gov.br/ui/'],
  // `session_code` é redundante: só aparece junto de `/broker/` no host SSO.
  urlExcludes: ['sso.sefaz.ce.gov.br', '/auth/', 'login-actions', '/broker/', '?code='],
}

/**
 * Pós-login do Simples Nacional: a sessão é a do e-CAC. `loginunico_token` e
 * `retorno-autenticacao-openid` são redundantes porque `urlIncludes` já exige
 * `cav.receita.fazenda.gov.br/ecac` (limite de 5 exclusões no schema).
 */
export const postLoginSimplesNacional: PostLogin = {
  selectors: [
    'text=Alterar perfil de acesso',
    'text=Meus Serviços',
    'text=Certidões',
    'text=Sair',
    'a[href*="logout"]',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['cav.receita.fazenda.gov.br/ecac'],
  urlExcludes: [
    '/autenticacao/',
    'auth/realms',
    'sso.acesso.gov.br',
    'certificado.sso.acesso.gov.br',
  ],
}

/** Pós-login do Registrato (Meu BC): componente `meubc-home` + menu. */
export const postLoginRegistrato: PostLogin = {
  selectors: [
    'meubc-home',
    'text=Página inicial',
    'text=Registrato',
    'text=Valores a Receber',
    'text=BC Protege+',
  ],
  timeoutMs: 120_000,
  urlIncludes: ['meubc.bcb.gov.br/meubc'],
  urlExcludes: ['/rest/oauth2/', '/wr/rest/start', 'acesso-negado-2fa', 'session-expired'],
}

/** Pós-login do DTE SEFAZ-CE: shell Angular logado. `?code=` é callback, não falha. */
export const postLoginDteSefazCe: PostLogin = {
  selectors: ['app-sidebar', 'app-breadcrumb', 'button:has-text("Sair")'],
  timeoutMs: 120_000,
  urlIncludes: ['portal-dte.sefaz.ce.gov.br'],
  urlExcludes: ['sso.acesso.gov.br', 'certificado.sso.acesso.gov.br', '/integracao/'],
}

/**
 * Identificação determinística da porta de entrada do FGTS Digital.
 *
 * Medido ao vivo em 2026-11-28: `/portal/servicos` redireciona para
 * `/portal/login`, cujo único CTA é `<button class="br-button entrar">Entrar
 * com GOV.BR</button>`. O script ranqueia esse CTA e NUNCA clica em "em nuvem",
 * ajuda, manual ou primeiro acesso. Se a página já for a SSO gov.br, clica
 * diretamente em `#login-certificate` (o mesmo alvo validado no e-CAC).
 */
export const FGTS_DIGITAL_ENTRY_SCRIPT = String.raw`
  const href = (location.href || '').toLowerCase();
  if (/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br/.test(href)) {
    const cert = document.getElementById('login-certificate');
    if (cert) { try { cert.click(); return 'fgts: SSO -> #login-certificate'; } catch {} }
    return 'fgts: ja na SSO';
  }
  const body = (document.body && document.body.innerText) || '';
  if (/minha conta|meus servi[cç]os|sair da conta/i.test(body) && !/acesso:/i.test(body)) {
    return 'ja-autenticado';
  }
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('aria-label') ||
    el.getAttribute('alt') || el.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const BAD = /em nuvem|nuvem|ajuda|primeiro acesso|esquec|suporte|manual|atendimento/i;
  const clickable = Array.from(document.querySelectorAll(
    'button, a, [role="button"], input[type="submit"], input[type="image"]'
  )).filter(visible);
  const scored = [];
  for (const el of clickable) {
    const text = textOf(el);
    if (!text || BAD.test(text)) continue;
    let score = 0;
    if (/^(entrar|acessar) com (o )?gov\.?br$/.test(text)) score = 100;
    else if (/entrar com gov\.?br|acessar com gov\.?br|entrar pelo gov\.?br|acesso gov\.?br/.test(text)) score = 80;
    else if (/^(entrar|acessar|login)$/.test(text)) score = 30;
    else if (/entrar|acessar/.test(text) && text.length <= 28) score = 10;
    if (score > 0) scored.push({ el, text, score });
  }
  scored.sort((a, b) => b.score - a.score);
  if (scored.length > 0) {
    const best = scored[0];
    try { best.el.scrollIntoView({ block: 'center' }); } catch {}
    try { best.el.click(); return 'fgts: clicado "' + best.text.slice(0, 60) + '"'; } catch {}
  }
  return 'fgts: nenhum CTA de entrada visivel';
`

/**
 * Primitivos de login assistido por usuário/senha para portais externos
 * (não gov.br): smart entry (clique em "Fazer login") + smart fill
 * (preenchimento inteligente do formulário). Ficam aqui em builtins.ts —
 * o módulo base — para que tanto os serviços personalizados (custom-service)
 * quanto os portais personalizados de senha usem o
 * mesmo fluxo sem dependência circular.
 */
export const GENERIC_CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  '[class*="captcha"]',
  '#hcaptcha',
]

export const GENERIC_TWO_FACTOR_SELECTORS = [
  'input[autocomplete="one-time-code"]',
  'text=Verificação em duas etapas',
  'text=Verificacao em duas etapas',
  'text=Código de acesso',
  'text=Codigo de acesso',
]

/** Pós-login genérico: marcadores de área autenticada (nunca `body`, que
 * casaria também na tela de login). */
export const postLoginGeneric: PostLogin = {
  selectors: [
    'text=Sair',
    'text=Sair da conta',
    'text=Minha conta',
    'a[href*="logout"]',
    'a[href*="signout"]',
    'button[aria-label*="Sair" i]',
    '[data-testid="logout"]',
  ],
  timeoutMs: 45_000,
  urlExcludes: ['login', 'signin', 'autentic'],
}

/**
 * "Smart entry": porta de entrada comum de portais (página pública com botão
 * "Fazer login", "Acessar", "Entrar com gov.br"…). Se o formulário de login
 * já está visível, não faz nada (o preenchimento vem no passo seguinte); caso
 * contrário, clica no melhor botão de entrada visível. Nunca clica em botões
 * "em nuvem", links de ajuda, ou "primeiro acesso"/"esqueci a senha". Avaliação
 * assistida, sem segredos — usa só a estrutura da página.
 */
export const SMART_ENTRY_SCRIPT = String.raw`
try {
  const visible = (el) => { try { return __pvVisible(el); } catch { return false; } };
  const hasLoginForm =
    Array.from(document.querySelectorAll('input[type="password"]')).some(visible) ||
    Array.from(document.querySelectorAll('input#username, input[name="username"], input#cpf, input[autocomplete="username"], input[name="cpf"]')).some(visible);
  if (hasLoginForm) return { ok: true, selector: null, detail: 'smart-entry: formulario ja visivel' };
  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('value') || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const clickable = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="image"]')).filter(visible);
  const rank = (t) => {
    if (!t) return -1;
    if (/fazer login|realizar login|acessar o sistema|acessar sistema/.test(t)) return 110;
    if (/entrar com gov|acessar com gov|acesso gov\.?br|entrar com gov\.?br/.test(t)) return 105;
    if (/^(entrar|acessar|login)$/.test(t)) return 90;
    if (/entrar|acessar|login/.test(t) && t.length <= 32) return 40;
    return -1;
  };
  let best = null, bestScore = -1;
  for (const el of clickable) {
    const score = rank(textOf(el));
    if (score > bestScore) { bestScore = score; best = el; }
  }
  if (best && bestScore >= 40) {
    const label = textOf(best).slice(0, 60);
    try { best.scrollIntoView({ block: 'center' }); } catch {}
    try { best.click(); } catch {}
    return { ok: true, selector: null, detail: 'smart-entry: clicado "' + label + '"' };
  }
  return { ok: true, selector: null, detail: 'smart-entry: nada a clicar' };
} catch (error) {
  return { ok: true, selector: null, detail: 'smart-entry: ignorado (' + String((error && error.message) || error).slice(0, 160) + ')' };
}
`

/** Seletor de "campos de login" usado para espera opcional antes do preenchimento. */
export const LOGIN_FIELDS_SELECTORS = [
  'input#username',
  'input[name="username"]',
  'input#password',
  'input[type="password"]',
  'input[autocomplete="username"]',
  'input#cpf',
  'input[name="cpf"]',
] as const

export const LOGIN_PASSWORD_SELECTORS = ['input[type="password"]'] as const

export const SMART_ENTRY_STEP: RecipeStep = {
  action: 'evaluate',
  script: SMART_ENTRY_SCRIPT,
  timeoutMs: 8_000,
}
export const waitForLoginFieldsStep = (): RecipeStep => ({
  action: 'waitFor',
  selectors: [...LOGIN_FIELDS_SELECTORS],
  timeoutMs: 15_000,
  optional: true,
})
export const waitForPasswordStepOptional = (): RecipeStep => ({
  action: 'waitFor',
  selectors: [...LOGIN_PASSWORD_SELECTORS],
  timeoutMs: 12_000,
  optional: true,
})

/**
 * "Smart fill": inspeciona a página em tempo de execução, localiza o campo de
 * usuário (CPF/CNPJ/e-mail/nome de usuário, o que vier antes do campo de
 * senha) e preenche usuário e senha. Melhor esforço e sempre "ok": se a
 * página mudar, o usuário conclui o login manualmente — a automação é
 * assistida, nunca destrutiva. Os placeholders são substituídos pelo processo
 * principal por literais JSON no momento da execução (ver buildActionScript).
 */
export const SMART_FILL_SCRIPT = String.raw`
const PV_USER = {{credential.username}};
const PV_PASS = {{credential.password}};
try {
  const visible = (el) => { try { return __pvVisible(el); } catch { return false; } };
  const isTextLike = (el) => {
    const type = String(el.getAttribute('type') || 'text').toLowerCase();
    if (/^(password|hidden|checkbox|radio|submit|button|file|image|reset)$/.test(type)) return false;
    const hint = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label')]
      .filter(Boolean).join(' ').toLowerCase();
    if (/(user|login|cpf|cnpj|email|e-mail|conta|usuario|matricula|inscricao|documento|identi|acesso)/.test(hint)) return true;
    return type === 'text' || type === 'email' || type === 'tel' || type === 'number' || type === '';
  };
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const passwordIndex = inputs.findIndex((el) => String(el.getAttribute('type') || '').toLowerCase() === 'password');
  const password = passwordIndex >= 0 ? inputs[passwordIndex] : null;
  const textLike = inputs.filter(isTextLike);
  let user = null;
  if (password) {
    user = textLike.find((el) => inputs.indexOf(el) < passwordIndex) || null;
  }
  if (!user) user = textLike[0] || null;
  const filled = [];
  if (user && PV_USER) { try { __pvSetValue(user, PV_USER); filled.push('usuario'); } catch {} }
  if (password && PV_PASS) { try { __pvSetValue(password, PV_PASS); filled.push('senha'); } catch {} }
  return { ok: true, selector: null, detail: filled.length ? 'smart-fill: ' + filled.join('+') : 'smart-fill: nada a preencher' };
} catch (error) {
  return { ok: true, selector: null, detail: 'smart-fill: ignorado (' + String((error && error.message) || error).slice(0, 160) + ')' };
}
`

export const smartFillStep = (timeoutMs = 12_000): RecipeStep => ({
  action: 'evaluate',
  script: SMART_FILL_SCRIPT,
  timeoutMs,
})

/** Pareceria com o ISS Fortaleza: portal público → "Fazer login" → página de
 * login (Keycloak/SSO) → CPF e senha → Entrar. O fluxo abaixo cobre os dois
 * arquétipos e também portais gov.br que redirecionam para a SSO. */
export const unifiedPasswordSteps = (): RecipeStep[] => [
  SMART_ENTRY_STEP,
  waitForLoginFieldsStep(),
  smartFillStep(),
  waitForPasswordStepOptional(),
  smartFillStep(8_000),
]

/**
 * Clique conservador para portais gov.br que exigem um clique inicial de
 * "entrar" (landings públicas). Só clica em elemento visível cujo rótulo é
 * claramente um botão de entrada; nunca clica em texto que apenas menciona
 * "certificado" (links de ajuda, "Seu certificado digital em nuvem" etc.).
 *
 * Se já estiveros na tela do SSO gov.br (botão #login-certificate presente),
 * clica nele diretamente — esse é exatamente o passo que queremos.
 */
export const GOVBR_HUB_ENTER_SCRIPT = String.raw`
  const href = (location.href || '');
  if (/sso\.acesso\.gov\.br\/authorize/i.test(href)) return 'govbr-hub: already-on-sso';
  const body = (document.body && document.body.innerText) || '';
  if (/Minha conta|Meus Serviços|Meus Servicos|Minha página|Sair da conta/i.test(body)) return 'ja-autenticado';
  // 1) SSO direto no HTML: alguns portais gov.br (ex.: eSocial) embutem um
  //    <button onclick="location.href='https://sso.acesso.gov.br/authorize?...'">
  //    A URL crua traz &amp; (entidade HTML); decodificar antes de navegar.
  const decodeEntities = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const html = (document.documentElement ? document.documentElement.innerHTML : '') || '';
  const inlineMatch = html.match(/location\.href='([^']+)'/i);
  const ssoUrl = inlineMatch ? decodeEntities(inlineMatch[1]) : null;
  const fallbackMatch = html.match(/https?:\/\/sso\.acesso\.gov\.br\/authorize\?[^"'\s<>]*/i);
  const rawUrl = ssoUrl || (fallbackMatch ? decodeEntities(fallbackMatch[0]) : null);
  if (rawUrl) { try { location.href = rawUrl; return 'govbr-hub: navigate-sso'; } catch {} }
  // 2) Já estamos no SSO gov.br? Clique direto no botão de certificado.
  const certOption = document.getElementById('login-certificate');
  if (certOption) { try { certOption.click(); return 'govbr-hub: sso-cert-option'; } catch {} }
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('alt') || el.getAttribute('aria-label') || el.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const clickable = Array.from(document.querySelectorAll('a, button, [role="button"], input[type="submit"], input[type="image"]')).filter(visible);
  const rank = (t) => {
    if (!t) return -1;
    if (/acessar com gov.?br|entrar com gov.?br|entrar pelo gov.?br|acesso gov.?br/.test(t)) return 100;
    if (/(^| )acessar($| )|\bentrar\b/.test(t) && t.length <= 28) return 10;
    return -1;
  };
  let best = null;
  let bestScore = -1;
  for (const el of clickable) {
    const score = rank(textOf(el));
    if (score > bestScore) { bestScore = score; best = el; }
  }
  if (best && bestScore > 0) {
    try { best.click(); return 'govbr-hub: ' + textOf(best).slice(0, 60); } catch {}
  }
  // Diagnóstico: o que a página está mostrando (até 300 chars)
  const sample = body.replace(/\s+/g, ' ').slice(0, 160);
  return 'govbr-hub: nenhuma opcao. cand=' + clickable.slice(0,6).map(textOf).join('|') + ' body="' + sample + '"';`

/**
 * Passo T1 (interstitial do e-CAC): clica no botão "Acesso Gov BR" real —
 * um `<input type="image">` dentro de `#login-certificado-digital > form#frmLoginCert`,
 * protegido por hCaptcha invisível. O clique dispara `validarHcaptcha('govBr')`,
 * que submete o formulário. Se o botão não for encontrado, o passo falha e a
 * receita vai para modo manual (sinal de que o portal mudou).
 *
 * Se a sessão já estiver autenticada (cookies do partition), a interstitial
 * redireciona diretamente para a área logada — nesse caso o script retorna
 * 'ja-autenticado' sem clicar em nada.
 */
/**
 * Passo T1 do JUCEC: clica no botão broker "Acessar com gov.br" do Keycloak
 * (Portal_Servicos). O link contém tab_id/session_code efêmeros, por isso
 * clicamos no elemento existente na página em vez de montar a URL.
 */
const JUCEC_BROKER_CLICK_SCRIPT = String.raw`
  const body = (document.body && document.body.innerText) || '';
  if (/pagina inicial|você está em portal de serviços|sair/i.test(body) && !/acessar portal/i.test(body)) return 'ja-autenticado';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('alt') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const byId = document.getElementById('loginprovider-brasilcidadao');
  if (byId && visible(byId)) { try { byId.click(); return 'jucec-broker: Acessar com gov.br'; } catch {} }
  const candidates = Array.from(document.querySelectorAll('a, button, [role="button"]')).filter(visible);
  const broker = candidates.find((el) => { const t = textOf(el); return t.includes('acessar com') && t.includes('gov'); });
  if (broker) { try { broker.click(); return 'jucec-broker: Acessar com gov.br'; } catch {} }
  throw new Error('botao Acessar com gov.br nao encontrado na pagina do JUCEC. visivel="' + body.replace(/\s+/g, ' ').slice(0, 260) + '"');`

export const ECAC_T1_CLICK_SCRIPT = String.raw`
  const body = (document.body && document.body.innerText) || '';
  if (/Alterar perfil de acesso|Meus [Ss]ervi[cç]os|Certid[õo]es/i.test(body)) return 'ja-autenticado';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => (el.getAttribute('alt') || el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const rank = (t) => {
    if (!t) return 0;
    if (/acesso gov\s*br|entrar com gov\.?br|entrar pelo gov\.?br/.test(t)) return 3;
    if (/gov\.?br/.test(t)) return 2;
    return 0;
  };
  const candidates = Array.from(document.querySelectorAll('input[type="image"], a, button, [role="button"], input[type="submit"]'))
    .filter(visible)
    .map((el) => ({ el, score: rank(textOf(el)) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  const fail = (msg) => { throw new Error(msg); };
  if (candidates.length > 0) {
    const el = candidates[0].el;
    try { el.click(); return 'ecac-t1-click: ' + textOf(el).slice(0, 80); } catch { fail('falha ao clicar no botao Acesso Gov BR'); }
  }
  const inForm = Array.from(document.querySelectorAll('#login-certificado-digital input[type="image"], form#frmLoginCert input[type="image"]')).filter(visible)[0];
  if (inForm) {
    try { inForm.click(); return 'ecac-t1-click: frmLoginCert input[type=image]'; } catch { fail('falha ao clicar no botao Acesso Gov BR'); }
  }
  fail('botao Acesso Gov BR nao encontrado na interstitial do e-CAC');`

/**
 * Passo T2 (SSO gov.br): aguarda a SPA Preact renderizar e clica "Seu certificado
 * digital" — nunca "em nuvem". O script é um único evaluate assíncrono que
 * faz polling interno (executeJavaScript aguarda a Promise).
 *
 * Se o SSO já redirecionou para a área logada (cookies) ou para o endpoint
 * mTLS, encerra cedo. Se aparecer 2FA, encerra como 'aguardando-2fa' (a
 * detecção global de interstitials trata isso como ação humana e revela a
 * tela com orientação).
 */
export const GOVBR_SSO_CERT_CLICK_SCRIPT = String.raw`
  const href = () => location.href || '';
  const bodyText = () => (document.body && document.body.innerText) || '';
  const loggedInNow = () =>
    /Alterar perfil de acesso|Meus [Ss]ervi[cç]os|Certid[õo]es|Trocar Perfil|Empregador:/i.test(bodyText()) ||
    /fgtsdigital\.sistema\.gov\.br\/portal\/(acessogov|escolhaPerfil|servicos)/i.test(href()) ||
    // Portais Volto (www.gov.br): a SPA marca a sessão no <body>. Vale também
    // para reabertura com cookies da partição, sem repetir o clique mTLS.
    Boolean(document.body && /(^|\s)is-authenticated(\s|$)/.test(document.body.className || ''));
  const tfaNow = () => /Verifica[çc][ãa]o em duas etapas/i.test(bodyText());
  if (/certificado\.sso\.acesso\.gov\.br/i.test(href())) return 'mtls-endpoint: certificado.sso.acesso.gov.br';
  if (loggedInNow()) return 'ja-autenticado';
  const deadline = Date.now() + 22_000;
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  // Coleta elementos percorrendo inclusive shadow roots abertas.
  const collect = () => {
    const acc = [];
    const walk = (root) => {
      if (!root) return;
      for (const el of Array.from(root.querySelectorAll('*'))) {
        acc.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return acc;
  };
  const textOf = (el) => (el.innerText || el.textContent || el.getAttribute('aria-label') ||
    el.getAttribute('alt') || el.value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  // Somente elementos NATIVAMENTE CLICAVEIS do SSO (HTML server-rendered):
  // <button id="login-certificate"> e quem dispara o onSubmit correto.
  // Divs que apenas envolvem o botao nao possuem handler nenhum.
  const clickableCollect = () => {
    const acc = [];
    const walk = (root) => {
      if (!root) return;
      for (const el of Array.from(root.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="image"]'))) {
        acc.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return acc;
  };
  const dispatchClick = (el) => {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
    try { el.focus && el.focus(); } catch {}
    // O botao do SSO tem addEventListener('click', onSubmit): o click() nativo
    // garante o handler (onSubmit -> hCaptcha invisivel -> form.submit()).
    // UM unico clique — disparar um MouseEvent sintetico alem dele pode
    // submeter o formulario duas vezes e reiniciar o desafio mTLS.
    try { el.click(); } catch {}
  };
  const findOption = () => {
    // 1) Caminho determinístico: id estável do botão do SSO gov.br.
    const byId = document.getElementById('login-certificate');
    if (byId && visible(byId)) return byId;
    // 2) Fallback: só elementos clicáveis cujo texto seja o certificado.
    const candidates = clickableCollect().filter(visible);
    const withoutCloud = candidates.filter((el) => !textOf(el).includes('em nuvem'));
    return withoutCloud.find((el) => textOf(el) === 'seu certificado digital')
      || withoutCloud.find((el) => textOf(el).includes('seu certificado digital'))
      || withoutCloud.find((el) => textOf(el).includes('certificado digital'))
      || null;
  };
  const matches = (el, needles) => { const t = textOf(el); return needles.some((n) => t.includes(n)); };
  const findExpander = () => {
    const needles = ['outras opções de identificação', 'outras opcoes de identificacao', 'outras opções', 'outras opcoes'];
    const els = collect().filter(visible);
    return els.find((el) => matches(el, needles)) || null;
  };
  let expanded = false;
  while (Date.now() < deadline) {
    const url = href();
    // O runner pode consultar getURL() já na SSO enquanto o executeJavaScript
    // ainda roda no documento anterior. Não exigir o botão nesse documento
    // (nem lançar erro): esperar o commit da SSO.
    // Qualquer host gov.br é elegível (SSO gov.br, login.esocial.gov.br etc.).
    const onExpectedSite = /gov\.br/i.test(url);
    if (!onExpectedSite) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      continue;
    }
    if (/certificado\.sso\.acesso\.gov\.br/i.test(url)) return 'mtls-endpoint: certificado.sso.acesso.gov.br';
    if (loggedInNow()) return 'ja-autenticado';
    if (tfaNow()) return 'aguardando-2fa';
    const option = findOption();
    if (option) {
      dispatchClick(option);
      return 'clique: Seu certificado digital';
    }
    if (!expanded) {
      const expander = findExpander();
      if (expander) {
        dispatchClick(expander);
        expanded = true;
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  // Diagnóstico final (aparece no statusMessage e na auditoria) — indica o que a página mostra de fato.
  const sample = (bodyText() || '').replace(/\s+/g, ' ').slice(0, 260);
  throw new Error('opcao "Seu certificado digital" nao encontrada no SSO gov.br. href=' + href().slice(0, 120) + ' visivel="' + sample + '"');`

/**
 * Receita dedicada do e-CAC ("zero tela de login"):
 *   T1  clique no botão-imagem "Acesso Gov BR" (interstitial, hCaptcha invisível)
 *   T2  expandir "Outras opções de identificação" e clicar "Seu certificado digital"
 *   T3  mTLS disparado pelo servidor em certificado.sso.acesso.gov.br (sem UI)
 *   T5  retorno ao e-CAC autenticado (detecção de pós-login)
 */
export function ecacRecipe(): RecipeDefinition {
  return {
    version: 1,
    seedRevision: 2,
    service: 'ecac',
    auth: 'certificate',
    steps: [
      {
        action: 'evaluate',
        script: ECAC_T1_CLICK_SCRIPT,
        timeoutMs: 5_000,
      },
      {
        // Espera a interstitial sair (redirect para SSO/certificado.sso ou
        // volta direta para a área logada). Roda no processo main — imune à
        // destruição do documento. Opcional: nunca trava a receita.
        action: 'waitForURL',
        urlIncludes: [
          'cav.receita.fazenda.gov.br',
          'sso.acesso.gov.br',
          'contas.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
        ],
        urlExcludes: ['autenticacao/'],
        timeoutMs: 15_000,
        optional: true,
      },
      {
        action: 'sleep',
        timeoutMs: 300,
      },
      {
        // Único evaluate assíncrono com polling interno: aguarda a SPA do SSO
        // renderizar e clica "Seu certificado digital" (nunca "em nuvem").
        action: 'evaluate',
        script: GOVBR_SSO_CERT_CLICK_SCRIPT,
        timeoutMs: 32_000,
      },
    ],
    postLogin: {
      // Detecção por URL corrente (páginas servidas fora de /autenticacao/
      // exigem sessão — o SSO redireciona para lá só após o mTLS). `body`
      // casa instantaneamente na área logada; os textos ficam como alternativa
      // humana-legível.
      selectors: [
        'body',
        'text=Sair',
        'text=Alterar perfil de acesso',
        'text=Meus Serviços',
        'text=Meus Servicos',
        'text=Certidões',
        'text=Certidoes',
        'a[href*="logout"]',
      ],
      timeoutMs: 120_000,
      urlIncludes: ['cav.receita.fazenda.gov.br'],
      urlExcludes: ['autenticacao/'],
    },
    autoSubmit: false,
    onFailure: 'manual',
    captchaSelectors: ['iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]'],
    twoFactorSelectors: [
      'text=Verificação em duas etapas',
      'text=Verificacao em duas etapas',
      'text=Código de acesso',
      'input[autocomplete="one-time-code"]',
    ],
  }
}

export function jucecCeRecipe(): RecipeDefinition {
  return {
    version: 1,
    seedRevision: 2,
    service: 'jucec',
    auth: 'certificate',
    steps: [
      {
        // Clica no botão broker "Acessar com gov.br" (Keycloak Portal_Servicos).
        // O tab_id/session_code efêmero do link não pode ser guardado — o clique
        // no elemento é sempre válido.
        action: 'evaluate',
        script: JUCEC_BROKER_CLICK_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        // Mesma espera determinística da receita do e-CAC: sair da página do
        // Keycloak para a SSO gov.br (ou voltar para a área logada direto).
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'contas.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'login.gov.br',
        ],
        urlExcludes: ['/Portal/', '/auth/realms/'],
        timeoutMs: 15_000,
        optional: true,
      },
      {
        action: 'sleep',
        timeoutMs: 300,
      },
      {
        action: 'evaluate',
        script: GOVBR_SSO_CERT_CLICK_SCRIPT,
        timeoutMs: 32_000,
      },
    ],
    postLogin: postLoginJucecCe,
    autoSubmit: false,
    onFailure: 'manual',
    captchaSelectors: ['iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]'],
    twoFactorSelectors: [
      'text=Verificação em duas etapas',
      'text=Verificacao em duas etapas',
      'text=Código de acesso',
      'input[autocomplete="one-time-code"]',
    ],
  }
}

/**
 * Receita de certificado "zero tela de login".
 *
 * O fluxo e:
 * 1. evaluate (imediato): injeta JS que clica automaticamente no botao de
 *    certificado/gov.br assim que a pagina carrega. O usuario nao ve a tela.
 * 2. waitFor (opcional, 2s): fallback caso o evaluate nao tenha encontrado.
 * 3. click (opcional, 2s): clica se encontrar o botao.
 * 4. sleep (1s): pausa para o servidor processar e disparar mTLS.
 *
 * Quando o portal ja dispara o mTLS diretamente (sem tela intermediaria),
 * o evaluate nao encontra nada e segue em frente sem regressao.
 */
/**
 * Receita genérica para portais gov.br de autenticação herdada.
 *
 * Fluxo (exatamente o mesmo dos portais já validados):
 *   T1  clique conservador só em botões de entrada óbvios (ou no botão
 *       `#login-certificate` caso o portal já abra direto na SSO);
 *   T2  waitForURL até a navegação chegar na SSO gov.br (ou voltar já
 *       autenticado para a área do portal);
 *   T3  clique determinístico em "Seu certificado digital" na SSO gov.br;
 *   T4  pós-login com marcadores de área logada (nunca pelo path da landing).
 *
 * Importante: nunca clicamos em elementos que apenas contêm "certificado"
 * no texto — essa família de seletores engloba "Seu certificado digital em
 * nuvem" e links de ajuda, que são cliques indevidos.
 */
export function certRecipeWithInterstitial(
  service: string,
  customPostLogin?: PostLogin,
  opts?: { twoFactorSelectors?: string[]; captchaSelectors?: string[] },
): RecipeDefinition {
  return {
    version: 1,
    service,
    auth: 'certificate',
    steps: [
      // Passo 1: opcional — se o portal abre direto na SSO ou já está logado,
      // nada a clicar. Se há um botão claro de entrada, clica. Nunca força.
      {
        action: 'evaluate',
        script: GOVBR_HUB_ENTER_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      // Passo 2: aguarda que o botão "Entrar com gov.br" fique visível no DOM
      // (mesmo Angular maduro pode renderizar depois do did-finish-load).
      {
        action: 'waitFor',
        selectors: [
          'text=Entrar com gov.br',
          'text=Entrar com GOV.BR',
          'text=Entrar com',
          'button:has-text("gov.br")',
        ],
        timeoutMs: 25_000,
        optional: true,
      },
      // Passo 3: clica no botão de entrada (alternativamente à vez do passo 1).
      {
        action: 'click',
        selectors: [
          'text=Entrar com gov.br',
          'text=Entrar com GOV.BR',
          'text=Entrar com',
          'button:has-text("gov.br")',
        ],
        timeoutMs: 3_000,
        optional: true,
      },
      // Passo 2: aguarda a página chegar na SSO gov.br (ou voltar autenticado.
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'contas.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'login.gov.br',
        ],
        timeoutMs: 15_000,
        optional: true,
      },
      // Passo 3: pausa curta para o commit do documento da SSO.
      {
        action: 'sleep',
        timeoutMs: 300,
      },
      // Passo 4: clique determinístico em "Seu certificado digital" (nunca
      // em "em nuvem"). Mesmo script já validado no e-CAC/JUCEC.
      {
        action: 'evaluate',
        script: GOVBR_SSO_CERT_CLICK_SCRIPT,
        timeoutMs: 32_000,
      },
    ],
    postLogin: customPostLogin ?? postLoginGovBrHub,
    autoSubmit: false,
    onFailure: 'manual',
    captchaSelectors: opts?.captchaSelectors ?? [
      '[class*="captcha"]',
      'iframe[src*="recaptcha"]',
      'iframe[src*="hcaptcha"]',
      '#hcaptcha',
    ],
    twoFactorSelectors: opts?.twoFactorSelectors,
  }
}

/**
 * Receita dedicada do FGTS Digital (2026-11-28).
 *
 * Diferenças em relação à receita gov.br genérica:
 *  - CTA identificado pelo rótulo real do portal ("Entrar com GOV.BR"), com
 *    exclusão explícita de "em nuvem"/ajuda/manual (`FGTS_DIGITAL_ENTRY_SCRIPT`);
 *  - pós-login exige o host do FGTS e a ausência de `/login`
 *    (`postLoginFgtsDigital`) — a landing pública não pode virar "autenticado";
 *  - `seedRevision` permite reconciliar no banco uma receita antiga mesmo
 *    quando ela está marcada como `verified` (ver `db/seed.ts`).
 *
 * Os outros 11 portais continuam usando `certRecipe()` inalterado.
 */
export function fgtsDigitalRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('fgts-digital', postLoginFgtsDigital)
  // Reabertura com cookies da partição: o fast-path pode não detectar o login
  // e o script da SSO não deve polir 22s sobre a SPA do FGTS procurando um
  // botão que já não existe.
  const ssoClickScript = String.raw`
    if (/fgtsdigital\.sistema\.gov\.br\/portal\//i.test(location.href || '')) {
      return 'fgts: ja no portal (cookies da particao)';
    }
    ${GOVBR_SSO_CERT_CLICK_SCRIPT}
  `
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: FGTS_DIGITAL_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'contas.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'login.gov.br',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      {
        action: 'sleep',
        timeoutMs: 300,
      },
      {
        action: 'evaluate',
        script: ssoClickScript,
        timeoutMs: 32_000,
      },
      {
        // T4: callback OIDC troca `code` por token e grava fgtsd_token.
        // Só depois disso o router abre /escolhaPerfil (T5).
        action: 'waitForURL',
        urlIncludes: [
          'fgtsdigital.sistema.gov.br/portal/acessogov',
          'fgtsdigital.sistema.gov.br/portal/escolhaPerfil',
          'fgtsdigital.sistema.gov.br/portal/servicos',
        ],
        urlExcludes: ['/portal/login'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Entrada do Redesim (SPA Plone/Volto). O módulo `loginunico` já dispara o
 * clique em `#loginunico_btn` ao montar; clicar por texto genérico ("Entrar
 * com gov.br") renova o `nonce`/`state` e descarta o callback em curso — foi
 * exatamente o que deixou a sessão em `www.gov.br/pt-br` (11/28, audit
 * `session.recipe_failed`, failedStep 5). Por isso: só o id estável, no máximo
 * um clique, e somente se a SSO não tiver começado.
 */
export const REDESIM_ENTRY_SCRIPT = String.raw`
  const href = () => (location.href || '').toLowerCase();
  const onSso = () => /sso\.acesso\.gov\.br|contas\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br|login\.gov\.br/i.test(href());
  const authenticated = () => Boolean(document.body && /(^|\s)is-authenticated(\s|$)/.test(document.body.className || ''));
  if (authenticated()) return 'ja-autenticado';
  if (onSso()) return 'redesim: ja na SSO';
  const btn = document.getElementById('loginunico_btn');
  if (!btn) return 'redesim: botao de entrada ainda nao renderizou';
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline) {
    if (onSso() || authenticated()) return 'redesim: SSO iniciada automaticamente';
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  try { btn.scrollIntoView({ block: 'center', inline: 'center' }); } catch {}
  try { btn.click(); return 'redesim: clique unico em #loginunico_btn'; } catch {}
  return 'redesim: falha ao clicar em #loginunico_btn';`

/**
 * Retorno ao Redesim depois da SSO da barra gov.br.
 *
 * A landing `/empresas-e-negocios/login_cidadao` também carrega o componente
 * global `barra-govbr`, que dispara sua própria autorização (client_id
 * www.gov.br, callback em `/govbrportal/retorno-autenticacao-openid.html`)
 * ASSIM QUE A PÁGINA ABRE — antes do módulo loginunico. O mTLS termina e o
 * navegador cai em `www.gov.br/pt-br`, onde não existe o marcador Volto
 * `body.is-authenticated`. Sem voltar ao Redesim, o `postLogin` nunca casa e
 * o portal permanece invisível ("não abre nada").
 *
 * Com a sessão gov.br já estabelecida na partição, ao reabrir a landing o
 * loginunico troca o token e a SPA marca `body.is-authenticated`. A URL é só
 * navegação de volta; a autenticidade continua sendo provada pelo DOM.
 */
export const REDESIM_RETURN_SCRIPT = String.raw`
  const href = () => (location.href || '').toLowerCase();
  if (!href().includes('www.gov.br')) return 'redesim: fora do gov.br, sem retorno automatico';
  if (href().includes('www.gov.br/empresas-e-negocios/')) return 'redesim: ja no portal';
  location.href = 'https://www.gov.br/empresas-e-negocios/login_cidadao';
  return 'redesim: retorno ao portal';`

/**
 * Receita dedicada do Redesim (revisão 3).
 *
 * Cadeia observada: landing (`login_cidadao`) → SSO gov.br → mTLS em
 * `certificado.sso.acesso.gov.br` → callback `loginunico_token?code=&state=`
 * → volta à landing com `body.is-authenticated`. A URL sozinha NUNCA prova
 * autenticidade (incidente #7); a confirmação vem do marcador da SPA.
 */
export function redesimRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('redesim', postLoginRedesim)
  const ssoClickScript = String.raw`
    const posSsoHref = () => location.href || '';
    if (document.body && /(^|\s)is-authenticated(\s|$)/.test(document.body.className || '')) return 'ja-autenticado';
    if (/www\.gov\.br\/empresas-e-negocios\/(loginunico_token|retorno-autenticacao-openid)/i.test(posSsoHref())) {
      return 'redesim: callback OIDC em andamento';
    }
    // Barra gov.br: depois do mTLS ela volta para www.gov.br/pt-br (ou para
    // /govbrportal/retorno-autenticacao-openid), nunca para a landing loginunico.
    // Não há #login-certificado nessa página — procurar por 22 s só derrubaria
    // a receita. O passo seguinte traz a view de volta ao Redesim.
    if (/www\.gov\.br\//i.test(posSsoHref()) &&
        !/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br|auth\/realms/i.test(posSsoHref())) {
      return 'redesim: pos-SSO da barra gov.br';
    }
    ${GOVBR_SSO_CERT_CLICK_SCRIPT}
  `
  return {
    ...base,
    seedRevision: 3,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        // A landing é uma SPA Volto: o #loginunico_btn só existe depois que o
        // bundle monta. Esperar aqui evita que o entry evaluate rode no HTML
        // ainda com "Carregando..." (a URL da SSO é iniciada pelo próprio app).
        action: 'waitFor',
        selectors: ['#loginunico_btn', 'body.is-authenticated'],
        timeoutMs: 12_000,
        optional: true,
        label: 'Entrada do Redesim',
      },
      {
        action: 'evaluate',
        script: REDESIM_ENTRY_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      {
        // Troca de URL intermediária: SSO, mTLS e callback. Roda no processo
        // main (imune à destruição do documento) e nunca trava a receita.
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'contas.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'loginunico_token',
          'retorno-autenticacao-openid',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: ssoClickScript,
        timeoutMs: 32_000,
      },
      {
        // Pouso estável no gov.br — tanto o callback do loginunico quanto a
        // volta da barra gov.br (que termina em www.gov.br/pt-br).
        action: 'waitForURL',
        urlIncludes: ['www.gov.br/'],
        urlExcludes: [
          'loginunico_token',
          'retorno-autenticacao-openid',
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'auth/realms',
        ],
        timeoutMs: 30_000,
        optional: true,
      },
      {
        // Caminho da barra gov.br: traz a view de volta ao Redesim para que o
        // loginunico troque a sessão gov.br pelo token da SPA.
        action: 'evaluate',
        script: REDESIM_RETURN_SCRIPT,
        timeoutMs: 8_000,
        optional: true,
      },
      {
        // Se a landing cair com o form de senha habilitado, o app NÃO clica
        // sozinho: damos o clique único aqui, sem duplo clique (incidente #11).
        action: 'evaluate',
        script: REDESIM_ENTRY_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      {
        // O callback troca `code` por token e redireciona de volta à landing,
        // agora autenticada. Aguardar evita que o postLogin rode no callback.
        action: 'waitForURL',
        urlIncludes: ['www.gov.br/empresas-e-negocios'],
        urlExcludes: ['loginunico_token', 'retorno-autenticacao-openid', 'sso.acesso.gov.br'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/* -------------------------------------------------------------------------- */
/* Portais gov.br com landing própria (revisão 2 — 28/11/2026)                 */
/* Regra de ouro: URL é apenas fase visual; autenticidade vem do marcador DOM  */
/* e do mandato/registro. Nunca `urlExcludes: ['login']` quando a rota final    */
/* contém `login`.                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Entrada do hub gov.br. A landing `sso.acesso.gov.br/login` é a SPA
 * "Portal Logado" e troca o `code` sozinha via guard de rota — não navegamos
 * por regex de `location.href` (incidente #11). Só clicamos em
 * `#login-certificate` quando ele está visível, no máximo uma vez.
 */
export const GOVBR_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('servicos.acesso.gov.br/login?code=')) return 'govbr: callback OIDC em andamento';
  if (document.querySelector('.header-avatar:not(.d-none)')) return 'ja-autenticado';
  const cert = document.getElementById('login-certificate');
  if (!cert) return 'govbr: landing SPA redireciona sozinha';
  const style = window.getComputedStyle(cert);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return 'govbr: #login-certificate nao visivel';
  const rect = cert.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return 'govbr: #login-certificate nao visivel';
  try { cert.click(); return 'govbr: clique unico em #login-certificate'; } catch {}
  return 'govbr: falha ao clicar em #login-certificate';`

const govbrSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('servicos.acesso.gov.br/login?code=')) return 'govbr: callback OIDC em andamento';
  if (document.querySelector('.header-avatar:not(.d-none)')) return 'ja-autenticado';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do hub gov.br (revisão 2). */
export function govbrRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('govbr', postLoginGovBr, {
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
  })
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: GOVBR_ENTRY_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br/authorize',
          'certificado.sso.acesso.gov.br',
          'servicos.acesso.gov.br/login?code=',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: govbrSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['servicos.acesso.gov.br'],
        urlExcludes: ['sso.acesso.gov.br', 'certificado.sso.acesso.gov.br'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Entrada determinística de Pendências CNPJ: landing pública
 * `servicos.receitafederal.gov.br/login/` com `#frmLogin` e hCaptcha. Clicamos
 * somente no submit "Entrar com GovBR" — nunca em ajuda/"em nuvem".
 */
export const PENDENCIAS_CNPJ_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('servicos.receitafederal.gov.br/servico/pendencias/') ||
      document.querySelector('.banner-logado') || document.querySelector('#btn-sair')) return 'ja-autenticado';
  if (/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br|auth\/realms/.test(currentHref)) return 'pendencias: ja na SSO';
  const form = document.getElementById('frmLogin');
  if (!form) return 'pendencias: #frmLogin ainda nao renderizou';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const labelOf = (el) => ((el.value || el.innerText || el.textContent || '') || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const submit = Array.from(form.querySelectorAll('input[type="submit"], button[type="submit"]'))
    .filter(visible)
    .find((el) => {
      const label = labelOf(el);
      return label.includes('entrar com govbr') || label.includes('entrar com gov.br');
    });
  if (!submit) return 'pendencias: submit "Entrar com GovBR" nao encontrado';
  try { submit.click(); return 'pendencias: clique unico em #frmLogin submit'; } catch {}
  return 'pendencias: falha ao clicar no submit';`

const pendenciasSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('servicos.receitafederal.gov.br/servico/pendencias/') ||
      document.querySelector('.banner-logado')) return 'ja-autenticado';
  if (currentHref.includes('servicos.receitafederal.gov.br/login/')) return 'pendencias: ainda na landing /login/';
  if (/loginunico_token|retorno-autenticacao-openid/.test(currentHref)) return 'pendencias: callback OIDC em andamento';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada de Pendências CNPJ (revisão 2). */
export function pendenciasCnpjRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('pendencias-cnpj', postLoginPendenciasCnpj)
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: PENDENCIAS_CNPJ_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'servicos.receitafederal.gov.br/servico/pendencias/',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: pendenciasSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['servicos.receitafederal.gov.br/servico/pendencias/'],
        urlExcludes: ['/login/', 'auth/realms'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

const esocialSsoClickScript = String.raw`
  const currentHref = location.href || '';
  if (/LoginGovBR\.aspx\?code=/i.test(currentHref)) return 'esocial: callback OIDC em andamento';
  if (/www\.esocial\.gov\.br\/portal/i.test(currentHref) ||
      /sair do sistema|alterar perfil/i.test((document.body && document.body.innerText) || '')) return 'ja-autenticado';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do eSocial (revisão 2). Reaproveita o entry do hub gov.br,
 *  cujo `textOf` normaliza `\s+` e por isso casa o NBSP de "Entrar com gov.br". */
export function esocialRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('esocial', postLoginESocial)
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: GOVBR_HUB_ENTER_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br/authorize',
          'certificado.sso.acesso.gov.br',
          'login.esocial.gov.br/LoginGovBR.aspx',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: esocialSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['login.esocial.gov.br', 'www.esocial.gov.br/portal'],
        urlExcludes: ['LoginGovBR.aspx', 'CodigoAcesso.aspx'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Entrada do DET (SPA Angular). Clique ÚNICO no CTA "entrar com gov.br";
 * nunca em "Login Mock", "Contato", "Manual" ou "em nuvem". O texto é
 * normalizado (`\s+`) porque o Angular renderiza NBSP.
 */
export const DET_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  const onSso = () => /sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br|auth\/realms/.test(currentHref);
  const onCallback = () => currentHref.includes('det.sit.trabalho.gov.br/acessogov') || currentHref.includes('det.sit.trabalho.gov.br/servicos');
  if (onSso() || onCallback()) return 'det: ja na SSO ou no callback';
  const body = document.body;
  if (body && body.classList.contains('nologin') &&
      !document.querySelector('a[href*="sso.acesso.gov.br/authorize"]')) return 'det: body.nologin sem CTA';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => ((el.innerText || el.textContent || el.getAttribute('aria-label') || el.value || '') || '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  const BAD = /login mock|contato|manual|em nuvem|ajuda|suporte/i;
  const cta = Array.from(document.querySelectorAll('a, button, br-button, [role="button"]'))
    .filter(visible)
    .find((el) => /entrar\s+com\s+(o\s+)?gov\.?br/i.test(textOf(el)) && !BAD.test(textOf(el)));
  if (!cta) return 'det: CTA "entrar com gov.br" nao visivel';
  try { cta.click(); return 'det: clique unico no CTA entrar com gov.br'; } catch {}
  return 'det: falha ao clicar no CTA';`

const detSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br|auth\/realms/.test(currentHref) === false &&
      currentHref.includes('det.sit.trabalho.gov.br')) return 'det: ja no portal (cookies)';
  if (currentHref.includes('det.sit.trabalho.gov.br/acessogov') || currentHref.includes('det.sit.trabalho.gov.br/servicos')) return 'det: callback em andamento';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do DET (revisão 2). */
export function detTrabalhistaRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('det-trabalhista', postLoginDetTrabalhista)
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: DET_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'det.sit.trabalho.gov.br/acessogov',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: detSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['det.sit.trabalho.gov.br/acessogov', 'det.sit.trabalho.gov.br/servicos'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Clique do SIGA SEFAZ-CE. NÃO reusa o script gov.br: o broker é da SEFAZ
 * (`sso.sefaz.ce.gov.br/.../broker/certificado-digital/`), e o único alvo é
 * `#social-certificado-digital`. Nunca `#kc-login`, nunca `#social-gov.br`,
 * nunca URL montada com `session_code`.
 */
export const SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT = String.raw`
  if (window.__pvSigaCertClicked) return 'sefaz: clique unico ja realizado';
  const currentHref = (location.href || '');
  const lowerHref = currentHref.toLowerCase();
  if (lowerHref.includes('/ui/selecao-contribuinte') &&
      (document.querySelector('img[src*="avatar.png"]') ||
       Array.from(document.querySelectorAll('.p-menuitem-text')).some((el) => /logout/i.test(el.textContent || '')))) return 'ja-autenticado';
  if (lowerHref.includes('/ui/?code=')) return 'sefaz: callback em andamento';
  if (lowerHref.includes('/broker/certificado-digital/')) return 'sefaz: broker ja iniciado';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  // A SPA do SIGA às vezes abre um aviso modal (OK/Entendi/Continuar) ANTES
  // da seleção de contribuinte. Ele bloqueia a navegação, então dispensamos
  // o aviso em segundo plano. O clique é agendado (setTimeout) para que a
  // possível navegação disparada por ele não destrua este script no meio.
  const dispensarAviso = () => {
    const SEGUROS = /^(ok|entendi|ci[êe]ncia|fechar|continuar)$/i;
    const PERIGOSO = /(excluir|remover|apagar|cancelar|desistir|encerrar|sair|pagar|dae|guia|transmitir|assinar|enviar|salvar|substituir|baixar|download|confirmar|sobrescrever)/i;
    const NEUTROS = /^(fechar|cancelar|voltar)$/i;
    const dialogo = Array.from(document.querySelectorAll('[role="dialog"], .p-dialog, .p-confirm-dialog, .modal, .swal2-container, .ui-dialog'))
      .filter(visible)
      .find((el) => Array.from(el.querySelectorAll('button, a[role="button"], .p-button, input[type="button"], input[type="submit"]')).some(visible));
    if (!dialogo) return null;
    const perigoso = PERIGOSO.test(dialogo.textContent || '');
    const botao = Array.from(dialogo.querySelectorAll('button, a[role="button"], .p-button, input[type="button"], input[type="submit"]'))
      .filter(visible)
      .find((el) => {
        const t = ((el.textContent || el.value || '') + '').trim();
        return perigoso ? NEUTROS.test(t) : SEGUROS.test(t);
      });
    if (!botao) return null;
    setTimeout(() => { try { botao.click(); } catch {} }, 50);
    return ((botao.textContent || botao.value || '') + '').trim();
  };
  if (!lowerHref.includes('sso.sefaz.ce.gov.br')) {
    // Página da própria SPA do SIGA (inclusive /ui/#state=... logo após o
    // callback): pode ser um aviso modal ou a seleção já aberta. Nunca
    // lança erro aqui — o watcher de pós-login assume a partir daqui.
    if (lowerHref.includes('siga.sefaz.ce.gov.br')) {
      const dispensado = dispensarAviso();
      if (dispensado) return 'sefaz: aviso dispensado (' + dispensado + ')';
      if (lowerHref.includes('/ui/selecao-contribuinte')) return 'ja-autenticado';
      return 'sefaz: aguardando a SPA do SIGA';
    }
    return 'sefaz: aguardando SSO da SEFAZ';
  }
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const button = document.getElementById('social-certificado-digital');
    if (button && visible(button)) {
      window.__pvSigaCertClicked = true;
      try { button.click(); return 'sefaz: clique unico em #social-certificado-digital'; } catch {}
      return 'sefaz: falha ao clicar em #social-certificado-digital';
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('sefaz: #social-certificado-digital nao apareceu no SSO. href=' + currentHref.slice(0, 120));`

/** Receita dedicada do SIGA SEFAZ-CE (revisão 3). */
export function sigaSefazCeRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('siga-sefaz-ce', postLoginSigaSefazCe)
  return {
    ...base,
    seedRevision: 3,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT,
        timeoutMs: 6_000,
        optional: true,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/auth',
          '/broker/certificado-digital/',
          '/ui/?code=',
          '/ui/selecao-contribuinte',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: SIGA_SEFAZ_CE_CERT_CLICK_SCRIPT,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['siga.sefaz.ce.gov.br/ui/selecao-contribuinte', 'siga.sefaz.ce.gov.br/ui/'],
        urlExcludes: ['sso.sefaz.ce.gov.br', '/broker/', 'session_code', '?code='],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Entrada do Simples Nacional. O CTA `#btEcac` abre `target="_blank"` — o
 * removeemos para que o watcher da view principal observe a navegação.
 */
export const SIMPLES_NACIONAL_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('cav.receita.fazenda.gov.br/ecac')) return 'ja-autenticado';
  if (/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br/.test(currentHref)) return 'simples: ja na SSO';
  if (/alterar perfil de acesso|meus servi[cç]os|certid[õo]es/i.test((document.body && document.body.innerText) || '')) return 'ja-autenticado';
  const btn = document.getElementById('btEcac');
  if (!btn) return 'simples: #btEcac ainda nao renderizou';
  btn.removeAttribute('target');
  try { btn.click(); return 'simples: clique unico em #btEcac (same-tab)'; } catch {}
  return 'simples: falha ao clicar em #btEcac';`

const simplesEcacClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('cav.receita.fazenda.gov.br/ecac')) return 'ja-autenticado';
  if (/sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br/.test(currentHref)) return 'simples: ja na SSO';
  ${ECAC_T1_CLICK_SCRIPT}
`

const simplesSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('cav.receita.fazenda.gov.br/ecac')) return 'ja-autenticado';
  if (currentHref.includes('/autenticacao/')) return 'simples: ainda na interstitial do e-CAC';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do Simples Nacional (revisão 2): landing → e-CAC → gov.br. */
export function simplesNacionalRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('simples-nacional', postLoginSimplesNacional)
  return {
    ...base,
    seedRevision: 2,
    captchaSelectors: ['iframe[src*="hcaptcha"]', 'iframe[src*="recaptcha"]', '#hcaptcha'],
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: SIMPLES_NACIONAL_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['cav.receita.fazenda.gov.br', 'sso.acesso.gov.br'],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: simplesEcacClickScript,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['sso.acesso.gov.br', 'certificado.sso.acesso.gov.br'],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: simplesSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['cav.receita.fazenda.gov.br/ecac'],
        urlExcludes: ['/autenticacao/', 'sso.acesso.gov.br', 'certificado.sso.acesso.gov.br'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Registrato não tem CTA: `/meubc/` redireciona por OAuth2
 * (`/meubc/rest/oauth2/authorization/govbr`). O entry só faz early-returns —
 * clicar em qualquer elemento da landing seria indevido.
 */
export const REGISTRATO_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (currentHref.includes('/rest/oauth2/') ||
      /sso\.acesso\.gov\.br|certificado\.sso\.acesso\.gov\.br/.test(currentHref)) return 'registrato: OAuth2/SSO em andamento';
  if (document.querySelector('meubc-home') ||
      /valores a receber|bc protege\+|p[aá]gina inicial/i.test((document.body && document.body.innerText) || '')) return 'ja-autenticado';
  return 'registrato: landing redireciona por OAuth2 (sem clique)';`

const registratoSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (document.querySelector('meubc-home')) return 'ja-autenticado';
  if (currentHref.includes('/rest/oauth2/')) return 'registrato: callback OAuth2 em andamento';
  if (currentHref.includes('meubc.bcb.gov.br/meubc')) return 'registrato: ja no Meu BC (cookies)';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do Registrato (revisão 2). */
export function registratoRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('registrato', postLoginRegistrato)
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: REGISTRATO_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'meubc.bcb.gov.br/meubc/rest/oauth2/',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: registratoSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['meubc.bcb.gov.br/meubc/'],
        urlExcludes: ['/rest/oauth2/', '/wr/rest/start'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Entrada do DTE SEFAZ-CE (SPA Angular com hash). Existem dois caminhos na
 * landing: "Acesso Certificado Digital" (WebPKI) e gov.br. Só clique no
 * segundo, identificado pelo href de authorize + texto "acesso gov.br".
 * Nunca sintetizamos URL.
 */
export const DTE_SEFAZ_CE_ENTRY_SCRIPT = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (document.querySelector('app-sidebar') || document.querySelector('app-breadcrumb')) return 'ja-autenticado';
  if (currentHref.includes('sso.acesso.gov.br') ||
      currentHref.includes('certificado.sso.acesso.gov.br') ||
      currentHref.includes('?code=')) return 'dte: SSO/callback em andamento';
  const visible = (el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const textOf = (el) => ((el.innerText || el.textContent || el.getAttribute('aria-label') || '') || '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
  const cta = Array.from(document.querySelectorAll('a'))
    .filter(visible)
    .find((el) => (el.getAttribute('href') || '').toLowerCase().startsWith('https://sso.acesso.gov.br/authorize?') &&
                  /acesso(?:\s+com)?\s+gov\.?br/i.test(textOf(el)));
  if (!cta) return 'dte: CTA gov.br nao encontrado';
  try { cta.click(); return 'dte: clique unico no CTA gov.br'; } catch {}
  return 'dte: falha ao clicar no CTA gov.br';`

const dteSsoClickScript = String.raw`
  const currentHref = (location.href || '').toLowerCase();
  if (document.querySelector('app-sidebar') || document.querySelector('app-breadcrumb')) return 'ja-autenticado';
  if (currentHref.includes('portal-dte.sefaz.ce.gov.br/?code=') || currentHref.includes('/integracao/')) return 'dte: callback em andamento';
  ${GOVBR_SSO_CERT_CLICK_SCRIPT}
`

/** Receita dedicada do DTE SEFAZ-CE (revisão 2). */
export function dteSefazCeRecipe(): RecipeDefinition {
  const base = certRecipeWithInterstitial('dte-sefaz-ce', postLoginDteSefazCe)
  return {
    ...base,
    seedRevision: 2,
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    steps: [
      {
        action: 'evaluate',
        script: DTE_SEFAZ_CE_ENTRY_SCRIPT,
        timeoutMs: 6_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: [
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
          'portal-dte.sefaz.ce.gov.br/?code=',
        ],
        timeoutMs: 20_000,
        optional: true,
      },
      { action: 'sleep', timeoutMs: 300 },
      {
        action: 'evaluate',
        script: dteSsoClickScript,
        timeoutMs: 32_000,
      },
      {
        action: 'waitForURL',
        urlIncludes: ['portal-dte.sefaz.ce.gov.br'],
        urlExcludes: ['sso.acesso.gov.br', 'certificado.sso.acesso.gov.br'],
        timeoutMs: 30_000,
        optional: true,
      },
    ],
  }
}

/**
 * Receita do ISS SpeedGov de Paracuru (28/11/2026).
 *
 * A tela de login é um form Rails com `input#inscricao` ("Inscrição ou CNPJ ou
 * CPF"), `input#senha` e `<button type="submit">Entrar</button>`. Diferente dos
 * portais gov.br, não há landing com CTA nem SSO: preenchemos os dois campos
 * pelos IDs estáveis e o `autoSubmit` do runner envia o formulário.
 * `onFailure: manual` preserva a mão do operador se o portal mudar.
 */
export function speedGovParacuruRecipe(): RecipeDefinition {
  return {
    version: 1,
    seedRevision: 1,
    service: 'speedgov-paracuru',
    auth: 'password',
    steps: [
      {
        action: 'waitFor',
        selectors: ['input#inscricao', 'input[name="inscricao"]'],
        timeoutMs: 20_000,
        label: 'Campo Inscrição / CNPJ / CPF',
      },
      {
        action: 'fill',
        selectors: ['input#inscricao', 'input[name="inscricao"]'],
        value: '{{credential.username}}',
        timeoutMs: 8_000,
        label: 'Inscrição / CNPJ / CPF',
      },
      {
        action: 'fill',
        selectors: ['input#senha', 'input[name="senha"]'],
        value: '{{credential.password}}',
        timeoutMs: 8_000,
        label: 'Senha',
      },
    ],
    postLogin: postLoginSpeedGovParacuru,
    autoSubmit: true,
    onFailure: 'manual',
    captchaSelectors: [...GENERIC_CAPTCHA_SELECTORS],
    twoFactorSelectors: [...GENERIC_TWO_FACTOR_SELECTORS],
    fields: [
      {
        key: 'inscricao',
        label: 'Inscrição / CNPJ / CPF',
        kind: 'username',
        selector: 'input#inscricao',
      },
      { key: 'senha', label: 'Senha', kind: 'password', selector: 'input#senha' },
    ],
  }
}

/**
 * Portal DFe da SVRS para resolução MANUAL de captcha (sessão visível).
 *
 * Não há login/SSO: a autenticação é o mTLS direto do certificado na página
 * de download XML. A receita é vazia de propósito — quem interage é o
 * operador (pré-preenchimento da chave é feito pelo orquestrador DF-e, nunca
 * clique/submit/captcha automáticos). O pós-login reconhece o próprio
 * formulário, o que revela a view do portal assim que ele carrega.
 */
export function svrsPortalDfeRecipe(): RecipeDefinition {
  return {
    version: 1,
    seedRevision: 1,
    service: 'svrs-portal-dfe',
    auth: 'certificate',
    steps: [],
    postLogin: {
      selectors: ['form#frmDownloadXmlDfe', 'input[name="ChaveAcessoDfe"]'],
      timeoutMs: 10_000,
    },
    autoSubmit: false,
    onFailure: 'manual',
    captchaSelectors: ['.g-recaptcha', '[data-sitekey]'],
  }
}

export const BUILTIN_SERVICES: BuiltinServiceSeed[] = [
  {
    id: 'builtin-govbr',
    slug: 'govbr',
    name: 'gov.br',
    category: 'Governo Federal',
    baseUrl: 'https://sso.acesso.gov.br/login',
    allowedDomains: ['sso.acesso.gov.br', 'acesso.gov.br', 'gov.br', '*.gov.br'],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/gov-br.png',
    notes:
      'Hub de identidade do Governo Federal. A sessao gov.br e compartilhada entre servicos do mesmo cliente na particao correspondente.',
    recipe: govbrRecipe(),
  },
  {
    id: 'builtin-redesim',
    slug: 'redesim',
    name: 'Redesim',
    category: 'Governo Federal',
    baseUrl: 'https://www.gov.br/empresas-e-negocios/login_cidadao',
    allowedDomains: ['www.gov.br', 'gov.br', '*.gov.br', 'sso.acesso.gov.br', 'acesso.gov.br'],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    notes:
      'Portal Redesim do empreendedor. A landing /login_cidadao pode seguir dois caminhos: loginunico (callback /loginunico_token) ou a barra gov.br global (callback /govbrportal/retorno-autenticacao-openid -> www.gov.br/pt-br). Apos o mTLS a receita volta a landing para o loginunico trocar a sessao gov.br pelo token da SPA; a autenticacao e confirmada por body.is-authenticated, nunca pela URL.',
    recipe: redesimRecipe(),
  },
  {
    id: 'builtin-ecac',
    slug: 'ecac',
    name: 'e-CAC',
    category: 'Governo Federal',
    baseUrl: 'https://cav.receita.fazenda.gov.br/',
    allowedDomains: [
      'cav.receita.fazenda.gov.br',
      'receita.fazenda.gov.br',
      'gov.br',
      '*.gov.br',
      'acesso.gov.br',
      'sso.acesso.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/ecac.png',
    notes:
      'Portal da Receita Federal. Entrar pela URL base e deixar o portal gerar o fluxo de autenticacao.',
    recipe: ecacRecipe(),
  },
  {
    id: 'builtin-jucec',
    slug: 'jucec-ce',
    name: 'JUcec-CE',
    category: 'Governo Estadual',
    baseUrl: 'https://portalservicos.jucec.ce.gov.br/',
    allowedDomains: [
      'portalservicos.jucec.ce.gov.br',
      'jucec.ce.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'login.gov.br',
      'contas.acesso.gov.br',
      'certificado.sso.acesso.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    notes:
      'Portal de servicos da Junta Comercial do Ceara. Acesso via gov.br: certificado digital (e-CNPJ/e-CPF) ou conta gov.br. Em modo senha, o operador clica o botao "Acessar com gov.br" automaticamente e conclui com sua senha no gov.br.',
    recipe: jucecCeRecipe(),
  },
  {
    id: 'builtin-pendencias-cnpj',
    slug: 'pendencias-cnpj',
    name: 'Pendências CNPJ',
    category: 'Governo Federal',
    baseUrl: 'https://servicos.receitafederal.gov.br/servico/pendencias/#/analise-pendencias',
    allowedDomains: [
      'servicos.receitafederal.gov.br',
      'receitafederal.gov.br',
      'receita.fazenda.gov.br',
      '*.receitafederal.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/gov-br.png',
    notes:
      'Pendências de CNPJ atualizadas (Receita Federal). Redireciona para login.gov.br; certificado digital ou conta gov.br.',
    recipe: pendenciasCnpjRecipe(),
  },
  {
    id: 'builtin-fgts-digital',
    slug: 'fgts-digital',
    name: 'FGTS Digital',
    category: 'Governo Federal',
    baseUrl: 'https://fgtsdigital.sistema.gov.br/portal/servicos',
    allowedDomains: [
      'fgtsdigital.sistema.gov.br',
      'sistema.gov.br',
      '*.sistema.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/gov-br.png',
    notes:
      'FGTS Digital do empregador. Acesso com certificado digital (e-CPF/e-CNPJ). Apos o mTLS, exige troca de codigo OAuth e selecao de perfil.',
    recipe: fgtsDigitalRecipe(),
  },
  {
    id: 'builtin-esocial',
    slug: 'esocial',
    name: 'eSocial',
    category: 'Governo Federal',
    baseUrl: 'https://www.esocial.gov.br/portal/',
    allowedDomains: [
      'www.esocial.gov.br',
      'esocial.gov.br',
      'login.esocial.gov.br',
      '*.esocial.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/esocial.jpg',
    notes:
      'eSocial Web. Redireciona para login.esocial.gov.br / sso.acesso.gov.br (gov.br com selo Certificado Digital).',
    recipe: esocialRecipe(),
  },
  {
    id: 'builtin-det-trabalhista',
    slug: 'det-trabalhista',
    name: 'DTE Trabalhista',
    category: 'Governo Federal',
    baseUrl: 'https://det.sit.trabalho.gov.br/',
    allowedDomains: [
      'det.sit.trabalho.gov.br',
      'sit.trabalho.gov.br',
      '*.sit.trabalho.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/det-trabalhista.webp',
    notes: 'Domicílio Eletrônico Trabalhista (DET). Redireciona para /login.aspx.',
    recipe: detTrabalhistaRecipe(),
  },
  {
    id: 'builtin-siga-sefaz-ce',
    slug: 'siga-sefaz-ce',
    name: 'SIGA SEFAZ-CE',
    category: 'Governo Estadual',
    baseUrl: 'https://siga.sefaz.ce.gov.br/ui/',
    allowedDomains: [
      'siga.sefaz.ce.gov.br',
      'sefaz.ce.gov.br',
      '*.sefaz.ce.gov.br',
      'sso.sefaz.ce.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/sefaz-ce.png',
    notes:
      'SIGA SEFAZ-CE (Sistema de Interface Guiada à Autorregularização). A URL original do SSO (sso.sefaz.ce.gov.br) contém session_code efêmero; abre pela UI do SIGA e o SSO gera sessão nova.',
    recipe: sigaSefazCeRecipe(),
  },
  {
    id: 'builtin-simples-nacional',
    slug: 'simples-nacional',
    name: 'Simples Nacional',
    category: 'Governo Federal',
    baseUrl: 'https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1',
    allowedDomains: [
      'www8.receita.fazenda.gov.br',
      'receita.fazenda.gov.br',
      'receitafederal.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/simples-nacional.webp',
    notes: 'Portal do Simples Nacional. Acesso via certificado/e-CAC ou Código de Acesso + senha.',
    recipe: simplesNacionalRecipe(),
  },
  {
    id: 'builtin-registrato',
    slug: 'registrato',
    name: 'Registrato',
    category: 'Governo Federal',
    baseUrl: 'https://meubc.bcb.gov.br/meubc/',
    allowedDomains: [
      'meubc.bcb.gov.br',
      'bcb.gov.br',
      '*.bcb.gov.br',
      'sso.acesso.gov.br',
      'acesso.gov.br',
      'gov.br',
      '*.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/bacen.png',
    notes:
      'Registrato do Banco Central (Meu BC). Acesso com certificado digital ICP-Brasil ou gov.br.',
    recipe: registratoRecipe(),
  },
  {
    id: 'builtin-dte-sefaz-ce',
    slug: 'dte-sefaz-ce',
    name: 'DTE SEFAZ-CE',
    category: 'Governo Estadual',
    // Raiz (#/index): a página tem o CTA "Acesso GOV.BR" (SSO gov.br + mTLS).
    // A rota #/certificado redireciona para o plugin Lacuna Web PKI, que não
    // existe no Electron e nunca dispara o handshake de certificado do app.
    baseUrl: 'https://portal-dte.sefaz.ce.gov.br/',
    allowedDomains: [
      'portal-dte.sefaz.ce.gov.br',
      'sefaz.ce.gov.br',
      '*.sefaz.ce.gov.br',
      'sso.sefaz.ce.gov.br',
    ],
    authMethods: ['certificate', 'password'],
    defaultAuth: 'certificate',
    logoAsset: '/portals/sefaz-ce.png',
    notes:
      'Domicílio Tributário Eletrônico (DTE) da SEFAZ-CE. Rota SPA #/certificado (acesso com certificado digital).',
    recipe: dteSefazCeRecipe(),
  },
  {
    id: 'builtin-speedgov-paracuru',
    slug: 'speedgov-paracuru',
    name: 'Paracuru — SpeedGov (ISS/NFS-e)',
    category: 'Prefeituras',
    baseUrl: 'https://iss.speedgov.com.br/paracuru/login',
    allowedDomains: [
      'iss.speedgov.com.br',
      'servicos2.speedgov.com.br',
      'speedgov.com.br',
      '*.speedgov.com.br',
    ],
    // Acesso exclusivo por login e senha (sem certificado digital).
    authMethods: ['password'],
    defaultAuth: 'password',
    notes:
      'ISS/NFS-e do Governo Municipal de Paracuru (SpeedGov). Acesso exclusivo por login e senha: Inscrição ou CNPJ/CPF e Senha. A automação preenche #inscricao e #senha e envia o formulário; captcha/2FA pausam para o operador.',
    recipe: speedGovParacuruRecipe(),
  },
  {
    id: 'builtin-svrs-portal-dfe',
    slug: 'svrs-portal-dfe',
    name: 'Portal DFe SVRS (download XML)',
    category: 'Governo Estadual',
    // Página de NF-e (55) como abertura; as demais variantes (NFC-e/CT-e/
    // MDF-e) são navegadas pelo orquestrador de resolução de captcha.
    baseUrl: 'https://dfe-portal.svrs.rs.gov.br/NFESSL/DownloadXMLDFe',
    allowedDomains: [
      'dfe-portal.svrs.rs.gov.br',
      // Assets/iframe do widget reCAPTCHA renderizados na página.
      'www.google.com',
      'www.gstatic.com',
      'www.recaptcha.net',
    ],
    authMethods: ['certificate'],
    defaultAuth: 'certificate',
    notes:
      'Portal DFe da SVRS para download do XML por certificado (mTLS). Usado na resolução manual de captcha de notas estacionadas: a sessão abre visível, o operador resolve o captcha e envia a consulta; o app captura a resposta e ingere o XML.',
    recipe: svrsPortalDfeRecipe(),
  },
]
