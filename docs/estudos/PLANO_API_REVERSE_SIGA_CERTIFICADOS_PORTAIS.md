# Plano — API reverse SIGA com coleta de prioridade máxima

> **Status:** proposta · **Data:** 27/12/2026 · **Público:** arquitetura, segurança, QA e jurídico/AC
> **Escopo desta seção:** certificados ICP-Brasil e portais governamentais (SIGA CE / SEFAZ-CE).
> **Fonte de verdade:** `knowledge/portal-siga-ce-nfe-chaves.md`, `knowledge/seguranca-e-cofre.md`,
> `knowledge/siga-fonte-token.md`, `knowledge/siga-bearer-ciclo.md`,
> `electron/main/certificates/core.ts`, `electron/main/sessions/partition.ts`,
> `electron/main/dfe/dfe-company-lease.ts`, `docs/FLUXO_COLETA_SAIDA_SIGA.md`.

## 0. Princípio de prioridade

A coleta de chaves de saída pelo SIGA é o caminho **prioritário** de entrada de dados no AurumBit
Portal (prioridade máxima sobre distribuição, portal CE com captcha e importação manual). Toda
decisão de certificado, sessão e portal abaixo existe para sustentar essa prioridade sem
comprometer autoria, sigilo fiscal ou auditoria. Nenhuma otimização de vazão pode relaxar a regra
"fail-closed" de certificado/partição.

---

## 1. Requisitos de certificado para SIGA (A1/PFX)

### 1.1 Tipo aceito

- **Apenas A1 (arquivo PFX/P12) exportável.** A3 em token/cartão/HSM/PKCS#11 **não é suportado**
  (`README.md:34,185,271`; `electron/main/sessions/selection.ts:146`). Sem A1 exportável não há
  material para mTLS do portal nem para o nonce do SIGET; o fallback é sessão Electron interativa.
- O certificado deve ser **e-CNPJ** vinculado à empresa (vínculo explícito `certificate_clients`
  + mesma raiz-8), nunca "certificado de contador" por conveniência.

### 1.2 Cofre e criptografia em repouso

- PFX e senha cifrados com **AES-256-GCM**; chave-mestra protegida por **DPAPI do Windows**
  (`knowledge/seguranca-e-cofre.md`). AAD por certificado.
- O banco não é todo cifrado — apenas campos sensíveis. PFX nunca em claro no acervo/log.
- Backup `.pvbackup` protegido por frase-senha; instalação/remoção no Windows rastreada.

### 1.3 Seleção mTLS fail-closed

- `selectCertificateByThumbprint` (`electron/main/certificates/core.ts:202-234`) só aceita
  correspondência de alta confiança: fingerprint/DER (85–100) ou serial+issuer (70). Match por
  sujeito+emissor (50) **não** é suficiente — certificado renovado com outra chave passaria como
  "mesmo".
- `resolveCertificateSelection` (`core.ts:236-310`) fail-closed:
  - Sem contexto de sessão → `no-context`, sem certificado.
  - URL inválida / não-HTTPS → `host-not-allowed`.
  - Host fora de `isGovernmentCertificateHost` **e** fora da allowlist do serviço → `host-not-allowed`.
  - Certificado não oferecido → `not-offered` (auditado como `certificate.not_offered`).
- **Allowlist explícita por serviço**: um portal gov.br qualquer (mesmo comprometido) **não**
  recebe o A1 do cliente. Injeção restrita a endpoints gov.br de identidade/certificado + allowlist
  do serviço.

### 1.4 Validação de status

- `computeCertificateStatus` (`core.ts:321-337`): `expired`, `missing_windows`, `chain_incomplete`,
  `in_vault`, `expiring`, `valid`. `isCertificateUsable` aceita `valid | expiring | in_vault`.
- Aviso de expiração com `EXPIRY_WARNING_DAYS`; cadeia validada pelo Windows.

### 1.5 Requisitos operacionais (API reverse)

