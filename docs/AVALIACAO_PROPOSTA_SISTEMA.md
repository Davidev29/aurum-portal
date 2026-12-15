# Avaliação completa da proposta do sistema — AurumBit Portal 0.1.x

> **Documento histórico.** Registra a avaliação de 28 de novembro de 2026. Não descreve
> necessariamente o estado atual; consulte
> [AurumBit Portal — Visão Geral](../knowledge/aurumbit-portal-visao-geral.md) para o presente.

**Data:** 28/nov/2026
**Objeto:** proposta técnica e estado de implementação do AurumBit Portal — cofre de
acessos e sessões isoladas para portais públicos brasileiros — com foco especial na
proposta de login por certificado A1 e sessão "zero tela de login".
**Método:** cinco avaliações especializadas independentes (certificados/portais
governamentais, arquitetura/concorrência, segurança/auditoria, UX de terminal
controlado, QA/compliance), executadas sobre documentos, ADRs, código e evidências
de QA do repositório. Nenhuma alteração de código foi feita nesta avaliação.

> Convenção: **[O]** observação verificável em arquivo/código · **[H]** hipótese ·
> **[I]** inferência. Quando a evidência não existe, isso é dito explicitamente.

---

## 1. Veredito executivo

| Dimensão | Veredito | Nota | Veredito do especialista |
| --- | --- | --- | --- |
| Certificados e portais gov | **CONCERNS** (go condicional) | **7,0** | validação com A1 real pendente |
| Arquitetura e concorrência | **CONCERNS** | **6,5** | sem lease de certificado nem lock efetivo |
| Segurança e auditoria | **CONCERNS** | **6,5** | não aprovar uso multioperador |
| UX de terminal controlado | **CONCERNS** | **6,5** | zero-tela imprevisível |
| QA e compliance | **NO-GO** (piloto interno apenas) | **5,5** | trilha não à prova de adulteração |

**Recomendação consolidada: GO CONDICIONAL para piloto interno; NO-GO para
distribuição ampla ou operação profissional auditável até os bloqueantes P0
serem fechados.**

A proposta é **tecnicamente sólida na ideia e acima da média na execução** —
isolation por partição, seleção determinística de certificado no handshake TLS,
cofre AES-256-GCM/DPAPI, redaction e disciplina de correção de incidentes são
pontos fortes reais. O que derruba o veredito não é a arquitetura: é a **distância
entre a promessa ("zero tela", "auditoria", "segurança") e a evidência
verificável** (validação em portal real, latência medida, atribuição e
tamper-evidence da trilha, bloqueio por inatividade, ciclo de patches).

---

## 2. O que a proposta entrega (base factual)

- **Isolamento:** partições persistentes `persist:client:<id>[:cert:<id>]`, com
  allowlist de domínios e seleção explícita do certificado no evento
  `select-client-certificate` — `docs/adr/0003`, `electron/main/sessions/selection.ts`.
- **Cofre:** AES-256-GCM com AAD por campo, HKDF por finalidade, chave-mestra de
  32 bytes protegida por `safeStorage`/DPAPI, arquivo `vault.key` com `0o600` e
  escrita atômica — `docs/adr/0004`, `vault/crypto.ts`, `vault/key-store.ts`,
  `vault/integrity.ts`.
- **Fronteira:** `sandbox`, `contextIsolation`, `nodeIntegration:false`,
  `webSecurity:true`, protocolo `app://`, CSP, IPC validado com Zod e allowlist
  de `webContents` confiáveis — `electron/main/index.ts`, `ipc/trusted.ts`,
  `preload/index.ts`.
- **Redaction:** `redactRecord`/`redactUrl` cobrem query/fragmento sensíveis,
  PEM, blobs e chaves por nome, aplicados a log e auditoria —
  `security/redaction.ts`, `db/repositories/audit.ts`.
- **Certificados:** A1 (PFX/P12 ou `Cert:\CurrentUser\My`), vínculo
  certificado↔cliente com consentimento, teste de injeção mTLS, backup
  `.pvbackup` com Argon2id. A3/token/smart card/PIN fora de escopo.
- **Portais:** 13 serviços embutidos; prefeituras configuradas uma a uma em
  `Configurações › Novo site`; allowlist `.gov.br` automática para mTLS.
- **Assinatura:** PAdES-B-T com carimbo do tempo RFC 3161 obrigatório
  (*fail-closed*), assinatura incremental, carimbo visual posicionável,
  documento nunca sobrescrito e worker isolado — `docs/adr/0008`.
