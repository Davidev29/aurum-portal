# Avaliação ponta a ponta — autenticação robótica no FGTS Digital

> **Documento histórico.** Registra a avaliação de 28 de novembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [RECORDING_GUIDE.md](RECORDING_GUIDE.md)
> para o uso presente.

**Data:** 28/nov/2026 · **Método:** 3 especialistas em paralelo (orquestração de fluxo,
identificação de campos, zero-tela/revelação) + inspeção ao vivo do portal real no
browser + leitura dos bundles Angular públicos.

## 1. Evidência observada no portal real

| Passo | URL / elemento | Evidência |
|---|---|---|
| T0 | `https://fgtsdigital.sistema.gov.br/portal/servicos` | Redireciona para `/portal/login`. Sem `fgtsd_token`, o router Angular abre a escolha de perfil. |
| T1 | `/portal/login` | Único CTA: `<button class="br-button is-primary entrar">Entrar com GOV.BR</button>`. Há também "Manual" e "Atendimento" (links de ajuda). |
| T2 | `sso.acesso.gov.br/login?client_id=por-p-fgtsd…` | `<button id="login-certificate" type="submit" name="operation" value="login-certificate" formaction="https://certificado.sso.acesso.gov.br/login?…">Seu certificado digital</button>`. Existe também "Seu certificado digital **em nuvem**" (`showModal('modal-certificado-nuvem')`) — **nunca** deve ser clicado. |
| T3 | `certificado.sso.acesso.gov.br` | mTLS disparado pelo servidor; o app injeta o A1 por `select-client-certificate`. Não é aqui que travava. |
| T4 | `/portal/acessogov?code=…&state=…` | O SPA troca `code` por token (`POST /portal/api/v1/acessogov/token`) e grava `fgtsd_token`. |
| T5 | `/portal/escolhaPerfil` | **Sempre** exige seleção de perfil (modal "Defina seu perfil de acesso" + senha). `isLoggedIn()` só vira true com token `+ fgtsd_tipo_perfil + fgtsd_ni_perfil`. |
| T6 | `/portal/servicos` | Header `lib-fgtsd-info-perfil` com **"Empregador:"** e **"Trocar Perfil"**. Não existem "Sair", "Minha conta" ou "Meus Serviços" nos bundles do portal. |

**Conclusão da avaliação:** a injeção de certificado estava correta. O travamento
estava na **orquestração e detecção** — a receita tratava o FGTS como "mais um
gov.br", sem T4/T5, e a detecção de área logada usava marcadores que não existem
no portal. Em paralelo, o atalho por URL podia marcar "autenticado" no próprio
`/portal/login`, revelando a tela de login com o selo de sessão logada.

## 2. Causas raiz (antes da correção)

1. **Pós-login inalcançável** — `postLoginGovBrHub` (Sair / Minha conta / Meus
   Serviços) nunca casa no FGTS. `runRecipe` esperava 60 s, virava `awaiting_login`,
   o watcher repetia o mesmo seletor por 10 min e o boot timer terminava em
   `manual` com `boot_auth_timeout`. Usuário preso no loading.
2. **Zero-tela furada** — `urlIndicatesAuthenticated()` aceitava qualquer path
   não-raiz no host do serviço. Como a base do FGTS já é `/portal/servicos`,
   `/portal/login`, `/portal/acessogov` e `/portal/escolhaPerfil` também passavam:
   a janela era revelada antes do login (ou antes da seleção de perfil).
3. **Sem T4/T5 na receita** — não havia espera pelo callback OIDC nem tratamento
   da seleção de perfil como ação humana.
4. **2FA não declarado** — `twoFactorSelectors` vazio para o FGTS; uma conta com
   2FA caía em espera genérica, sem orientação.
5. **Duplo clique na SSO** — `GOVBR_SSO_CERT_CLICK_SCRIPT` disparava `el.click()`
   + `MouseEvent` sintético; risco de submeter o formulário mTLS duas vezes.
6. **Receita antiga persistida** — `seedBuiltins` só curava receitas
   `broken`/`draft`. Uma receita `verified` com a definição antiga sobrevivia
   a qualquer correção no código.