| Requisito | Regra |
|---|---|
| Exportabilidade | A1 deve ser exportável para PFX; sem isso, sem mTLS nem nonce |
| Vínculo | `certificate_clients` + raiz-8 do CNPJ da empresa |
| Criptografia em repouso | AES-256-GCM + DPAPI; senha nunca em claro |
| Seleção | Thumbprint SHA-256 (preferencial) + serial + issuer; nunca por sujeito sozinho |
| Hosts | Allowlist explícita; HTTPS obrigatório; HTTP recusado |
| Expiração | Bloquear coleta se `expired`; alertar se `expiring` |
| Revogação | Consultar status do certificado antes de uso em produção (a confirmar com AC) |

---

## 2. Sessão SIGA — Keycloak broker certificado-digital

### 2.1 Receita de login (builtin)

- Builtin `builtin-siga-sefaz-ce` (`shared/builtins.ts`) define URL base `https://siga.sefaz.ce.gov.br/ui/`,
  domínios permitidos (SIGA, `sefaz.ce.gov.br`, `*.sefaz.ce.gov.br`, `sso.sefaz.ce.gov.br`),
  autenticação por certificado ou senha (padrão: certificado).
- Broker Keycloak em `sso.sefaz.ce.gov.br`, clique único em `#social-certificado-digital`,
  terminação em `/ui/selecao-contribuinte`.

### 2.2 Fluxo de autenticação por certificado

1. SPA carrega `login-required` (keycloak-js/keycloak-angular, PKCE S256, tokens só em memória).
2. Redirect para broker Keycloak `certificado-digital`.
3. Seleção do certificado A1 via mTLS no handshake do navegador (certificado do cofre injetado
   por allowlist).
4. Callback → `/ui/selecao-contribuinte` (lista de contribuintes/CNPJs).
5. Seleção do CNPJ exato da empresa → `/ui/contribuinte/<cnpj>/downloads-assincronos`.
6. Bearer capturado na SPA (JWT com `exp`).

### 2.3 Cookies e sessão

- **JSESSIONID** (sessão do SIGA/JSF) e **KEYCLOAK** (sessão SSO) vivem na partição
  `persist:client:<clientId>:cert:<certificateId>`.
- Cookies sobrevivem ao fechamento da janela e ao reinício do app (partição persistente).
- `mascararSegredos` remove `JSESSIONID`, `token`, `code`, `Cookie`, `access_token`,
  `refresh_token`, `id_token`, `session_code`, Bearer e JWT de mensagens/respostas antes de virarem
  diagnóstico.

### 2.4 Captura do Bearer (sem criar credencial)

- Hook `SIGA_TOKEN_HOOK_SCRIPT` roda só no frame principal, guarda valor em slot não enumerável
  e apenas em memória (`window.__pvSigaToken`).
- Aceita somente JWT vivo com `exp` não regressivo; observa apenas chamadas da mesma origem em
  `/api/v1` ou resposta de `sso.sefaz.ce.gov.br/protocol/openid-connect/token`.
- Main replica captura em `webRequest.onBeforeSendHeaders` por partição; expõe contadores e
  expiração; reaplica header nos scripts da coleta.
- **Nunca vai ao renderer/log/banco.** `authorizationFor` descarta vencido na leitura.

### 2.5 Renovação e estados

- Proativa quando `exp` ≤ 60 s (`renovarSeNecessario`); reativa 1× por loop em 401 via
  `renovarComProva`.
- Máquina de estados por partição: `sadio → renovando (L1) → reiniciando (L2) → reciclando (L3) → estacionado (L4)`.
- Orçamentos: L1 2/10 min, L2 2/h; backoff L3 5 min → 15 min → 1 h → 6 h.
- Sem Bearer após reload + reinício da partição → `siga-sessao-sem-token` (retentável), nunca
  chamada fadada a 401.

### 2.6 API reverse — recomendações para sessão

- A "API reverse" (chamadas diretas a `/api/v1` do SIGA com Bearer capturado) **deve** operar
  dentro da partição isolada por (cliente, certificado), reutilizando cookies e mTLS.