- **Qualidade:** gates locais (format, lint, typecheck, testes) no `pre-push` e
  CI completo; suíte de stress com carga pesada — `README.md`, `docs/qa/`.

---

## 3. Achados por dimensão

### 3.1 Certificados e portais governamentais — CONCERNS (7,0/10)

**Pontos fortes [O]:** `preventDefault()` obrigatório no evento de seleção e
recusa quando o thumbprint não confere (`selection.ts:39,93-135`); parsing
tolerante de `host:porta`, HTTPS obrigatório e `isGovernmentHost` rejeitando
`gov.br.evil.com` (ADR 0006, `shared/network.ts`); A3/PIN rejeitados sem registro
do PIN (`selection.ts:140-147`); 11 incidentes reais com causa-raiz documentada
e correção testada (`docs/estudos/ESTUDO_STORE_ECAC_ZERO_TELA.md:302-446`).

**Problemas reais [O]:**
1. O botão real do e-CAC é `input[type=image][alt="Acesso Gov BR"]` protegido
   por hCaptcha invisível; a receita antiga varria apenas `a`, `button`,
   `[role=button]` e `input[type=submit]` e **não clicava** (§5.1 do estudo).
2. Sem o clique em "Seu certificado digital" na SPA do SSO (T2), o servidor
   nunca pede mTLS em `certificado.sso.acesso.gov.br` — é aqui que o fluxo morre.
3. hCaptcha pode promover desafio visual e a 2FA exige revelar a view: **"zero
   tela" é inalcançável nesses casos**; a exceção está documentada, mas precisa
   de aceite de produto.
4. `sessionLimit` padrão 20, configurável até 40 (`shared/settings.ts:32`,
   `contracts.ts:690`), enquanto a Receita Federal limita a **15 sessões
   simultâneas por contribuinte** [I: risco operacional de bloqueio].
5. A cadeia ICP-Brasil **não é validada ativamente** (`README.md:76,347`);
   `core.ts:333` apenas consome um flag. A alegação em
   `docs/estudos/ESTUDO_LOGIN_CERTIFICADO_DIGITAL_PORTAIS_GOV.md:40-45` de que o manager
   valida a cadeia é excessiva.
6. Consulta ≠ assinatura: não há campo de mandato/procuração/finalidade no
   modelo de sessão; o log do cofre complementa, mas **não substitui mandato**
   [I: confirmar com jurídico/AC].

**Lacuna proposta × código [O]:** a proposta recomenda
`WebContentsView.setVisible(false)`, mas o código entrega **bounds 0×0**
(`manager.ts:461-467`); `loading-overlay.ts` existe e não é importado, enquanto
dois estudos ainda o descrevem como solução. Os três documentos divergem entre
si — a "revelação atômica" hoje depende de `layout()` e reload, não de `setVisible`.

### 3.2 Arquitetura e concorrência

A topologia Electron main + renderer Next.js (export estático) + `WebContentsView`
com partições é **coerente com os ADRs 0001–0008** e adequada ao terminal
controlado: a fronteira de renderização separa o portal remoto do cofre local,
e os workers isolados de PDF/PFX evitam que o processo principal manipule
segredos diretamente.

**Pontos fortes [O]:** isolamento por cliente/certificado, allowlist centralizada,
seleção TLS determinística, fast-path de cookies para sessão já autenticada,
fila de assinatura e *fail-closed* na TSA. Evidência de carga: seed de 500
clientes em ~143 ms, 400 credenciais em ~451 ms, 1.500 eventos de auditoria em
~97 ms, 2.000 partições em ~36 ms (`docs/qa/QA-STRESS-REPORT.md`).

**Fraquezas [O/I]:**
- Janela mostrada no `ready-to-show` da página `/session`, antes da autenticação;
  overlay DOM injetado de forma assíncrona e destruído a cada navegação — 21
  gaps catalogados no §4 do `docs/estudos/ESTUDO_STORE_ECAC_ZERO_TELA.md`.
- Partições persistem cookies no disco sem limpeza automática por sessão;
  `idleLockMinutes` e `retainAuditDays` existem como preferências, mas não são
  aplicados (`README.md:344`).
- Concorrência real sob carga (2+ janelas) exercitada apenas por E2E de 2
  partições; `vitest.stress.config.ts` usa `maxWorkers: 1`. **[H]** corridas de
  lease de certificado e limite por contribuinte não estão provadas.
