# Plano de Implementação — Módulo de Comunicação, Triagem e Entrega ao Cliente

> **Substituído.** Superado por [PLANO_V4_WHATSAPP_OFICIAL.md](PLANO_V4_WHATSAPP_OFICIAL.md)
> (v4.5); a v3.1 do WhatsApp Web também foi descartada e o Telegram saiu do produto. Mantido
> como registro da decisão anterior.

- **Data:** 30/nov/2026
- **Status:** Proposto — aguardando decisão do dono
- **Versão:** **2.7 (fechada para execução)** — Q7 assinada; Q6/Q9 decididas; verificação via bot, consentimento na 1ª oferta, WhatsApp cadastrável desde o MVP
- **Atualização 2.6 (nova):** **contatos no modal do cliente** — todo cliente precisa ter contatos de entrega cadastrados em seção própria dentro do modal do módulo de clientes (`ClientFormDialog`); `/comunicacao/canais` vira visão operacional (verificação/revogação), não a única entrada. Ver R19 e § 3.1.1.
- **UI/UX (novo):** proposta aprovada pelo time de design em [`UX_PROPOSTA.md`](UX_PROPOSTA.md) — 7 superfícies, matriz estado→ação, tokens `--pv-*`, validação de front e microcopy em pt-BR. Resumo executivo no [§ 4A](#4a-uiux--proposta-do-time-de-design).
- **Atualização 2.3:** **central de mensagens parametrizáveis** — o escritório edita os textos enviados ao cliente, com variáveis permitidas, preview, versionamento e auditoria. Ver [§ 3.10](#310-message_templates-e-message_template_versions-central-de-mensagens) e [T40–T45](#72-arquivos-de-teste).
- **Atualização 2.2:** **Q4 resolvida pelo dono — sem link, sem nuvem.** Entrega em duas fases: aviso + pergunta → consentimento explícito → PDF direto. Ver [§ 3.7](#37-delivery_consents-consentimento-do-cliente) e [FL10](#fl10--consentimento-do-cliente-aviso--sim--pdf).
- **Substitui:** v1 e v2.0 deste plano e a ADR 0010 v1
- **Correções aplicadas:** ver [`REVISAO_V2.md`](REVISAO_V2.md) — 18 achados (6 altos, 9 médios, 3 baixos)
- **Estado atual × inclusão sem regressão:** [`ESTADO_ATUAL_E_INCLUSAO.md`](ESTADO_ATUAL_E_INCLUSAO.md)
- **Decisões de arquitetura:** [`docs/adr/0010-comunicacao-e-entrega-clientes.md`](../adr/0010-comunicacao-e-entrega-clientes.md) v2

> Convenção desta versão: **FL1–FL10 = fluxos**; **F0–F5, F4.0/F4.1 = fases**. A v2 usava `F` para ambos e era ambígua.

---

## 0. Correções que mudaram o plano em relação à v2.0

| ID | Correção |
|---|---|
| R1 | T7 (assinatura de webhook) sai do gate de F1 e vai para F4.1 — o relay não existe em F1. |
| R2 | `provider_credentials` ganha `secret_enc`; `vault_ref` passa a ser rótulo AAD, não ponteiro para arquivo. |
| R3 | Eventos novos **precisam** usar builder encadeado — `appendAuditEvent()` não grava `auditChain`. |
| R4 | `edited_at` removido de `messages` (contradizia append-only). |
| R5 | `messages` ganha `status` e `provider_error_code` (o plano falava em "pending/failed" sem coluna). |
| R6 | `client_channels` ganha hash/expiração/tentativas de código de verificação. |
| R7 | 429 ganha teto de `rate_limit_retries` para não prender o job. |
| R8 | Fluxos renomeados FL1–FL10. |
| R9 | Q4 bloqueia código de F1; **Q7 bloqueia F0**; Q1 tem default; Q2/Q3 ficam em F4.0. |
| R10 | Gates por fase realinhados com a matriz de testes. |
| R11 | Promoção de remetente libera conversa, **não** entrega. |
| R12 | Exceção documentada para entrada de token no renderer. |
| R13 | F0 inclui spike de criptografia; default é cifragem de campo, não SQLCipher. |
| R14 | Invariante WhatsApp: `quarantine` apenas, nunca `messages` de atendimento. |
| R15 | Transição do `reviewBeforeSend` definida com aceite. |
| R16 | `communicationTriageEndpoint` exige HTTPS; flags de triagem validadas em conjunto. |
| R17/R18 | Eventos de auditoria faltantes; proibição documentada de deletar `obligation_deliveries`. |
| R19 (v2.6) | Contatos de entrega **no modal do cliente** — `client_channels` nasce no cadastro do cliente (`ClientFormDialog` + detalhe), não só em `/comunicacao/canais`. Sem canal verificado+consentido, a automação vai para `attention` com orientação de cadastro. |
| R20 (v2.7) | WhatsApp **cadastrável desde o MVP** (decisão do dono): modal mostra Telegram + WhatsApp; WhatsApp sem relay gera canal + quarentena, nunca envio — envio só em F4.1. |
| R21 (v2.7) | Verificação: **o bot envia o código** ao `external_id` no `upsert`/`resendCode`; operador coleta o código com o cliente fora da thread e digita em `verify`. Falha de envio do código → canal segue não-verificado, sem retry de documento. |
| R22 (v2.7) | `consent_at` do canal = **primeiro "sim"** (`delivery_consents.answer='yes'` preenche `client_channels.consent_at` se NULL + auditoria `client_channel.verified` não; é `consent_yes` encadeado). Sem passo extra no modal. |
| R23 (v2.7) | Q9 = **criar novos slots**: novo IPC `comms:templates:create` (`key` slug `^[a-z0-9._-]{3,64}$`, `channel`, `body`) + T51; slots custom usam `approval_status='not_required'` no Telegram e `pending` no WhatsApp. |

### Atualização v2.2 — decisão do dono sobre Q4 (link vs PDF)

**Pergunta do dono:** se fosse enviar link, onde ele ficaria hospedado, já que o software não é cloud?

**Resposta:** não há onde. Um link utilizável exigiria (a) storage público na nuvem — quebra ADR 0001 e cria cópia de documento fiscal fora do cofre — ou (b) expor a estação do escritório por tunnel/NAT, pior ainda. **Link rejeitado por arquitetura, não só por preferência.**

**Decisão (Q4 resolvida):** o bot **não envia link**. Ele avisa o cliente e pergunta:

> "O escritório enviou documentos para você. Quer receber aqui?"

Se o cliente responder **sim**, o PDF é enviado diretamente pelo provider; se responder **não** ou não responder, nada é enviado e o job é encerrado com registro.

Isso transforma a entrega em **duas fases com consentimento** (detalhado em § 3.9 e FL10). Efeito colateral positivo: a resposta do cliente abre a janela de 24 h da WhatsApp Cloud API, permitindo o envio do documento em texto livre sem template de mídia aprovado — **desde que o envio ocorra logo após a resposta**.

---

## 1. Objetivo e escopo

### Objetivo do dono (verbatim)

> "O módulo vai ser possível o escritório conversar com o cliente. Porém vai fazer o envio das documentações. Protocolou uma documentação? Dá baixa no sistema e envia para o cliente em sequência."

> "Quero um bot para triar atendimento. Um que não seja o do próprio WhatsApp."

### Entregável final

Um módulo **opt-in** que:

1. Recebe mensagens de clientes por **Telegram** (MVP) e **WhatsApp** (somente redirecionamento).
2. Tria cada mensagem recebida (intenção, urgência, `requires_human`) com `TriageService` plugável — resposta automática **opcional** só para baixa ambiguidade.
3. Mostra conversas em caixa de entrada por cliente, com autoria registrada (`actorId`).
4. Fecha a esteira: ao protocolar e dar baixa, enfileira um aviso ao cliente; **só envia o PDF após o cliente responder "sim"**, com retry, dedupe e confirmação — sem link e sem nuvem.
5. Integra com notificações nativas de Windows, macOS e Linux; o clique abre conversa ou fila.
6. Deixa prova local auditável **na cadeia existente**, sem expor conteúdo, protocolo ou valores extraídos.
7. Não executa nenhuma lógica de negócio no WhatsApp.

### Fora de escopo

Grupos, áudio, vídeo, stickers, status; LLM embutido no produto; leitura/classificação de anexos; sincronização entre estações; substituição da Central de Avisos; atendimento completo pelo WhatsApp; ponte não oficial (Baileys/WAHA) em produção.

---

## 2. Arquitetura alvo

```
                      ┌──────────────────────────────────────────────┐
                      │ Main (Electron) — único dono da rede         │
  Telegram API ←─ long polling ─┐                                    │
  WhatsApp relay → WSS ─────────┤                                    │
                                ▼                                    │
                 CommunicationProvider (interface)                   │
                   ├─ telegram.ts        (MVP, atendimento)           │
                   ├─ whatsapp-redirect.ts (F4.1, só convite)         │
                   └─ fake.ts            (testes)                     │
                                │                                    │
        ┌───────────────────────┼───────────────────────┐            │
        ▼                       ▼                       ▼            │
  dispatcher.ts           triage.ts             native-notifier.ts   │
  (fila/lease/FIFO)   (TriageService)          (Notification SO)     │
        │                       │                       │            │
        │        ┌──────────────┴──────────────┐        │            │
        │        ▼                             ▼        │            │
        │     rules.ts (default)         n8n.ts (opt-in) │            │
        │        │                             │        │            │
        └────────────── broadcasts IPC ─────────┴────────┘            │
                                ▼                                    │
 preload → React Query → Inbox / Conversa / Fila / Quarentena          │
                                                                      │
 registerProtocol() ─ decorator em container.ts ─► client_delivery_jobs
 (inalterado)                                                         │
                                                                      │
 vault/key-store.ts (chave mestra) → VaultService → secret_enc/body_enc│
```

**Fronteira de confiança**

- Renderer nunca lê token, segredo de webhook, caminho de arquivo nem `fs`. **Única exceção:** digitação transiente do token no formulário de configuração (R12) — sem persistência em estado, sem log, sem devolução no retorno do IPC.
- Todo payload IPC passa por `handle()` com Zod + `assertTrustedSender` (`ipc/index.ts:333–348`).
- Caminho de documento vira HMAC `files:<rootId>:<hmac16>` ou upload no provider.
- `TriageService` recebe `conversationRef = HMAC(masterKey, conversationId)`, texto redigido e até 5 mensagens de histórico — nunca `clientId`, caminho ou PDF. O mapeamento pseudônimo→conversa fica local.

---

## 3. Modelo de dados — Migration 14 (completa, única)

`electron/main/db/migrations.ts`, `version: 14`. Todas as tabelas abaixo entram juntas (R2, R4, R5, R6, R7 aplicados).

### 3.1 `client_channels`

```sql
CREATE TABLE IF NOT EXISTS client_channels (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('telegram','whatsapp')),
  external_id TEXT NOT NULL,
  label TEXT,
  consent_at TEXT,
  verified_at TEXT,
  revoked_at TEXT,
  revoke_reason TEXT,
  verify_code_hash TEXT,                         -- R6: hash, nunca código em claro
  verify_code_expires_at TEXT,
  verify_attempts INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_channels_unique
  ON client_channels(client_id, provider, external_id);
CREATE UNIQUE INDEX IF NOT EXISTS client_channels_external_unique
  ON client_channels(provider, external_id);
CREATE INDEX IF NOT EXISTS client_channels_enabled_idx
  ON client_channels(provider, enabled, verified_at);
```

### 3.1.1 Origem dos canais — modal do cliente (v2.6, exigência do dono)

Todo cliente que recebe documento via automação **precisa ter ao menos 1 contato de entrega** (`client_channels`) cadastrado em seção própria do modal do módulo de clientes.

- **Entrada primária:** `src/components/clients/client-form-dialog.tsx` + `client-form.tsx` ganham a seção **"Contatos de entrega"** (novo `ClientCommunicationSection.tsx`), visível só com `communicationModuleEnabled=true`. Campos: `provider ∈ telegram|whatsapp` (v2.7: **ambos desde o MVP**; WhatsApp sem relay só cadastra + quarentena, sem envio até F4.1), `external_id` (username/chat-id ou número), `label` (ex. "Financeiro"). Reusa os mesmos IPC `comms:channels:*` (upsert/verify/resendCode/revoke/test via `credentials:test`).
- **Verificação via bot (v2.7 — R21):** `upsert`/`resendCode` geram código (hash em `verify_code_hash`, expira 24 h, máx. 3 tentativas) e o Main envia via `provider.sendText` ao `external_id`; operador confirma o recebimento com o cliente e digita em `verify`. Falha de envio do código mantém canal não-verificado, sem efeito na baixa.
- **Visão operacional:** `/comunicacao/canais` continua existindo para verificação em lote, revogação, teste de conexão e fila de `attention` — mas **não é a única entrada**.
- **Regra de automação:** `enqueueClientDelivery()` sem canal elegível (`verified_at + consent_at + enabled=1`) → job `attention` com `channel_unverified` e CTA "Vincular canal" que abre o cadastro no contexto do cliente. Nenhum PDF sai sem esse pré-requisito.
- **`clients.phone/email` existentes não viram canal automaticamente** — são dados cadastrais; canal de entrega exige verificação de posse (código 6 dígitos) + consentimento. Opcional: sugerir `phone` como `external_id` inicial do WhatsApp, mas ainda exige verify.

### 3.2 `conversations`

```sql
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('telegram','whatsapp')),
  external_id TEXT NOT NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  display_name TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_message_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','archived','quarantine')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS conversations_external_unique
  ON conversations(provider, external_id);
CREATE INDEX IF NOT EXISTS conversations_client_idx ON conversations(client_id, last_message_at);
CREATE INDEX IF NOT EXISTS conversations_status_idx ON conversations(status, last_message_at);
```

**Invariante (R14):** linhas com `provider='whatsapp'` existem **somente** com `status='quarantine'`. Nunca viram `open`, nunca geram `messages` de atendimento. O que WhatsApp faz é redirecionar (FL9).

### 3.3 `messages` (append-only)

```sql
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  origin TEXT NOT NULL CHECK (origin IN ('system','operator','triage')),
  kind TEXT NOT NULL CHECK (kind IN ('text','document')),
  body TEXT,                                     -- NULL quando body_enc preenchido
  body_enc TEXT,                                 -- R13: AES-GCM via VaultService
  file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  delivery_id TEXT REFERENCES obligation_deliveries(id) ON DELETE SET NULL,
  reply_to_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  provider_message_id TEXT,
  actor_id TEXT,
  client_message_id TEXT,
  triage_intent TEXT,
  triage_urgency TEXT,
  status TEXT NOT NULL DEFAULT 'sent'            -- R5
    CHECK (status IN ('pending','sending','sent','failed')),
  provider_error_code TEXT,                      -- R5
  provider_status TEXT,                          -- v2.2: sent/delivered/read/failed (WhatsApp)
  sent_at TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_provider_id_unique
  ON messages(provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS messages_client_id_unique
  ON messages(client_message_id) WHERE client_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_delivery_idx
  ON messages(delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS messages_triage_idx ON messages(triage_intent, triage_urgency);
```

`origin='triage'` é distinto de `system` (esteira) e `operator` (humano). **Sem `edited_at` (R4):** correção de texto, se existir, é nova mensagem com `reply_to_message_id`.

**`delivery_id` em `messages` (v2.5 — correção):** índice não-único, não UNIQUE. O FL10 grava **duas** mensagens por entrega (confirmação `consent.thanks` + documento `kind='document'`); um UNIQUE impediria a segunda. Dedupe continua por `provider_message_id` + `client_message_id`. `client_delivery_jobs.message_id` aponta para a mensagem de **documento**; a oferta fica em `delivery_consents.offer_message_id`.

### 3.4 `client_delivery_jobs` (outbox)

```sql
CREATE TABLE IF NOT EXISTS client_delivery_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_id TEXT NOT NULL REFERENCES obligation_deliveries(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  file_id TEXT NOT NULL REFERENCES document_files(id) ON DELETE CASCADE,
  competence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','review','offering','awaiting_consent',
                      'sending','sent','failed','dead','declined','expired','attention')),
  attempts INTEGER NOT NULL DEFAULT 0,
  rate_limit_retries INTEGER NOT NULL DEFAULT 0,  -- R7
  lease_until TEXT,
  last_error_code TEXT,
  size_bytes INTEGER,
  provider_rate_limit_until TEXT,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS client_delivery_jobs_delivery_unique
  ON client_delivery_jobs(delivery_id);
CREATE INDEX IF NOT EXISTS client_delivery_jobs_status_lease_idx
  ON client_delivery_jobs(status, lease_until);
CREATE INDEX IF NOT EXISTS client_delivery_jobs_client_idx
  ON client_delivery_jobs(client_id, created_at);
```

**`last_error_code` (v2.4, corrigido v2.5):** é a chave da CTA da UI em `attention` — enum obrigatório em `snake_lower`: `channel_unverified`, `channel_revoked`, `file_unavailable`, `template_invalid`, `template_pending`, `consent_required`, `file_too_large`, `rate_limited`, `auth_invalid`, `network_offline`. O Main preenche; o renderer converte para o código de exibição (`toUiCode()` = `toUpperCase()`) e traduz para texto legível (dicionário em `UX_PROPOSTA.md` § 5), nunca stack trace. `messages.provider_error_code` usa o mesmo enum.

**`message_id` (v2.5):** aponta para a mensagem de **documento** (`kind='document'`). A oferta é rastreada em `delivery_consents.offer_message_id`. Nunca apontar para a confirmação `consent.thanks`.

**`size_bytes` (v2.5):** limite `MAX_DOCUMENT_BYTES = 48 * 1024 * 1024` (48 MB — abaixo do teto de 50 MB do Telegram Bot API, com margem para caption). Acima disso o job nasce `failed` com `file_too_large`, sem consumir retry (T20).

**R18:** `obligation_deliveries` nunca é deletada; o `ON DELETE CASCADE` existe apenas para integridade referencial, não como rotina de limpeza.

### 3.5 `provider_credentials` (corrigida — R2)

```sql
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider TEXT PRIMARY KEY NOT NULL CHECK (provider IN ('telegram','whatsapp')),
  kind TEXT NOT NULL CHECK (kind IN ('bot_token','webhook_secret','phone_number_id')),
  secret_enc TEXT NOT NULL,                      -- vault.encryptString(secret, 'comms:credential:v1')
  vault_ref TEXT NOT NULL,                       -- RÓTULO de domínio/AAD, não caminho de chave
  metadata_json TEXT,                            -- { botUsername, phoneNumberId } — nunca o segredo
  configured_at TEXT NOT NULL,
  verified_at TEXT,
  updated_at TEXT NOT NULL
);
```

`SafeStorageKeyStore` guarda só a chave mestra (`vault.key`); `VaultService` faz cifrar/decifrar com AAD. Não existe "chave nomeada" no cofre — daí a correção.

### 3.6 `pending_senders`

```sql
CREATE TABLE IF NOT EXISTS pending_senders (
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  display_name TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0,
  auto_replied_at TEXT,
  promoted_at TEXT,
  PRIMARY KEY (provider, external_id)
);
```

**R11:** promover cria `client_channel` com `verified_at = NULL` e move a conversa para `open` — **isso libera conversa, não entrega**. Para envio de documento exigem-se `consent_at`, `verified_at` e `enabled = 1`.

### 3.7 `delivery_consents` — consentimento do cliente (v2.2)

```sql
CREATE TABLE IF NOT EXISTS delivery_consents (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL UNIQUE REFERENCES client_delivery_jobs(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL, -- v2.5: canal usado na oferta
  provider TEXT NOT NULL CHECK (provider IN ('telegram','whatsapp')),
  external_id TEXT NOT NULL,              -- DEVE casar com client_channels verificado
  offered_at TEXT NOT NULL,
  offer_message_id TEXT,
  consent_expires_at TEXT NOT NULL,       -- 24 h fixo (v2.5: sem setting; mudar exige migration)
  answered_at TEXT,
  answer TEXT CHECK (answer IN ('yes','no')),
  answer_message_id TEXT UNIQUE,          -- dedupe do "sim"/"não" reenviado
  created_at TEXT NOT NULL
);
-- no máximo UMA oferta pendente por cliente por vez:
CREATE UNIQUE INDEX IF NOT EXISTS delivery_consents_one_pending_per_client
  ON delivery_consents(job_id) WHERE answered_at IS NULL;
CREATE INDEX IF NOT EXISTS delivery_consents_expiry_idx ON delivery_consents(consent_expires_at);
```

O índice parcial acima é insuficiente para garantir "um por cliente" (ele é por job); a garantia real é uma **constraint lógica no enqueue**: antes de abrir uma oferta, verificar se já existe `awaiting_consent` para o `client_id`; se houver, o novo job entra na fila atrás, sem nova pergunta. Isso evita ambiguidade quando o cliente responde "sim" — a resposta sempre se refere a **uma única** oferta. Coberta por T49 (v2.5).

**Regras do consentimento**

- A resposta só é válida se `provider + external_id` casarem com o **mesmo canal (`channel_id`) usado na oferta** — que deve estar **verificado, habilitado e com `consent_at`** — e se o `client_id` for o mesmo do job. "Sim" vindo de outro número do mesmo cliente, ou de desconhecido, vai para quarentena (FL4) e **nunca** dispara PDF.
- **Primeiro "sim" preenche `consent_at` (v2.7 — R22):** se `client_channels.consent_at IS NULL` e `answer='yes'` no canal da oferta, o Main preenche `consent_at=now` no canal + auditoria encadeada. Ofertas seguintes usam o consentimento já gravado.
- `answer_message_id` UNIQUE + dedupe por `providerMessageId` impedem que um "sim" repetido gere dois envios.
- `consent_expires_at` vencido → job `expired`; operador pode reofertar (`comms:deliveries:offer`), com nova auditoria.
- `answer='no'` → job `declined`, sem retry. Nenhum PDF é enviado contra a vontade do cliente.
- A oferta e a resposta entram na trilha encadeada: `client_delivery.offered`, `client_delivery.consent_yes`, `client_delivery.consent_no`, `client_delivery.consent_reminded` (reoferta), `client_delivery.expired`, `client_delivery.declined`.

**Integridade do arquivo no momento do envio:** o dispatcher revalida `document_files.sha256`, tamanho e existência antes do upload. Se o arquivo foi purgado pela retenção, o job vai para `attention` com "arquivo indisponível" — nunca envia versão divergente.

**O que significa "sucesso" (sem prometer leitura):** `messages.status='sent'` + `providerMessageId` = **o provider aceitou o envio**. No WhatsApp, o webhook de status (`delivered`/`read`) é persistido em `messages.provider_status`; falha reportada gera alerta. **Telegram Bot API não fornece comprovante de entrega/leitura** — lá, "sucesso" é apenas aceitação pela API. Essa limitação será documentada em `SUPPORT.md`; o produto não dirá ao operador "cliente leu".

### 3.8 Settings (em `shared/settings.ts`, padrão `filesModuleEnabled`)

| Chave | Default | Finalidade |
|---|---|---|
| `communicationModuleEnabled` | `false` | Desliga tudo; fila preservada; inbound descartado com auditoria. Única chave editável em `/settings`; demais em `/comunicacao/configuracao` |
| `communicationChannelDefault` | `'telegram'` | Desempate quando o cliente tem >1 canal verificado+elegível; com 1 canal, usa esse; sem canal elegível → `attention` |
| `communicationTriageEnabled` | `false` | Liga `TriageService`; desligado = humano direto |
| `communicationTriageAutoReply` | `false` | Exige `communicationTriageEnabled=true` e `confidence ≥ 0.85` |
| `communicationReviewBeforeSend` | `true` (F1–F3) | Jobs nascem em `review`; transição em F5 (R15) |
| `communicationNotifyContent` | `false` | Mostrar trecho no alerta — desaconselhado; nunca protocolo/valor |
| `communicationRetentionDays` | `90` | Base do purge (execução em F5); purge nunca toca auditoria nem `delivery_consents` com prova pendente |
| `communicationTriageEndpoint` | `null` | URL **HTTPS** do n8n; `null` = `rules.ts` local; não-`null` = `n8n.ts` (validado por Zod + teste de conexão) |
| `communicationEncryptMessages` | `true` | `true` = grava `body_enc` (AES-GCM) e `body=NULL`; `false` = grava `body` em claro (só para debug local) |

Tokens e segredos **nunca** em settings — apenas cifrados em `provider_credentials.secret_enc`.

**`consent_expires_at` (v2.5):** fixo em 24 h nesta versão — sem chave de setting. Torná-lo configurável exige migration + teste de expiração; fora do MVP.

### 3.9 Auditoria — cadeia existente (corrigida — R3, R17)

Existem **dois** caminhos no código:

| Caminho | Grava `auditChain`? | Uso |
|---|---|---|
| `appendAuditEvent()` (`db/repositories/audit.ts:26`) | **Não** | eventos simples do app |
| `appendFileAuditEvent()` (`files/audit.ts:228`) | **Sim** — `audit_events` + `audit_event_meta` + `audit_chain` | trilha encadeada validada por `verifyChain()` |

**Decisão:** todos os eventos do módulo usam `appendCommunicationAuditEvent()`, que espelha `appendFileAuditEvent()` e grava as três tabelas. Nenhum evento novo pode usar `appendAuditEvent()`, senão fica invisível ao `verifyChain()`.

Allowlist de metadata — reutilizar os campos já aceitos por `eventMetadata()` (`files/audit.ts:168–181`): `clientId`, `obligationId`, `templateId`, `competence`, `resource`, `sha256`, `outcome`, `errorCode`, `correlationId`, `actorType`. Intenção/urgência entram em `intent`/`urgency` **somente após estender a allowlist em F1, antes do primeiro evento**.

Eventos: `client_channel.created/verified/revoked`, `pending_sender.promoted`, `pending_sender.auto_replied`, `message.received/sent/autoreplied`, `triage.classified/failed`, `client_delivery.queued/approved/channel_linked/offered/consent_yes/consent_no/consent_reminded/declined/expired/sent/failed/retried`, `whatsapp.redirected`, `message_template.updated`, `message_template.restored`.

Campos obrigatórios: `actorId`, `actorType ∈ {'operator','system','triage'}`, `outcome`, `correlationId`, `mandateId` quando aplicável, `resource` em HMAC, `sha256` quando houver arquivo. **Nunca** `body`, protocolo, valores extraídos ou caminho em claro.

### 3.10 `message_templates` e `message_template_versions` — central de mensagens

O texto enviado ao cliente **não fica no código**. Fica em tabela, editável pelo escritório, com versão e auditoria — o mesmo padrão de "conteúdo parametrizável" já usado para receitas e configurações.

```sql
CREATE TABLE IF NOT EXISTS message_templates (
  key TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL DEFAULT 'any' CHECK (channel IN ('any','telegram','whatsapp')),
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  approval_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required','pending','approved','rejected')),
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS message_template_versions (
  id TEXT PRIMARY KEY NOT NULL,
  template_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'any',
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  changed_at TEXT NOT NULL,
  changed_by TEXT,
  outcome TEXT NOT NULL,
  UNIQUE (template_key, version)
);
```

**Slots fixos (editáveis, não removíveis)** — o dono edita o texto, não cria novos gatilhos (decisão de segurança; Q9 só se quiser slots arbitrários — ver go/no-go):

| `key` | Onde é usado | `channel` seed |
|---|---|---|
| `delivery.offer` | FL2 — pergunta "quer receber aqui?" | `any` |
| `consent.thanks` | FL10 — resposta ao "sim" antes do PDF | `any` |
| `consent.declined_ack` | FL10 — resposta ao "não" | `any` |
| `consent.reminder` | FL10 — reoferta após expiração | `any` |
| `unknown.sender.auto_reply` | FL4 — remetente fora da allowlist | `any` |
| `triage.fallback` | FL8 — triagem falhou / caso ambíguo | `any` |
| `whatsapp.redirect` | FL9 — convite para o Telegram | `whatsapp` |

**`{{link_bot}}` (v2.5 — esclarecimento de proposta):** é o link público do **bot do escritório** (`t.me/...`), necessário ao redirecionamento FL9. Não é link de documento e não viola Q4 (que rejeita link de arquivo). Nenhum outro link é permitido em nenhum slot.

**Variáveis permitidas** (substituição por allowlist no Main): `{{cliente}}`, `{{obrigacao}}`, `{{competencia}}`, `{{escritorio}}` (já existente em `settings.office`), `{{link_bot}}` (link público do bot — never link de documento), `{{prazo}}`.

**Variáveis proibidas e rejeitadas na gravação:** `protocolo`, `valor`, `cpf`, `cnpj`, `caminho`, `arquivo`, qualquer token não listado. Nenhum valor extraído de PDF entra em mensagem.

**Validação ao salvar:** corpo não vazio; limites por canal (Telegram 4096 caracteres; WhatsApp conforme template aprovado); sem caracteres de controle; tokens desconhecidos rejeitados; `consent.thanks`/`delivery.offer` não podem conter link além de `{{link_bot}}`.

**Comportamento:**

- Textos padrão são semeados em F1 e **não podem ser apagados**, apenas editados — nunca existe "mensagem faltando" no envio.
- Salvar cria nova versão em `message_template_versions` e evento `message_template.updated` na cadeia; `comms:templates:restore` reativa versão anterior (auditado).
- `renderTemplate(key, vars)` roda **no Main**: substitui só variáveis da allowlist e grava o texto renderizado em `messages.body`/`body_enc` — é a prova do que foi enviado.
- Falha de renderização (token inválido, template vazio) → job `attention`, nunca envio com texto genérico improvável.
- **WhatsApp:** edição de `delivery.offer`/`whatsapp.redirect`/`consent.*` muda `approval_status` para `pending` e exige reenvio do template para aprovação da Meta antes de voltar a `approved`. A central mostra esse estado; enquanto `pending`, o adaptador usa o último template aprovado ou não envia (fail-closed).

**Central de mensagens (UI):** `src/app/comunicacao/mensagens/page.tsx` — lista de slots, editor com botões de variáveis, prévia ao vivo com dados de exemplo, validação, histórico de versões, restaurar e "testar mensagem" (envio para chat de homologação).

---

## 4. Contratos IPC e bridge

### 4.1 Canais novos (`shared/contracts.ts`)

| Canal | Payload → retorno |
|---|---|
| `comms:channels:list` | `{ clientId? }` → canais |
| `comms:channels:upsert` | `{ clientId, provider, externalId, label }` → canal |
| `comms:channels:verify` | `{ channelId, code }` → canal |
| `comms:channels:resendCode` | `{ channelId }` → canal (novo código, 24 h, máx. 3 tentativas) |
| `comms:channels:revoke` | `{ channelId, reason }` → void |
| `comms:conversations:list` | `{ status?, clientId?, before? }` → conversas |
| `comms:conversations:linkClient` | `{ conversationId, clientId }` → conversa |
| `comms:conversations:markRead` | `{ conversationId }` → void |
| `comms:messages:list` | `{ conversationId, before? }` → mensagens |
| `comms:messages:send` | `{ conversationId, clientMessageId, text }` → mensagem (com `status`); Main rejeita com `CONSENT_REQUIRED` lógico (`conversation.client_id IS NULL` → `CHANNEL_UNVERIFIED`) sem tocar no provider |
| `comms:deliveries:list` | `{ status?, clientId? }` → jobs |
| `comms:deliveries:retry` | `{ jobId }` → job (só `failed`/`dead`; `sent`/`declined`/`expired` rejeitados) |
| `comms:deliveries:approve` | `{ jobId }` → job (`review → queued`; exige canal elegível, senão `review → attention`) |
| `comms:deliveries:linkChannel` | `{ jobId, channelId }` → job (`attention → queued`; **exige canal com `verified_at + consent_at + enabled=1`** — R11) |
| `comms:deliveries:offer` | `{ jobId }` → job (v2.2: reenvia a pergunta; `expired|declined|awaiting_consent → awaiting_consent` com nova oferta; nunca cria PDF direto) |
| `comms:deliveries:decline` | `{ jobId }` → job (só `awaiting_consent → declined`; registro manual de recusa informada pelo cliente) |
| `comms:credentials:upsert` | `{ provider, kind, secret, metadata }` → void (cifra no Main) |
| `comms:credentials:test` | `{ provider }` → `{ ok, errorCode? }` (`errorCode` no enum `last_error_code`) |
| `comms:pending:list` | `{}` → remetentes em quarentena |
| `comms:pending:promote` | `{ provider, externalId, clientId }` → canal (cria com `verified_at=NULL`; libera conversa, não entrega — R11) |
| `comms:triage:configure` | `{ enabled, autoReply, endpoint? }` → void (Zod cruza flags: `autoReply` exige `enabled`; `endpoint` exige `https://`) |
| `comms:templates:list` | `{}` → slots com versão ativa e status de aprovação |
| `comms:templates:create` | `{ key, channel?, body }` → template (v2.7 — Q9: `key` slug `^[a-z0-9._-]{3,64}$`, não colide com os 7 fixos; valida allowlist/links/limites; `approval_status='pending'` se `channel='whatsapp'`, senão `not_required`) |
| `comms:templates:update` | `{ key, body }` → template (valida + versiona + audita; grava `channel + approval_status` no histórico) |
| `comms:templates:preview` | `{ key, sample }` → texto renderizado (sem envio, só dados de exemplo) |
| `comms:templates:test` | `{ key }` → void (v2.5: envia texto do slot ao **chat de homologação**; nunca cria job/mensagem de cliente; bloqueado se `approval_status='pending'`) |
| `comms:templates:history` | `{ key }` → versões |
| `comms:templates:restore` | `{ key, version }` → template (auditado; nova versão, nunca reuso de número) |

Eventos de estado (invalidação React Query — 5): `comms:messages:new`, `comms:conversations:changed`, `comms:deliveries:changed`, `comms:consent:changed` (`{ jobId, answer }`), `comms:templates:changed` (`{ key, version }`). Eventos de navegação (abrir via clique em notificação — 2, sem invalidação): `comms:openConversation` (`{ conversationId }`), `comms:openDeliveryQueue` (`{ jobId }`).

### 4.2 Bridge e renderer

- `electron/preload/index.ts`: novos métodos em `events` e na API tipada, via `call()`/`subscribe()`.
- `shared/contracts.ts`: estender `AurumBitPortalApi` e `AurumBitPortalEvents` — atualizar mocks tipados no mesmo commit.
- `src/lib/communication-queries.ts`: `useConversations`, `useMessages`, `useDeliveryQueue`, `useChannels`, `usePendingSenders`, `useCredentials`, `useTemplates`, `useCommsInvalidate()` (vive no lib, não em components — v2.5).
- `src/components/clients/ClientCommunicationSection.tsx` (v2.6 — novo, no módulo de clientes): seção "Contatos de entrega" dentro de `ClientFormDialog` + detalhe do cliente; gated por `communicationModuleEnabled`; lista canais do `clientId`, cria/verifica/reenvia código/revoga via `comms:channels:*`; mostra badges verificado/consentido separados e CTA "Verificar" inline.
- Rotas (v2.4 — IA canônica em `UX_PROPOSTA.md` § 2 + v2.6): `src/app/comunicacao/page.tsx` (inbox + conversa), `entregas/page.tsx`, `canais/page.tsx` (visão operacional), `quarentena/page.tsx`, `mensagens/page.tsx` (central), `configuracao/page.tsx` (provider + triagem). `/settings` mantém apenas o switch global.
- `src/components/communication/`: `inbox.tsx`, `conversation-panel.tsx`, `delivery-queue.tsx`, `channel-dialog.tsx`, `provider-settings.tsx`, `pending-senders.tsx`, `triage-settings.tsx`, `message-templates.tsx`, sub-navegação por abas; EmptyState/Alert/dialogs seguem `src/components/ui/*`.

---

## 4A. UI/UX — proposta do time de design

Especificação completa em [`UX_PROPOSTA.md`](UX_PROPOSTA.md). Resumo executivo:

### Princípios

1. **Lista branca, não navegador livre** — só clientes/canais/remetentes reconhecidos; desconhecido vai para quarentena.
2. **Representação explícita** — cabeçalho fixo: "Você está respondendo ao cliente X pelo Telegram — esta ação será registrada".
3. **Dupla porta para entrega** — `verified_at` **e** `consent_at` **e** `enabled`; promover remetente libera conversa, não entrega.
4. **Nenhum estado sem próximo passo** — os 11 estados da fila têm ação primária e secundária (matriz no § 4 do `UX_PROPOSTA.md`).
5. **Append-only** — sem "excluir mensagem"; correção gera nova mensagem ou nova versão de template.
6. **Notificação é sinal, não conteúdo** — sem corpo/protocolo/valor; Central de Avisos existente permanece intacta.
7. **Teclado primeiro, destrutivo com confirmação** — `Ctrl+Enter` envia, `Escape` devolve foco, foco lavanda nunca removido.

### Arquitetura de informação (canônica)

| Rota | Conteúdo |
|---|---|
| `/comunicacao` | Inbox + painel de conversa (split, `fullHeight`) |
| `/comunicacao/entregas` | Fila de entregas |
| `/comunicacao/canais` | Canais do cliente |
| `/comunicacao/quarentena` | Remetentes pendentes |
| `/comunicacao/mensagens` | Central de mensagens |
| `/comunicacao/configuracao` | Provedor + triagem + revisão + retenção |
| `/settings` | **Somente** o switch global + link para `/comunicacao/configuracao` |

**Nav:** item "Comunicação" entra na seção Trabalho, depois de Arquivos, com o mesmo padrão `filesNavItem` e badge de não lidos (`--pv-accent-solid`). `isActive()` com `startsWith` já cobre as sub-rotas.

**Sub-navegação:** abas Radix com contagens de "entregas que exigem ação" e "quarentena" (-zero some).

**Realtime:** um `useCommsInvalidate()` assina os 5 eventos `comms:*` e invalida só as chaves afetadas; nenhuma inscrição com a flag off.

### Visual

Tokens existentes apenas: urgência alta = `--pv-warning` (não vermelho), atenção/dead = tint + borda + ícone + texto (nunca só cor), origem `system`/`operator`/`triage` = `--pv-info` / `--pv-accent` / --pv-accent-2 (teal). Aliases sem hex novo (`--pv-triage-soft`, `--pv-thread-in`, `--pv-thread-out`). Motion reaproveita `pv-page-transition`, `pv-stagger`, `pv-anim-check-pop`, `pv-pressable`, com `prefers-reduced-motion`. Dicionário de erros legíveis substitui stack trace na tela.

### Central de mensagens — microcopy padrão (seeds em F1)

| Slot | Texto inicial |
|---|---|
| `delivery.offer` | "Olá, {{cliente}}. O escritório {{escritorio}} preparou documentos de {{obrigacao}} ({{competencia}}). Quer receber aqui? Responda apenas 'sim' ou 'não'." |
| `consent.thanks` | "Recebido, {{cliente}}. Enviamos os documentos de {{obrigacao}} ({{competencia}}). Se algo parecer estranho, fale com o {{escritorio}}." |
| `consent.declined_ack` | "Tudo bem, {{cliente}}. Não enviamos nada. Se mudar de ideia, responda até {{prazo}}." |
| `consent.reminder` | "Olá, {{cliente}}. Ainda quer receber os documentos de {{obrigacao}} ({{competencia}}) do {{escritorio}}? Responda 'sim' ou 'não' até {{prazo}}." |
| `unknown.sender.auto_reply` | "Olá. Este é o atendimento do {{escritorio}}. Não reconhecemos seu contato ainda. Informe seu nome para direcionarmos." |
| `triage.fallback` | "Obrigado, {{cliente}}. Encaminhamos sua mensagem sobre {{obrigacao}} a uma pessoa do {{escritorio}}. Responderemos em breve." |
| `whatsapp.redirect` | "Olá! Atendemos pelo Telegram. Fale com o {{escritorio}} aqui: {{link_bot}}." |

Prévia sempre com **dados de exemplo** ("Maria Silva", "DAS", "12/2026", "AurumBit Contábil"); botão "Inserir variável" preserva cursor; contador de caracteres; histórico com restore via `AlertDialog` — nunca "excluir versão".

### Decisões de integração levantadas pelo time de design (resolvidas)

1. **Configuração consolidada em `/comunicacao/configuracao`** — `/settings` fica só com o switch global. Evita dois formulários de provider/triagem.
2. **`last_error_code` passa a ser a chave da CTA de `attention`** — enum obrigatório: `channel_unverified`, `channel_revoked`, `file_unavailable`, `template_invalid`, `template_pending`, `consent_required`, `file_too_large`, `rate_limited`, `auth_invalid`, `network_offline`. A UI escolhe "Vincular canal", "Corrigir mensagem" etc. por esse código; o Main preenche.
3. **Reenvio de código de verificação ganha canal próprio** `comms:channels:resendCode` — o contrato anterior só expunha `verify`; `upsert` não deve ser sobrecarregado.

### Validação de front

18 regras antes de chamar o IPC — lista completa em `UX_PROPOSTA.md` § 8. Destaques: anti duplo clique até o evento de confirmação, mesmo `clientMessageId` no retry, bloqueio de URLs exceto `{{link_bot}}`, token de 6 dígitos, `linkChannel` só com canais elegíveis, desabilitar Testar quando `approval_status='pending'`.

---

## 5. Fluxos (FL1–FL10)

**Regra transversal (v2.3):** toda mensagem enviada ao cliente é renderizada a partir de um slot da central (§ 3.10), nunca de texto fixo no código. O texto efetivamente enviado fica em `messages.body`/`body_enc`.

### FL1 — Protocolar → baixa → enfileirar

1. Operador confirma protocolo em `registerProtocol()` (modo `direct` inalterado).
2. `createRegisterDelivery()` grava `obligation_deliveries`.
3. Decorator em `createFilesContainer()` chama `enqueueClientDelivery()` com `deliveryId`, `clientId`, `fileId`, `competence`, `sizeBytes`.
4. `INSERT ... ON CONFLICT(delivery_id) DO NOTHING` — duplo clique não duplica.
5. `sizeBytes > MAX_DOCUMENT_BYTES (48 MB)` → job nasce `failed` com `file_too_large`, sem consumir retry.
6. Prioridade de estado inicial (v2.5 — desempate): `review` vence `attention`. Com `communicationReviewBeforeSend=true` → `review` sempre; a checagem de canal verificado roda no `approve`/no `offering` (vai para `attention` se inelegível). Com `review=false` e sem canal elegível → `attention` direto.
7. `broadcast('comms:deliveries:changed')` + auditoria encadeada `client_delivery.queued`.

**Critério:** a baixa nunca falha por causa da comunicação; falha de enqueue é auditada e recuperável pela UI.

### FL2 — Fase 1 do dispatcher: aviso e pergunta (v2.2)

1. Seleciona `queued`/`sending` com `lease_until` vencido, ordenado por `created_at, id` por cliente (FIFO). `review` entra só após aprovação (FL2a).
2. Resolve canal verificado + habilitado; senão → `attention`.
3. Revalida `document_files.sha256`, tamanho e existência; arquivo sumido/purgado → `attention` ("arquivo indisponível").
4. Envia **somente texto** (sem PDF, sem link de documento, sem protocolo), renderizado do slot `delivery.offer`:
   > Padrão: "O escritório enviou documentos para você. Quer receber aqui?" — **o escritório pode trocar esse texto na central**.
5. Cria `delivery_consents` com `consent_expires_at = now + 24 h` e `offer_message_id`; job → `awaiting_consent`.
6. Auditoria encadeada `client_delivery.offered`. Nenhuma notificação de "enviado" ainda — nada foi enviado.
7. `provider_rate_limit_until` / backoff / teto de 5 falhas valem também para a oferta.

**FL2a — revisão humana:** se `communicationReviewBeforeSend=true`, o job nasce em `review` e o operador aprova em `comms:deliveries:approve` antes da oferta; auditoria `client_delivery.approved`. No `approve`, se não houver canal elegível (`verified_at + consent_at + enabled=1`), o job vai para `attention` com `channel_unverified` em vez de `queued` — nunca oferece sem canal.

**Critério:** nenhum PDF sai nesta fase; uma única oferta pendente por cliente.

### FL3 — Crash / lease expirado

1. App fecha no meio do envio: job fica `sending` com lease no futuro.
2. No boot, dispatcher reapropria `lease_until < now`.
3. `update_id` do Telegram é persistido **antes** de processar cada update.
4. `providerMessageId` único evita duplicar mensagem visível.

**Critério:** kill após envio bem-sucedido e antes da gravação não gera duas mensagens.

### FL4 — Recebida → triagem → inbox

1. Provider entrega evento (long polling ou relay).
2. Normalizar e dedupe por `providerMessageId`.
3. Allowlist: desconhecido → `pending_senders` + `conversations.status='quarantine'` + auto-reply único em 24 h, renderizado de `unknown.sender.auto_reply`. **Fim do fluxo; não entra na inbox.**
4. Conhecido: resolver/criar conversa; inserir `messages(direction:'in', origin:'system')`; incrementar `unread_count`.
5. `broadcast('comms:messages:new')`.
6. Se `communicationTriageEnabled`, chamar `TriageService.classify()` (FL8) e preencher `triage_intent`/`triage_urgency`.
7. Notificação nativa se janela não focada; `urgency='high'` prefixa "⚠". Clique → `comms:openConversation`.

**Critério:** reenvio do update não duplica linha nem alerta; desconhecido nunca pollui a inbox.

### FL5 — Operador responde

1. Renderer gera `clientMessageId = crypto.randomUUID()`.
2. Main valida Zod, grava `messages(status:'pending', origin:'operator', actorId, clientMessageId)`.
3. `provider.sendText()`; sucesso → `status:'sent'`, `providerMessageId`, `sent_at`, auditoria.
4. Falha → `status:'failed'`, `provider_error_code`, ícone de pendente; reenvio usa o **mesmo** `clientMessageId`.
5. Sem notificação nativa (operador já está na tela). Eco do Telegram é descartado por `providerMessageId`.

**Critério:** duplo clique gera uma única mensagem no provider.

### FL6 — Desligar o módulo

1. Flag off → dispatcher para; fila preservada; inbound descartado com auditoria.
2. `CommunicationProvider.stop()` com timeout.
3. UI mostra "Comunicação desligada" com link para Configurações.

**Critério:** nenhum pacote de rede após desligar (fetch mockado).

### FL7 — Notificação nativa

1. Reutilizar `app.setAppUserModelId('br.com.aurumbit.desktop')` (`index.ts:107`) — **não trocar**.
2. `toastXml: { appId: 'br.com.aurumbit.desktop' }` no Windows.
3. `Notification.isSupported()` + preferência do usuário.
4. Suprimir se janela focada/visível, exceto `failed`/`dead`/`attention` (sempre alerta — v2.5); `sent`/`declined`/`expired` seguem a regra de foco.
5. Texto: remetente + natureza. **Nunca** corpo, protocolo ou valor extraído (mesmo com `communicationNotifyContent=true`, nunca protocolo/valor — v2.5).
6. Click → `focus()` + evento de abertura (`comms:openConversation` / `comms:openDeliveryQueue`). Validar Windows/macOS/Linux; limitações documentadas em `SUPPORT.md`.

### FL8 — Triagem (`TriageService`)

```ts
interface TriageService {
  classify(input: TriageInput): Promise<TriageResult>
}
interface TriageInput {
  conversationRef: string  // HMAC(masterKey, conversationId)
  text: string
  history: { direction: 'in' | 'out'; text?: string; at: string }[] // ≤ 5, redigidas
}
interface TriageResult {
  intent: 'status_protocolo' | 'duvida_fiscal' | 'envio_documento'
        | 'saudacao' | 'fora_escopo' | 'outro'
  urgency: 'low' | 'normal' | 'high'
  requires_human: boolean
  suggested_reply: string | null
  confidence: number
  source: 'rules' | 'llm' | 'n8n' | 'fake'
}
```

Implementações: `rules.ts` (default, zero dependência), `n8n.ts` (opt-in, HTTPS validado), `fake.ts` (determinístico).

- Flag off → nenhuma chamada; mensagem vai direto ao humano.
- `requires_human=true` → inbox com badge.
- `requires_human=false` + `autoReply=true` + `confidence ≥ 0.85` → resposta `origin:'triage'`, auditoria `message.autoreplied`.
- Timeout 3 s / 5xx → fallback `requires_human=true`, auditoria `triage.failed`, mensagem de `triage.fallback` se `autoReply` estiver ligado. **Inbox nunca trava.**
- R16: `autoReply=true` exige `triageEnabled=true`; endpoint só `https://`.

**Critério:** triagem nunca atrasa a inbox; auto-reply nunca abaixo do threshold; nenhum texto sai sem flag + endpoint configurados.

### FL9 — Redirecionamento WhatsApp → Telegram

1. Relay entrega webhook assinado (F4.0/F4.1).
2. Main **não cria conversa de atendimento**.
3. Remetente novo → template aprovado convidando ao Telegram, renderizado de `whatsapp.redirect` (com `{{link_bot}}`); auditoria `whatsapp.redirected` (sem corpo).
4. Se insistir → `pending_senders` + `quarantine`, visível na quarentena, nunca na inbox.

**Critério (v2.2 revisado):** no **MVP (F2)**, nenhuma lógica de negócio roda no WhatsApp — só convite para o Telegram. Se o dono habilitar entrega por WhatsApp em F4.1 (Q8), o mesmo FL10 passa a valer lá, com o consentimento do cliente como porta de entrada. Nenhuma mensagem de WhatsApp vira conversa `open` sem essa decisão explícita.

### FL10 — Fase 2: consentimento → PDF (v2.2, regras v2.5)

1. Mensagem recebida é normalizada e deduplicada por `providerMessageId` (FL4).
2. **Parse restrito com normalização (v2.5):** `lowercase + trim + NFD-remove-acentos + colapso de espaços + strip final `[.!?]`. Só aceita resposta exata após normalização — `^(sim|quero|pode enviar|pode mandar|yes)$` para sim; `^(nao|n|obrigado|deixa para la)$` para não. O token isolado `s` foi **removido** (permissivo demais — "s" de digitação parcial dispararia PDF). Qualquer texto ambíguo (ex. "sim, mas...") vai para o humano, **nunca** dispara PDF.
3. **Validação de identidade (v2.5 — mesmo canal):** `provider + external_id` precisam casar com o **`channel_id` da oferta** (`delivery_consents.channel_id`), que deve estar **verificado, habilitado e com `consent_at`**, e o `client_id` precisa ser o mesmo do job. Resposta de outro número do mesmo cliente ou de desconhecido → quarentena (FL4), sem efeito.
4. **"Não":** job → `declined`; `answer='no'`, `answered_at`, `answer_message_id`; confirmação renderizada de `consent.declined_ack`; auditoria `client_delivery.consent_no` + `client_delivery.declined`; notificação ao operador. Sem retry.
5. **"Sim":** grava `answer='yes'`, `answered_at`, `answer_message_id` (UNIQUE); confirmação renderizada de `consent.thanks`; job volta para `queued` com o consentimento válido por 24 h; auditoria `client_delivery.consent_yes`.
5b. Reoferta após expiração usa `consent.reminder` e grava `client_delivery.consent_reminded` (v2.5).
6. O dispatcher (nova passagem do FL2, já sem oferta) envia o PDF: upload/bytes do `document_files`, caption curta (`{{obrigacao}} ({{competencia}})` — nunca protocolo/valor/caminho), revalidando `sha256` e tamanho **no momento do envio**.
7. Sucesso: `messages(origin:'system', kind:'document', status:'sent', providerMessageId)`, job → `sent` (`finished_at` preenchido), notificação nativa de confirmação.
8. Falha de rede: `attempts++`, backoff 30 s → 2 min → 10 min; 5ª falha → `dead` + alerta. 429 usa `rate_limit_retries` com teto (R7).
9. **Comprovante:** WhatsApp registra os status do webhook (`sent`/`delivered`/`read`/`failed`) em `messages.provider_status`; falha reportada gera alerta. Telegram não fornece recibo de entrega — `sent` significa apenas "API aceitou". O produto nunca afirma "cliente leu".
10. Consentimento expirado sem resposta → job `expired`; auditoria `client_delivery.expired`; operador pode reofertar via `comms:deliveries:offer`.

**Critério:** nenhum PDF sem consentimento válido e verificado; "sim" repetido nunca gera dois envios; nenhum `sent` sem `providerMessageId`; nenhum `dead`/`declined`/`expired` sem registro e ação visível na UI.

---

## 6. Fases e entregáveis

Ordem: **F0 → F1 → F2 → F3 → F5**. F4.0/F4.1 fora do caminho crítico.

| Fase | Entregável | Arquivos | Gate |
|---|---|---|---|
| **F0 — Decisões + spike (3 dias)** | Q4 e Q7 respondidas; Q1 confirmada ou default; Q2/Q3 postergadas formalmente; **spike de criptografia (R13)**; ADR 0010 v2 final; emenda de README/0001 | `docs/adr/0010-*`, `README.md`, `docs/adr/0001-*` | Dono assina Q4 e Q7; spike decide campo vs SQLCipher com `dist:dir` + CI |
| **F1 — Fundação sem rede (1 sem)** | Migration 14 completa (**9 tabelas**: `delivery_consents`, `message_templates`, `message_template_versions` + as 6 anteriores), builder encadeado de auditoria (R3), repositories, provider fake, dispatcher das duas fases (FL2/FL10) com lease/FIFO/429, `TriageService` `rules.ts`+`fake.ts`, **renderizador de templates com slots semeados**, esqueleto de purge, UI read-only da fila | `db/schema.ts`, `db/migrations.ts`, `db/repositories/communication.ts`, `communications/*`, `files/audit.ts`, `shared/settings.ts` | `npm run verify` limpo; **T1–T6, T8–T14, T20–T23, T27–T31, T33–T38, T40–T44, T49** verdes; zero envio real |
| **F2 — Telegram (2 sem)** | Provider real com `AbortController`/reconnect, "test connection", inbox + conversa + fila + canais + quarentena + central de mensagens **+ seção "Contatos de entrega" no modal do cliente (v2.6, ambos providers desde o MVP — R20)** + criação de slots (R23), allowlist, notificação nos 3 SOs, triagem integrada — **seguindo `UX_PROPOSTA.md`** (IA, microcopy, matriz estado→ação, validação de front) | `telegram.ts`, `native-notifier.ts`, `ipc/index.ts`, `preload/index.ts`, `src/components/communication/*`, `src/components/clients/ClientCommunicationSection.tsx`, `src/app/comunicacao/**` | T15–T17, T22, T26, T46–T48, T50–T51 (T40–T44 revalidados como regressão); E2E: cliente → triagem → inbox → notificação → resposta; smoke com bot real |
| **F3 — Esteira (1 sem)** | Decorator no container, outbox, mensagem `system`, `delivery-queue` com ações obrigatórias, `reviewBeforeSend`, `rate_limit_until` | `files/container.ts`, `dispatcher.ts`, `delivery-queue.tsx` | E2E FL1/FL2/FL5 ponta a ponta; `protocol-decisions.test.ts` passa **sem edição** |
| **F4.0 — Pré-requisitos (1–4 sem, externo)** | Conta Meta verificada, número dedicado, template aprovado, relay TLS + domínio + monitoramento, parecer jurídico | Infra + docs | Template aprovado; relay com TLS válido; parecer registrado |
| **F4.1 — Código (1 sem)** | `whatsapp-redirect.ts`, validação `X-Hub-Signature-256`, template de convite, **status de aprovação da central** | `relay/`, `communications/whatsapp-redirect.ts` | **T7, T32, T45**; assinatura inválida rejeitada; nenhum dado de negócio persistido |
| **F5 — Endurecimento (1 sem)** | Purge ligado, stress T18/T19/T24, T25, runbook, UI de exceções, docs, desligar `reviewBeforeSend` **com aceite** | `tests/stress/*`, `docs/USER_GUIDE.md`, `docs/SUPPORT.md` | `test:stress` + `test:e2e` verdes; go/no-go assinado |

**Nota F4:** dividir em F4.0/F4.1 não é cosmético — a maior parte do esforço é operacional, não código.

---

## 7. Plano de testes

### 7.1 Matriz (com fase de execução)

| # | Cenário | Tipo | Fase | Resultado esperado |
|---|---|---|---|---|
| T1 | Protocolo → baixa → 1 job | unit | F1 | 1 job `queued`, `deliveryId` correto |
| T2 | `registerProtocol()` 2x | unit | F1 | 1 job, 1 mensagem |
| T3 | Falha do provider não derruba baixa | unit | F1 | baixa gravada; job `failed` |
| T4 | Cliente sem canal verificado | unit | F1 | `attention`, zero chamada |
| T5 | Módulo desligado | unit | F1 | dispatcher parado; nenhum fetch |
| T6 | Reenvio do provider | unit | F1 | 1 mensagem, 1 notificação |
| T7 | Webhook assinatura inválida | unit | **F4.1** | 401/403, nada persistido |
| T8 | Lease expirado | unit | F1 | reapropriado no boot |
| T9 | 5 falhas | unit | F1 | `dead` + alerta |
| T10 | FIFO por cliente | unit | F1 | ordem preservada |
| T11 | Alerta sem protocolo/corpo | unit | F1 | substring ausente |
| T12 | Mesmo `clientMessageId` | unit | F1 | 1 mensagem no provider |
| T13 | `origin`/`actorType` 3 valores | unit | F1 | auditoria distinta |
| T14 | Janela focada | unit | F1 | `show()` não chamado |
| T15 | Inbox com vínculo cliente | e2e | F2 | nome visível |
| T16 | Clique na notificação | e2e | F2 | painel correto |
| T17 | Cadastro/verificação de canal | e2e | F2 | `verified_at` preenchido |
| T18 | 500 entregas + 50 clientes | stress | F5 | sem duplicata/perda, < 60 s |
| T19 | Trilha íntegra | unit/stress | F5 | `verifyChain()` OK |
| T20 | PDF > limite | unit | F1 | falha imediata, sem retry |
| T21 | 429 | unit | F1 | `provider_rate_limit_until`; `attempts` intacto; teto em 5 (R7) |
| T22 | Desconhecido | unit | F1/F2 | `pending_senders`, `quarantine`, auto-reply único, inbox limpa |
| T23 | Revogação com job em voo | unit | F1 | job → `attention` |
| T24 | Provider offline 24 h | stress | F5 | acumula e retoma |
| T25 | Purge por retenção | unit | F5 | mensagens removidas, conversa preservada, auditoria intacta |
| T26 | Notificação macOS/Linux | manual | F2/F5 | limitação documentada |
| T27 | Eco do provider | unit | F1 | não duplica |
| T28 | Auto-reply elegível | unit | F1 | `origin:'triage'`, `message.autoreplied` |
| T29 | Auto-reply desligado | unit | F1 | vai para inbox |
| T30 | Triage timeout/5xx | unit | F1 | fallback humano, inbox não trava, `triage.failed` |
| T31 | Triage sem `clientId` | unit | F1 | payload só `conversationRef` HMAC |
| T32 | WhatsApp redirect | unit | F4.1 | template, `whatsapp.redirected`, sem conversa |
| T33 | Protocolo gera oferta, **não** PDF | unit | F1 | job `awaiting_consent`, 1 `delivery_consents`, zero `sendDocument` |
| T34 | "sim" de remetente não verificado | unit | F1 | quarentena, nenhum PDF, auditoria sem entrega |
| T35 | "sim" duplicado / reenviado | unit | F1 | 1 PDF, `answer_message_id` UNIQUE |
| T36 | "não" e expiração 24 h | unit | F1 | `declined`/`expired`, sem retry, com ação na UI |
| T37 | "sim" ambíguo ("sim, mas...") | unit | F1 | vai para humano, nenhum envio |
| T38 | Arquivo purgado após oferta | unit | F1 | job `attention`, sem upload de versão divergente |
| T39 | Status `delivered`/`read`/`failed` (WhatsApp) | unit | F4.1 | `messages.provider_status` persistido; falha gera alerta |
| T40 | Variáveis renderizadas | unit | F1 | `{{cliente}}`/`{{competencia}}`/`{{escritorio}}` substituídos; texto enviado gravado em `messages.body` |
| T41 | Token desconhecido / proibido | unit | F1 | `{{protocolo}}`/`{{valor}}`/`{{foo}}` rejeitados na gravação |
| T42 | Corpo acima do limite | unit | F1 | gravação rejeitada por canal |
| T43 | Edição de template | unit | F1 | nova versão + `message_template.updated` na cadeia; restore auditado |
| T44 | Falha de renderização | unit | F1 | job `attention`, nenhum envio com texto inválido |
| T45 | WhatsApp template editado | unit | F4.1 | `approval_status='pending'`; usa último aprovado ou não envia |
| T46 | Flag off no renderer | unit | F2 | nenhum hook `comms:*` montado, nenhum evento assinado, menu ausente |
| T47 | CTA de `attention` por `last_error_code` | unit | F2 | 10 códigos mapeiam para a ação correta; nenhum botão mudo |
| T48 | Erro legível e foco | e2e | F2 | sem stack trace; `Escape` devolve foco; `role="alert"` presente |
| T49 | Segunda oferta bloqueada | unit | F1 | com `awaiting_consent` aberto, novo job do mesmo cliente entra na fila sem nova pergunta (v2.5) |
| T50 | Canal no modal do cliente (v2.6) | e2e | F2 | com flag on, `ClientFormDialog` mostra Telegram + WhatsApp (v2.7); upsert+verify criam canal elegível; WhatsApp sem relay só cadastra/quarentena; com flag off, seção some e nenhum `comms:*` é chamado |
| T51 | Criar slot custom (v2.7 — Q9) | unit | F2 | `comms:templates:create` valida slug/allowlist/links; WhatsApp nasce `pending`; Telegram `not_required`; chave duplicada rejeitada |

### 7.2 Arquivos de teste

```
tests/unit/communication-contracts.test.ts          (Zod + IPC)
tests/unit/communication-store.test.ts              (tabelas, dedupe, índices)
tests/unit/communication-provider-telegram.test.ts  (fetch mock, AbortController)
tests/unit/communication-provider-fake.test.ts
tests/unit/communication-provider-redirect.test.ts  (F4.1)
tests/unit/communication-dispatcher.test.ts         (lease, FIFO, retry, 429)
tests/unit/client-delivery-outbox.test.ts           (T1–T4, T8–T10, T20, T23)
tests/unit/communication-allowlist.test.ts          (T22, T31)
tests/unit/communication-triage.test.ts             (T28–T31)
tests/unit/communication-audit-chain.test.ts        (T13, T19 — cadeia, não append simples)
tests/unit/communication-native-notifier.test.ts    (T11, T14, T16, T26)
tests/unit/communication-protocol-integration.test.ts
tests/unit/communication-consent.test.ts            (T33–T38: duas fases, identidade, expiração)
tests/unit/communication-templates.test.ts          (T40–T44 + T51: variáveis, validação, versão, aprovação, criação de slots)
tests/unit/communication-ux-contracts.test.ts       (T46–T47: flag off, CTA por erro, dicionário legível)
tests/unit/communication-consent.test.ts            (T33–T38 + T49: duas fases, identidade, expiração, oferta única)
tests/unit/communication-webhook-signature.test.ts  (F4.1)
tests/unit/communication-whatsapp-redirect.test.ts  (F4.1)
tests/unit/communication-purge.test.ts              (F5)
tests/e2e/communication-flows.spec.ts               (T15–T17, T48, T50 + ponta a ponta)
tests/stress/communication-delivery-stress.test.ts  (T18, T19, T24)
```

Padrão: SQLite `:memory:` via `createDatabase(':memory:')`, provider/TriageService fake injetados por seam, `vitest` com `describe/it/expect`.

### 7.3 Gate

```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:stress
npm run test:e2e
npm run verify
```

Fase só avança com `verify` limpo e os testes daquela fase verdes. **Nenhum teste depende de rede real.** Se um teste **existente** precisar ser editado, é regressão — revisar a inclusão antes de continuar.

---

## 8. Segurança e compliance

| Risco | Mitigação |
|---|---|
| Token vazado no renderer | Cifra em `secret_enc` via `VaultService`; `provider_credentials` só guarda cifro; exceção de digitação transiente (R12) sem log/read-back |
| Dado fiscal em terceiro | `consent_at` + `verified_at`, módulo off por padrão |
| PDF em claro | Upload na API ou `files:<rootId>:<hmac16>`; nunca `relativePath` no provider |
| Conteúdo no alerta | Texto fixo; `communicationNotifyContent=false` |
| Conteúdo na triagem | `conversationRef` HMAC + texto redigido; endpoint HTTPS só com flag ligada |
| Auditoria incompleta | Builder encadeado (R3); allowlist; `verifyChain()` no boot |
| Histórico apagado | Append-only; sem `edited_at`; purge só por retenção, nunca toca auditoria, `delivery_consents` respondidos nem `messages` com `delivery_id` (v2.5) |
| Webhook falso | `X-Hub-Signature-256` no relay antes de persistir |
| Spam / engenharia social | Allowlist, quarentena, auto-reply único/24 h |
| Dispositivo roubado | Decisão F0: campo AES-GCM (default) ou SQLCipher após spike (R13) |
| LGPD / sigilo fiscal | Parecer jurídico bloqueia produção e F4 |

---

## 9. Riscos

| Risco | Impacto | Mitigação |
|---|---|---|
| Quebra do "local-only" | Alto | F0 explícita; opt-in; README/0001 emendados |
| Meta template demora | Médio | Telegram primeiro; F4.0 separada |
| Sem relay HTTPS | Médio | F4.1 opcional; MVP funciona sem ele |
| Duplicidade | Alto | 3 UNIQUE + T2/T6/T12/T27 |
| Falha silenciosa na fila | Médio | UI com ação em `review`/`attention`/`dead` + alerta |
| Múltiplos atendentes | Médio | `actor_id`, `read_at`; UI em F5 |
| 429 preso | Médio | `rate_limit_retries` com teto (R7) |
| Triagem errada | Médio | `autoReply` default false, threshold 0.85, `origin:'triage'` auditado |
| SQLCipher | Alto | Spike em F0; default cifragem de campo (R13) |
| Banimento de número | Alto | Nenhuma ponte não oficial em produção |

---

## 10. Go/no-go

- [x] **Q7 assinada (v2.7):** README + ADR 0001 emendados — comunicação opt-in declarada (desbloqueia F0)
- [x] **Q4 resolvida (v2.2): PDF direto após consentimento explícito; link rejeitado por não haver hospedagem compatível com local-only**
- [ ] **Q8:** a entrega por WhatsApp fica apenas no redirecionamento (default) ou também envia PDF em F4.1? — default: só redireciona; com R20 o cadastro já existe desde o MVP
- [x] **Q9 decidido (v2.7):** criar novos slots via `comms:templates:create` (+T51)
- [x] **Q6 confirmado (v2.7):** 90 dias; purge apaga `body/body_enc` + temporários, preserva auditoria + `delivery_consents` respondidos + `messages` com `delivery_id`
- [ ] Q1 confirmada ou default Telegram aceito antes de F2
- [ ] Spike de criptografia decidido em F0 e implementado em F1
- [ ] `communicationModuleEnabled=false` no default; sem envio sem consentimento + verificação
- [ ] `npm run verify`, `test:stress`, `test:e2e` verdes
- [ ] T1–T51 executados; `verifyChain()` sem divergência
- [ ] `UX_PROPOSTA.md` revisada pelo dono (microcopy dos 7 slots + slots custom + seção no modal do cliente v2.6–v2.7)
- [ ] Runbook de entrega, revogação e incidente de triagem em `SUPPORT.md`
- [ ] Parecer jurídico registrado (bloqueia produção)
- [ ] F4.0 completa antes de F4.1

---

## 11. Perguntas (recalibradas)

| # | Pergunta | Bloqueia | Default / Decisão v2.7 |
|---|---|---|---|
| ~~Q4~~ | ~~PDF, link ou só protocolo?~~ **Resolvida:** PDF direto após "sim", sem link | ~~F1~~ — desbloqueada | PDF sob consentimento |
| ~~Q7~~ | ~~Emendar README e ADR 0001?~~ **Assinada v2.7** | ~~F0~~ — desbloqueada | Emendados: opt-in declarado |
| ~~Q6~~ | ~~Retenção~~ **Confirmado v2.7** | F5 | 90 dias; escopo de purge fechado |
| ~~Q9~~ | ~~Slots custom?~~ **Decidido v2.7** | F2 | Criar novos via `comms:templates:create` + T51 |
| Q8 | WhatsApp só redireciona ou também entrega PDF após consentimento? | F4.1 | Só redireciona no MVP; cadastro já liberado (R20); entrega em F4.1 se aprovado |
| Q1 | Telegram no MVP? | F2 | Telegram (default aceito; confirmar antes de F2) |
| Q5 | Múltiplos atendentes? | UI em F5 | Schema suporta; UI em F5 |
| Q2 | Relay HTTPS? | F4.0/F4.1 | Postergar; MVP só Telegram |
| Q3 | Template Meta aprovado? | F4.0/F4.1 | Postergar |

---

## 12. Ordem de execução

1. Q4/Q6/Q7/Q9 resolvidas (v2.2–v2.7). F0 desbloqueada — falta só spike de criptografia + aceite Q1.
2. F0: ADR v2 + emenda + spike de criptografia.
3. F1: Migration 14 + builder encadeado + repos + fake + dispatcher + triagem local + testes.
4. F2: Telegram real + inbox + allowlist + notificação 3 SOs.
5. F3: ligar `registerProtocol()` ao outbox + fila com ações + `reviewBeforeSend`.
6. F5: stress, purge, runbook, docs, go/no-go.
7. F4.0 → F4.1: WhatsApp após Q2/Q3, fora do caminho crítico.

> **Nenhuma linha de código de produção será escrita antes da confirmação de Q7.** Q4 já está resolvida: PDF direto, sem link, com consentimento prévio do cliente.