- Nunca extrair Bearer para uso fora da partição/processo; o token é **efêmero e não portável**.
- Toda chamada passa pelo portão `garantirToken` (Bearer comprovado antes da API).
- Requisições dos próprios scripts levam `X-AurumBit-Req: <nonce>` e são **excluídas** da captura,
  para o token só ser aceito quando vier da SPA.

---

## 3. Isolamento — partição, lease e limite de sessões

### 3.1 Partição persistente por cliente+certificado

- `buildPartition` (`electron/main/sessions/partition.ts:16-28`):
  - `persist:client:<clientId>` (sem certificado).
  - `persist:client:<clientId>:cert:<certificateId>` (com certificado, authMethod=certificate).
  - `disposable` retorna sem prefixo `persist:`.
- Sessão por certificado **exige** `certificateId` (throw se ausente).
- `sessionReuseKey` inclui certificateId na chave de reuso.

### 3.2 Um A1 por vez por empresa (lease)

- `withCompanyLease` (`electron/main/dfe/dfe-company-lease.ts:126-138`): lease durável
  (`dfe_leases`, dimensão `empresa`) com token de fencing, TTL e recuperação após crash.
- **Nunca espera, nunca duplica uso do certificado**: se ocupado, retorna `null` e marca
  "empresa ocupada por outra coleta".
- TTL padrão 5 min (`LEASE_TTL_MS`); renovável; liberação no `finally`.
- Ordem de aquisição fixa cert→empresa para evitar deadlock.

### 3.3 Limite de sessões

- Receita Federal limitou acesso robotizado ao GOV.BR/e-CAC e estabeleceu **máximo de 15 sessões
  simultâneas por contribuinte**. Projete reserva/fila de certificado, não concorrência livre.
- Pool mTLS máximo de 5 sockets (`electron/main/dfe/dfe-transport.ts:331-368`) < limite de 15 sessões RFB.
- Semáforo global: uma sessão SIGA por padrão, reservando vagas para sessões humanas.
- Cada sessão oculta conta no `sessionLimit`; rotacionar empresas por "sessão menos recente"
  (`max(opened_at)` por `client_id` em `sessions`).

### 3.4 Isolamento multiusuário

- Partição por (cliente, certificado) impede que dois usuários/companies compartilhem cookies
  ou Bearer.
- `isPartitionForClient` valida pertencimento.
- Em ambiente multiusuário (escritório contábil), cada operador autentica via Keycloak/SSO;
  o certificado é selecionado do cofre vinculado ao cliente, nunca "do operador".

---

## 4. Riscos — certificado, procuração e posse

### 4.1 Certificado sem relação com a nota (recusa)

- Portal SVRS recusa certificado sem relação com a nota: "CNPJ base ... difere" (`textoErro`).
- `svrs-download-xml-client.ts` trata `sem-acesso` com motivo do portal; job vira `sem_acesso`
  com retry em 48 h.
- **Não tentar contornar**: a recusa é contratual (NT 2014.002 / 641). Certificado deve ser do
  emitente (ou com `autXML` configurado nos emissores).

### 4.2 Posse ≠ acesso (autXML não dá posse)

- Documento só é arquivado sob empresa dona de polo real; `autXML` não dá posse.
- Certificado só entra com vínculo explícito `certificate_clients` + mesma raiz-8
  (`electron/main/dfe/dfe-ownership.ts:4-16,104-121`).
- Certificado de contador vinculado liberaria **consulta**, mas a ingestão continua exigindo
  polo+emitente da empresa. **Confirmar com jurídico/AC antes de prometer.**

### 4.3 Procuração (ICP-Brasil / RFB)

- Certificado ICP-Brasil é **pessoal e intransferível**. Compartilhar chave privada entre
  pessoas é o cenário a evitar.