- Renderer crashou em 2 de 5 execuções; causa-raiz não isolada, mitigada por
  `retries: 1` — retry pode mascarar regressão (`playwright.config.ts`).
- **Não existe reserva do recurso:** `isCertificateInUse()` (`manager.ts:1707`)
  só impede exclusão do certificado, não serializa uso. 40 sessões podem usar o
  mesmo certificado ao mesmo tempo, excedendo o teto oficial de 15 por
  contribuinte.
- `plugins: true` na view e extensão WebPKI por variável de ambiente
  (`manager.ts:454,685`) ampliam a superfície; partição é por cliente+certificado
  e **não por serviço**, logo dois portais do mesmo cliente compartilham cookies
  SSO [I: maior impacto se um portal for comprometido].
- A fila de assinatura PAdES é um booleano que devolve `CONFLICT` imediato
  (`ipc/index.ts:1453-1460`) — não há FIFO nem backpressure.
- `navigator.webdriver` é sobrescrito em todo documento (`manager.ts:774-782`):
  **risco de compliance** — automação em portal que bloqueia acesso robotizado
  pode ser enquadrada como burla; é decisão de negócio pendente, não falha
  técnica.
- Lock simulado: `app.lock` só fecha janelas e emite evento; `app.unlock` é
  auditoria + broadcast; `clearCache()` da chave-mestra só roda no
  `before-quit` (`main/index.ts:192`); nenhum `appLocked` é consumido no renderer.
  `idleLockMinutes` e `retainAuditDays` existem só na UI (`settings/page.tsx:712,749`).

### 3.3 Segurança e auditoria — CONCERNS (6,5/10)

**Correção importante a achados anteriores [O]:** a afirmação "log local não
append-only" é **parcialmente incorreta** — existem triggers SQLite
`BEFORE UPDATE/DELETE … RAISE(ABORT)` (`db/migrations.ts:150-160`) e a senha do
PFX foi movida para variável de ambiente (`certificates/windows-store.ts:279-283`).
O que falta é **tamper-evidence**, não a restrição de escrita.

**Achados priorizados:**

| ID | Sev. | Achado | Evidência / impacto |
| --- | --- | --- | --- |
| A1 | **ALTO** | Bloqueio e desbloqueio sem reautenticação | `app:unlock` só registra evento e transmite estado (`ipc/index.ts:1328-1347`); `idleLockMinutes` não aplicado. Qualquer pessoa com a estação desbloqueada reabre o cofre — NIST 800-63B. |
| A2 | **ALTO** | Trilha sem atribuição e sem prova de adulteração | `db/schema.ts:375-390` só tem `id, type, entity, entity_id, metadata_json, created_at`; faltam `actor_id`, `mandate_id`, `outcome`, `correlation_id`, hash chain, NTP. Triggers são `DROP TRIGGER`-áveis sem rastro; log rotaciona em 10 MB e não é WORM. Export CSV/JSON não sustenta não-repúdio. |
| A3 | **ALTO** | Sem canal de correção seguro | URL de updates é placeholder, sem bloco `publish` (`electron-builder.yml:43`) e sem assinatura de código. Não há caminho de patch para Electron/Chromium. |
| M1 | MÉDIO | CSP com `script-src 'unsafe-inline'` (`index.ts:516`) | Mais permissiva que `SECURITY.md:58`; não há XSS confirmado [H], mas a API expõe `credentials.reveal`/`copy` e `audit.export`. |
| M2 | MÉDIO | Divergência ADR 0007 | `clients:cnpjLookup` envia `enabled: true` incondicionalmente (`ipc/index.ts:437-439,463-489`), contrariando "sem ativá-lo, nenhum CNPJ sai da estação". |
| M3 | MÉDIO | Cadeia ICP-Brasil não validada no import | `icp-chain.ts` existe mas não está conectado ao fluxo [H: risco futuro]. |
| B1 | BAIXO | Cookies persistem; limpeza da área de transferência depende de timer; "chave não exportável" sem fixar propriedade. | `SECURITY.md:160-166`, ADR 0005. |

**Não bloqueiam, mas importam:** ausência de RBAC/ABAC entre operadores (modelo
single-user por design, ADR 0001); retenção/purga automática inexistente;
RBAC real só se sair do modelo single-user.

### 3.4 UX de terminal controlado — CONCERNS (6,5/10)