7. **Sem teto para o boot** — o timer de 60 s se rearmava sem limite enquanto a
   receita corria; nenhum veredito acionável para o operador.

## 3. Correções aplicadas

| # | Arquivo | Correção |
|---|---|---|
| 1 | `shared/builtins.ts` | `postLoginFgtsDigital` com os marcadores reais (`lib-fgtsd-info-perfil`, "Empregador:", "Trocar Perfil") + guarda de host e exclusão de `/login`, `/acessogov`, `/escolhaPerfil`. |
| 2 | `shared/builtins.ts` | `FGTS_DIGITAL_ENTRY_SCRIPT`: identifica deterministicamente "Entrar com GOV.BR" e exclui nuvem/ajuda/manual; na SSO clica `#login-certificate`. |
| 3 | `shared/builtins.ts` | `fgtsDigitalRecipe()`: CTA dedicado → `waitForURL` da SSO → clique no certificado → espera do callback OIDC → pós-login do FGTS; `twoFactorSelectors` declarados; `seedRevision: 2`; early-return seguro quando a partição já está autenticada. |
| 4 | `shared/builtins.ts` | `GOVBR_SSO_CERT_CLICK_SCRIPT`: clique nativo **único**, `textOf` também lê `aria-label`/`alt`/`value`, e não falha enquanto o documento ainda não é a SSO. |
| 5 | `electron/main/sessions/auth-url.ts` (novo) | Atalho por URL restrito a e-CAC (`/ecac/`) e JUCEC (`/Portal/pages/`) — exatamente o que o estudo já determinava, mas que o código não implementava. FGTS passa a ser detectado só por marcadores de área logada. |
| 6 | `electron/main/sessions/manager.ts` | T5 do FGTS (`/portal/escolhaPerfil`) revela a view com `requiresHumanAction` e auditoria `session.manual_required`; watcher segue ativo para marcar `authenticated` assim que o perfil for escolhido. |
| 7 | `electron/main/sessions/manager.ts` | Teto absoluto de 180 s para o boot; `recipeRunning` é liberado no teto para permitir "Tentar novamente". |
| 8 | `shared/recipe.ts` + `electron/main/db/seed.ts` | Campo aditivo `seedRevision`; receita nativa verificada com revisão antiga é reconciliada e volta para `draft`. |
| 9 | `shared/constants.ts` | `session.url_auth_detected`, `session.boot_timeout`, `session.reveal_requested`, `session.manual_required` passam a aparecer no filtro de auditoria. |

Resultado esperado para o operador: a janela permanece coberta durante
T1→T4; ao chegar em `/escolhaPerfil` a tela é aberta com instrução para escolher
o perfil; após a escolha, o pós-login casa e a sessão vira `authenticated` com o
portal logado visível — sem nunca revelar a tela de login do gov.br.

## 4. Verificação

- `npm run typecheck` — limpo.
- `npm run lint` — 0 erros (99 avisos pré-existentes de `any` em testes).
- `npm run format:check` — limpo.
- `npm test` — **626/626** testes passam, incluindo 8 novos em
  `tests/unit/fgts-digital-flow.test.ts`:
  - CTA correto na landing e nenhum clique em nuvem/ajuda;
  - `#login-certificate` na SSO, nunca "em nuvem";
  - pós-login casa o header real e **não** casa `/portal/login`;
  - tabela de `urlIndicatesAuthenticated` (FGTS falso, e-CAC/JUCEC verdadeiro);
  - validação da receita e reconciliação por `seedRevision`.

## 5. Riscos residuais / não cobertos

- **Handshake mTLS ponta a ponta** com certificado A1 real e 2FA visual não foi
  executado aqui (o browser comum não tem o certificado do cofre). A cadeia de
  injeção (`selection.ts`) já tem cobertura unitária; falta e2e com
  `requestCert: true` e um servidor HTTPS de teste.
- **Senha da seleção de perfil** é digitada pelo operador na tela revelada — é
  uma decisão de produto, não uma credencial que o robô preenche.
- **`login.esocial.gov.br` e outros SSOs customizados**: o guarda `onExpectedSite`
  aceita qualquer host `gov.br`, preservando esses fluxos.