- Para pessoas jurídicas, emissão via procuração pública é tratada de forma específica pelo ITI.
- Atos personalíssimos não admitem procuração.
- Em 2026 o STJ reconheceu que procuração eletrônica não exige, como regra, certificado
  ICP-Brasil para validade no processo judicial, desde que a autenticidade seja inequívoca — mas
  isso é contexto judicial, não autorização genérica para usar certificado de terceiro.
- **Não há cadastro de procuração/mandato RFB/e-CAC no código DF-e** (procuração só aparece em
  estudos NFS-e). Certificado de contador vinculado liberaria consulta; ingestão exige polo.
  → **Confirmar com jurídico/AC.**

### 4.4 A3/HSM/PKCS#11 não suportado

- A3 em token/cartão/HSM não é suportado. Sem A1 exportável, o nonce SIGET e o mTLS de portal
  não têm material — fallback é sessão Electron interativa.
- Certificado em nuvem (PSC/HSM credenciado pelo ITI) é a opção mais adequada para centralizar
  e auditar sem distribuir chaves, mas **verificar credenciamento do provedor junto ao ITI** antes
  de adotar. Hoje o repo não suporta PSC.

### 4.5 Risco de sigilo fiscal / LGPD

- Consulta (ler cadastro, obrigação, certidão) é ato de representação; assinatura é ato com
  efeito jurídico atribuído ao titular do certificado.
- Log do sistema complementa, mas não substitui, o mandato.
- Redaction automática de senhas, tokens, cookies, PFX e chaves na auditoria.

---

## 5. Recomendações para a API reverse SIGA

### 5.1 Como a API deve receber/validar certificado

- **Não receber PFX pela API.** A API opera sobre a sessão/partição já autenticada; o certificado
  é selecionado do cofre no processo principal, não transportado por HTTP/IPC.
- Validar vínculo `certificate_clients` + raiz-8 antes de abrir sessão SIGA.
- Validar `computeCertificateStatus` (não usar `expired`).
- Fail-closed na seleção mTLS (score ≥ 70, allowlist de host).
- Capturar thumbprint SHA-256/SHA-1 + serial + issuer para correlação, nunca a chave privada.

### 5.2 Não logar token

- Bearer/JWT/cookies nunca vão ao renderer, log, auditoria ou banco.
- `mascararSegredos` remove Bearer, JWT, `access_token`, `refresh_token`, `id_token`,
  `session_code`, `JSESSIONID`, `token`, `code`, `Cookie`.
- Diagnóstico de token expõe apenas contadores e expiração (idade/exp), nunca valor.
- Auditoria append-only com hash chain; redaction automática.

### 5.3 Rotação, expiração e revogação

- **Rotação proativa**: renovar quando `exp` ≤ 60 s (`renovarSeNecessario`); reativa em 401.
- **Expiração de certificado**: bloquear coleta se `expired`; alertar se `expiring`
  (`EXPIRY_WARNING_DAYS`). Renovar A1 antes do vencimento (fluxo de renovação ICP-Brasil).
- **Revogação**: verificar status do certificado (CRL/OCSP) antes de uso em produção — a
  confirmar com AC. Hoje o repo não consulta revogação online; status é local (`valid/expired`).
- **Rotação de sessão**: limpar partição em estados `manual`/`error` (até 2×) antes de falhar
  com `siga-sessao-nao-autenticada`.
- **Rotação de partição**: `limparArmazenamento` zera captura e cookies; sobrevive a reinício do app
  via estado durável por partição.

### 5.4 Auditoria mínima por operação

Por operação da API reverse, registrar (append-only, hash chain):

- `companyId`, `certificateId` (thumbprint), `cnpj` da sessão, modelo, competência, direção.
- Timestamp, estágio, contagens (chaves, enfileiradas, rejeitadas, XMLs).
- Classe de falha (`SESSAO`, `CERTIFICADO`, `CAPTCHA`, `THROTTLE`, `CONTRATO`, `TRANSIENTE`,
  `DESCONHECIDO`) e fase da cascata.