**Dor atendida [O]:** tempo (fast-path <2 s com cookies — `launch-dialog.tsx:614-620`),
erros de login com receitas auto-reparadas, vazamento entre clientes evitado
por partição + allowlist + redaction de `code`/`state`/`authorization_id`,
certificado errado bloqueado por `eligibleCertificates` e `blockedLinkedCount`.

**Não resolvido [O]:** confiabilidade do "zero tela"; espera sem fila/ETA;
sessões por senha sem cobertura de boot; expiração do portal (30 min) sem toast;
nenhum bloqueio por inatividade; revogação em tempo real não visível.

**Achado crítico de honestidade [O]:** `src/app/sessions/page.tsx:70` afirma que
"Fechar uma sessão descarta os cookies e o storage", enquanto o toast da linha
56 e `USER_GUIDE.md:308` dizem o oposto. Num terminal representativo, texto de
interface incorreto é inaceitável.

**Outros [O]:** "Entrar sozinho" por padrão envia credencial sem revisão em ação
feita em nome do cliente; `phaseMessage()` inclui "em nome de X" **só no
boot-loader** — a representação some após a revelação; botão "Abrir o portal
mesmo assim" contradiz o *fail-closed*; erros de pt-BR no código (`Valido`,
`Padrao`, `Usuario`, `Conteudo`, `Avancar`, palavras sem acento); metadados em
10–11 px e alvos de ícone ~28–32 px abaixo do piso de 44 px.

### 3.5 QA e compliance — NO-GO (5,5/10)

**Testado de verdade [O]:** stress 15/15 com as métricas acima; E2E 7/7 em 4
execuções consecutivas; isolamento de `localStorage` entre clientes A/B;
allowlist; CSP/fronteira `require`/`process`; redaction com sentinels sem vazamento.

**Falso senso de segurança [O]:**
- Contagem de testes inconsistente: laudo de stress registra **497/497**, estudo
  de zero-tela registra **379 → 389 → 656/656**, README afirma **618**. Não há
  um único run ancorado a um hash de commit.
- E2E usa servidor mock **sem `requestCert: true`**: não prova mTLS fim-a-fim.
- Não há teste de lease/race de certificado, TTL ou limite de sessões por
  contribuinte.
- TSA real não exercitada (somente *fail-closed*); instalação/remoção no
  `Cert:\CurrentUser\My`, mTLS em portal `.gov.br` real, NSIS e atualizador fora
  de escopo.
- "APPROVED" cobre F1–F12 de **stress**, não os critérios bloqueantes de auditoria.

**"Zero tela" sem critério observável validado [O]:** não há assert de "zero
frames de T1/T2/T3e"; orçamento de 3–8 s (fast-path <2 s) foi proposto, nunca
medido; o próprio estudo encerra com "verificação manual pendente com A1 de
staging" e 11 incidentes em campo.

---

## 4. Contradições que precisam ser resolvidas (consenso dos avaliadores)

| # | Contradição | Lado A | Lado B | Ação |
| --- | --- | --- | --- | --- |
| C1 | Contagem de testes | README: 618 | stress 497; estudo 379→389→656 | fixar número por commit/release; publicar comando + hash |
| C2 | Mecanismo de ocultação | estudo: `setVisible(false)` | código: bounds 0×0 | documentar o implementado ou migrar com teste de compositor |
| C3 | Overlay de loading | dois estudos descrevem `loading-overlay.ts` | arquivo não é importado | atualizar estudos / remover código morto |
| C4 | Cookies ao fechar sessão | `sessions/page.tsx:70`: descarta | toast e guia: permanecem | corrigir texto e separar "Encerrar" de "Limpar dados" |
| C5 | Cadeia ICP-Brasil | estudo: manager valida | README/código: não valida | alinhar documento ao código |
| C6 | Consulta CNPJ opt-in | ADR 0007: opt-in | código envia `enabled:true` | decisão jurídica/ACG + alinhar ADR |
| C7 | Log append-only | comum dizer que não há | triggers `RAISE(ABORT)` existem | precisar: falta tamper-evidence, não write-protection |
| C8 | Limite de sessões | padrão 20, até 40 | RFB: 15 por contribuinte | reduzir e filar |
| C9 | Allowlist `.gov.br` | ADR 0006: qualquer `.gov.br` | código restringe a hosts de SSO | revisar ADR 0006 (correção foi correta) |

---

## 5. Plano de ação priorizado

### P0 — bloqueantes (antes de distribuir)

