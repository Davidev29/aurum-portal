---
title: Ciclo do Bearer do SIGA e estratégias determinísticas
type: note
tags:
- dfe
- sefaz-ce
- siga
- keycloak
permalink: aurumbit-portal/siga-bearer-ciclo
---

# Ciclo do Bearer do SIGA e estratégias determinísticas

- [bearer-ciclo] (20/dez/2026) O Bearer do SIGA nasce na SPA (keycloak-js/keycloak-angular, `onLoad: login-required`, PKCE S256, tokens só em memória) e é observado no main por um único listener `webRequest.onBeforeSendHeaders` por partição, cobrindo `siga.sefaz.ce.gov.br` (Bearer + contadores `/api/v1`) e `sso.sefaz.ce.gov.br` (só conta chamadas ao endpoint de token). O último Bearer vivo fica em memória por partição (`token-state.ts` com geração) e `authorizationFor` descarta o vencido na leitura; `authorizationExpiraEm` devolve o `exp`. A captura é zerada por `esquecerAuthorization` (com geração CAS), `limparArmazenamento`, leitura vencida e fechamento da última sessão da partição. Nunca vai ao renderer/log.
- [bearer-renovacao] (20/dez/2026) Renovação: proativa quando o `exp` está a menos de 60 s (`renovarSeNecessario`), e reativa 1× por loop em 401 via `renovarComProva`, que não recarrega se o token atual já tem folga (>60 s) e só segue após comprovar Bearer (main ou página). `renovarPagina` esquece o token na geração corrente e recarrega a página; o hook de página v2 (`SIGA_TOKEN_HOOK_SCRIPT`) observa o frame principal e a resposta do endpoint de token, guarda só JWT vivo e nunca regride o token. Sem Bearer após reload e reinício da partição, a falha é `siga-sessao-sem-token` (retentável), nunca chamada fadada a 401.
- [bearer-janela-401] (19/dez/2026) A chamada sai SEM header Authorization quando `tokenAtual()` é nulo e a página não tem o global: `authHeaderJs` → `comAuth=false` → classificação "Bearer ausente". O portão `garantirToken` agora exige Bearer antes de chamar a API: chega à rota de Downloads, recarrega a rota certa, espera captura (main/página) e só então reinicia a partição isolada. 401 atrasado carrega a geração usada, então não apaga token novo renovado por outra lane.
- [keycloak-token-endpoint] (19/dez/2026) Refresh do keycloak-js: XHR `POST https://sso.sefaz.ce.gov.br/auth/realms/sefaz-ad-realm/protocol/openid-connect/token` com `grant_type=refresh_token&refresh_token=...&client_id=painelind-frontend` (form-urlencoded, withCredentials); em 400 limpa o token e a SPA (login-required) volta ao authorize → broker/certificado. Confirmado no bundle público `main-QYO5RRLQ.js` e no `assets/app.config.json` de produção (keycloak url `https://sso.sefaz.ce.gov.br/auth/`, realm `sefaz-ad-realm`, clientId `painelind-frontend`).
- [bearer-estrategias] (20/dez/2026) Estratégias determinísticas ordenadas por risco: (1) portão "nunca chamar sem Bearer" + espera limitada; (2) reload dirigido na rota de Downloads e espera da captura; (3) hook da resposta do endpoint de token na página; (4) CDP Network no main; (5) refresh_token grant no main. Recomendação primária: 1+2+3 combinadas (implementadas no working tree e cobertas por testes unitários); reserva: 4; 5 não recomendada sem revisão de segurança/jurídico.

- relates_to [[Módulo DF-e]]
- relates_to [[Portal SIGA CE e NF-e por chave]]