- Hash SHA-256 curto do XLSX (12 hex) para correlação; nunca chave completa, token ou cookie.
- Solicitante (operador) quando aplicável (gap: hoje auditoria genérica legada sem autoria).

### 5.5 Prioridade máxima na coleta

- Tick automático a cada 6 h, boot 60 s, até 6 empresas/tick.
- Lease por empresa serializa scan SIGA × download portal.
- Worker do portal drena até 10 chaves/tick (janela 10 consultas/h do SVRS).
- Recuperação durável por empresa (`dfe_siga_recuperacao`) com cascata L1–L4.
- `executarColetaSiga` não gera job para chave já arquivada com XML (idempotência).
- Modo orquestrador `shadow` (padrão) materializa casos; `on` despacha especialistas.

---

## 6. Critérios de aceite (certificado/portal)

### 6.1 Certificado

- [ ] A1 importado do cofre (AES-256-GCM+DPAPI) selecionado por thumbprint SHA-256.
- [ ] Seleção mTLS fail-closed: score < 70 → `not-offered`, sem fallback por sujeito.
- [ ] Host fora da allowlist → `host-not-allowed`, certificado não apresentado.
- [ ] HTTP → recusa explícita (não silenciosa).
- [ ] Certificado `expired` → coleta bloqueada com erro auditado.
- [ ] Certificado sem vínculo `certificate_clients` → `siga-certificado-ausente`.
- [ ] Nenhum PFX/token/cookie em log, auditoria ou renderer (teste de redaction).
- [ ] A3/HSM não aceito (documentado; fallback sessão interativa).

### 6.2 Portal SIGA

- [ ] Login por certificado via broker Keycloak termina em `/ui/selecao-contribuinte`.
- [ ] Seleção por CNPJ exato (nunca por índice/razão social).
- [ ] CNPJ ausente na lista → `SigaNaoContribuinteError` (fail-closed, sem tentar outro).
- [ ] Bearer capturado apenas da SPA (nunca de scripts próprios via nonce).
- [ ] Portão `garantirToken`: nenhuma chamada à API sem Bearer comprovado.
- [ ] Partição `persist:client:<id>:cert:<certId>` isolada e persistente.
- [ ] Um A1 por vez por empresa (lease durável com fencing).
- [ ] Limite de sessões respeitado (reserva/fila, não concorrência livre).
- [ ] Cookies JSESSIONID/KEYCLOAK não vazam para log.
- [ ] Renovação proativa (≤60 s) e reativa (401) funcionando.
- [ ] Estados `sadio→estacionado` persistem após reinício do app.
- [ ] Auditoria append-only com hash chain por operação (sem token/cookie/chave).
- [ ] Redaction validada (teste com payload contendo Bearer/JWT/cookie/PFX).
- [ ] Revogação: a confirmar com AC (gap documentado).

### 6.3 Coleta (prioridade máxima)

- [ ] Tick automático 6 h / boot 60 s / 6 empresas.
- [ ] Lease por empresa serializa scan × download.
- [ ] Worker portal drena ≤10 chaves/tick (janela SVRS).
- [ ] Recuperação durável por classe com cascata.
- [ ] Idempotência: chave já arquivada com XML não volta à fila.
- [ ] Fail-closed no parser (DV, modelo, competência, emitente).
- [ ] XLSX bruto não persistido (só hash + contagens).

---

## 7. Pontos a confirmar com jurídico/AC

1. **Procuração no SIGA**: qual a base jurídica para uso de certificado de contador vinculado
   (consulta vs. ingestão). Hoje o código só aceita vínculo explícito `certificate_clients` + raiz-8;
   certificado de contador liberaria consulta, mas ingestão exige polo+emitente. Confirmar antes
   de prometer acesso multiempresa por procuração.
2. **Certificado em nuvem (PSC/HSM)**: verificar credenciamento do provedor junto ao ITI antes
   de adotar como opção de centralização. Repo não suporta PSC hoje.
3. **Revogação online (CRL/OCSP)**: repo não consulta; status é local. Confirmar exigência da AC
   e do portal para produção.