| ID | Ação | Critério de aceite |
| --- | --- | --- |
| P0-1 | **Validar A1 real** em portal real/homologação (Fase 5 do spike), com evidência de titular correto e `certificate.selected`. | GO de produção; sem isso, manter GO CONDICIONAL. |
| P0-2 | **Provar "zero tela" por gravação:** zero frames de T1/T2/T3e, revelação só em `authenticated`, exceções 2FA/captcha com banner. | 10 aberturas consecutivas de e-CAC e Redesim com A1 de staging, zero uso de "Abrir mesmo assim". |
| P0-3 | **Trilha com atribuição e integridade:** adicionar `actor_id`, `mandate_id`, `outcome`, `correlation_id`, protocolo do portal; hash chain canônico + verificação no boot + cópia somente-leitura. | Teste de `UPDATE`/`DELETE`/`DROP TRIGGER` detectado; 100% dos eventos sensíveis com campos preenchidos ou `n/a`. |
| P0-4 | **Bloqueio por inatividade com reautenticação** no `app:unlock` (fator do Windows). | Relógio simulado: após timeout, cofre inacessível sem credencial. |
| P0-5 | **Canal de patches:** URL de updates real, instalador assinado e build verificado. | `electron-builder.yml` com `publish` válido; assinatura verificada. |
| P0-6 | **Limite de sessões ≤15 por contribuinte**, com fila/reserva. | 16ª sessão bloqueada e auditada com mensagem acionável. |

### P1 — próximos (antes de operação profissional)

- Fixture HTML real da T1 + E2E com servidor HTTPS `requestCert: true`; publicar
  latência T1→T5 (p95 < 8 s, fast-path < 2 s) em `audit_events`.
- Lease/race de certificado: dois `sessions.open()` simultâneos para o mesmo
  par → exatamente um `reused:false`, outro `queued` com posição e TTL de 60 s.
- Representação persistente no header da sessão: "Você está no e-CAC em nome de
  **Cliente X**" e "Ação registrada na auditoria".
- Corrigir C4 (cookies), C5 (cadeia) e C6 (CNPJ) com critérios de aceite escritos.
- Acessibilidade: metadados ≥12 px, alvos ≥44 px, progresso com %, `axe` sem
  críticos; zero erros de acentuação em strings.
- CSP com nonce/hash em vez de `unsafe-inline`.

### P2 — endurecimento

- Runbooks por código de erro, toast "Sessão do portal expirou (30 min)", rollout
  por flag (`portal.zeroTela.ecac` → demais).
- Popups invisíveis até `authenticated`; fixture com NBSP/acentos no `postLogin`.
- Dashboard de uso de recursos (sem dados fiscais/credenciais) com aceite exibido;
  revogação visível em <2 s; retenção/purga automática; WORM/Object Lock.
- Mandato/procuração referenciado fora do cofre — decisão jurídica/AC.

---

## 6. Como usar esta avaliação

- **Para o produto:** trate P0 como definition-of-done do 0.2.0. Não anuncie
  "zero tela", "auditável" ou "seguro para escritório" antes de P0-2 e P0-3.
- **Para o vídeo promocional:** use apenas fatos verificáveis — 13 portais,
  cofre AES-256-GCM + DPAPI, sessões isoladas, PAdES com RFC 3161, 100% local,
  carga validada por stress. Evite "auditoria à prova de adulteração" e evite
  prometer "nunca mostra tela de login" sem a ressalva de captcha/2FA.
- **Para o comitê de release:** o veredito de QA é **NO-GO**; o de engenharia é
  **GO CONDICIONAL**. A diferença é intencional: carga e funcionalidade estão
  prontas, conformidade e evidência não.

---

## 7. Limitações desta avaliação

- Não houve execução de testes nesta sessão; as contagens e métricas são
  **reportadas** pelos documentos do repositório, não reproduzidas aqui.
- Não houve validação com certificado A1 real nem com portal `.gov.br` real.
- A avaliação de segurança é estática; não houve teste de penetração.
- Itens jurídicos (LGPD, validade de assinatura, mandato, retenção, TSA) exigem
  parecer de advogado/AC e não foram decididos aqui.
- As notas são sínteses dos avaliadores, não medições instrumentadas.

---

## Anexo — relatórios individuais

Os cinco relatórios completos foram produzidos no chat pelos agentes
especialistas `certificados-portais-gov`, `arquitetura-terminal`,
`seguranca-auditoria`, `ux-terminal-controlado` e `qa-compliance`. Suas
conclusões, evidências (arquivo:linha) e recomendações estão consolidadas acima;
as divergências entre eles estão registradas em §4 em vez de achadas.