4. **Atos personalíssimos**: confirmar quais operações do SIGA/SEFAZ não admitem procuração
   (ex.: assinatura de documentos fiscais).
5. **LGPD/retenção**: confirmar política de retenção/expurgo de XML, runs e auditoria
   (hoje não há cadastro de retenção).
6. **Termos de uso e anti-bot do SIGA**: comportamento quando exigir intervenção humana
   (captcha). Hoje lane CE com captcha desligada; SVRS bloqueia por IP.
7. **Número de sessões simultâneas permitidas pelo SIGA/SEFAZ-CE**: hoje assume limite de 15
   (RFB/GOV.BR) como referência; confirmar para o portal estadual.

---

## 7.5 Alinhamento com os outros planos do mesmo programa

Esta seção é a **fatia de certificado/portal** do plano de API reverse SIGA. As demais fatias
estão em documentos irmãos e devem ser lidas em conjunto:

| Fatia | Documento | Nota de conhecimento |
|---|---|---|
| Arquitetura/DF-e (componentes, camadas, fluxo, contratos IPC/HTTP, roadmap F0–F5) | `docs/PLANO_API_REVERSE_SIGA_DFE_2026-12-27.md` | `knowledge/plano-api-reverse-siga-dfe.md` |
| Segurança/auditoria (STRIDE, controles C1–C22, LGPD, trilha) | `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md` | `knowledge/seguranca-auditoria-siga-reverse-api.md` |
| QA/compliance (40 cenários, go/no-go, matriz de rastreabilidade) | `docs/qa/QA-COMPLIANCE-API-REVERSE-SIGA.md` | `knowledge/qa-compliance-api-reverse-siga.md` |
| UX/terminal controlado (operador, kiosk, dashboard admin) | `design/ux/coleta-saida-siga-operador.md` | `knowledge/ux-coleta-saida-siga-operador.md` |

Regras de não-divergência:

- Toda decisão de certificado aqui é **autoritativa** para as demais fatias: nenhuma fatia pode
  relaxar allowlist de host, fail-closed de seleção mTLS, redaction ou partição por
  (cliente, certificado).
- A fatia de segurança define a trilha de auditoria; esta fatia define os **campos de certificado**
  que devem constar nela (thumbprint, certificateId, cnpj da sessão, protocolo do portal).
- A fatia de QA define os cenários de teste; esta fatia define os critérios de aceite de
  certificado/portal (seção 6) que devem ser cobertos.
- A fatia de UX define o que o operador vê; esta fatia define o que **não** pode aparecer
  (certificado, token, cookie, chave de terceiro).

## 8. Referências

- `knowledge/portal-siga-ce-nfe-chaves.md` — Portal SIGA CE e NF-e por chave
- `knowledge/seguranca-e-cofre.md` — Segurança e Cofre
- `knowledge/siga-fonte-token.md` — Fonte de token do SIGA
- `knowledge/siga-bearer-ciclo.md` — Ciclo do Bearer do SIGA
- `docs/FLUXO_COLETA_SAIDA_SIGA.md` — Fluxo de coleta de saída pelo SIGA
- `docs/estudos/FLUXO_SIGA_SAIDA_MULTIEMPRESA.md` — Fluxo multiempresa
- `electron/main/certificates/core.ts` — seleção mTLS fail-closed
- `electron/main/sessions/partition.ts` — partição por cliente+certificado
- `electron/main/dfe/dfe-company-lease.ts` — lease por empresa
- ITI: https://www.gov.br/iti/pt-br/assuntos/certificado-digital
- Receita (sessões): https://www.gov.br/receitafederal/pt-br/assuntos/noticias/2023/agosto/gov-br-limitara-acesso-robotizado-para-garantir-a-disponibilidade-dos-servicos-publicos-digitais
- ITI (certificado em nuvem): https://www.gov.br/iti/pt-br/assuntos/consulta-publica/consultas-anteriores/certificado-digital-em-nuvem/01briefing.pdf