# Plano do Subsistema de E-mail v2.1

> **Documento histórico.** Plano do subsistema de e-mail (v2.1, 12/12/2026), hoje implementado
> no app. Não descreve necessariamente o estado atual; consulte
> [Comunicação WhatsApp Business oficial + E-mail](../../knowledge/comunicacao-whatsapp-web.md)
> para o presente.

- **Data:** 12/dez/2026
- **Status:** Proposto
- **Mãe:** `PLANO_V4_WHATSAPP_OFICIAL.md` v4.5
- **Migration:** 46 (após a 45 da comunicação)
- **Objetivo:** caixa de envio e recebimento com conectores nativos **Zoho Mail, Google (Gmail/Workspace) e Outlook (Microsoft 365/Outlook.com)**, interface própria e caminho para o escritório que ainda não tem e-mail profissional.
- **v2.1:** fecha os 10 bloqueantes de schema × prosa, define as políticas de consentimento/backup, amplia a matriz de testes (E-T45–E-T54) e resolve os nits da revisão v2.0.

---

## 0. Revisão v2.0 → v2.1

| Achado | Decisão |
|---|---|
| `outbox.status` sem `attention` | **Aceito.** Enum ampliado |
| Graph: anexo > 3 MB | **Aceito.** Limite por transporte documentado; upload session fica para fase futura |
| Graph delta sem `deltaLink` | **Aceito.** `delta_link`, `delta_expires_at`, `graph_folder_id` em `email_sync_state` |
| DSN sem `outbox.job_id` | **Aceito.** `job_id` adicionado |
| Pasta `\Noselect` | **Aceito.** `is_selectable` em `email_folders` |
| Enviados não sincronizados | **Ajustado.** Checagem sob demanda por `SEARCH HEADER Message-ID` na pasta Enviados (sem sync completo); fallback das últimas 50 |
| `idempotency_key` sem origem | **Aceito.** `sha256(account_id ∥ draft_id ∥ draft.revision)`; botão desabilita no primeiro clique |
| `parsed_intent` × decisão humana | **Aceito.** `reviewed_intent` + `reviewed_by`/`reviewed_at`; só ele alimenta `delivery_consents` |
| `snippet` em claro | **Aceito com nota.** Metadado truncado (140 chars), configurável, documentado |
| `drafts` sem vínculo pós-envio | **Aceito.** `sent_message_id`, `sent_at`, `revision` |
| DMARC inviável para clientes pequenos | **Aceito.** Política `first_human` + métrica no E5 + limitação ARC documentada |
| "Sem backup" assusta | **Aceito.** Servidor é a fonte da verdade; SQLite é cache; exclusão no app é local |
| Comunicação sem e-mail | **Decidido.** Job vai a `attention` com `email_not_configured`; aviso WhatsApp pode sair |
| `ready_to_send` automático | **Decidido.** Primeira entrega por cliente exige aprovação humana (Q12) |
| Microsoft single × multi-tenant | **Aceito.** `microsoft_app_mode` no E0 |
| Testes E-T45–E-T54, nits e riscos | **Aceitos** |

---

## 1. Princípios

1. **Nenhum escritório fica sem enviar documentos.** Sem e-mail profissional: conta pessoal imediata ou criação guiada.
2. **Identidade do escritório por padrão.** Conta pessoal é exceção explícita, com banner no compose.
3. **Tudo no Main.** Credenciais, tokens e corpos nunca chegam ao renderer sem necessidade.
4. **A caixa é do usuário.** O app não apaga, não move e não marca como lido no servidor sem persistir antes.
5. **Conteúdo de e-mail é não confiável.** HTML sanitizado; anexos em quarentena.
6. **Plug-and-play com presets, sem esconder o que acontece.**
7. **Módulo peer, não filho.** `emailModuleEnabled` funciona com `communicationModuleEnabled=false`.

---

## 2. Conectores, transportes e limites

Catálogo versionado em `electron/main/email/providers.ts` (`preset_version` por conta):

| Provider | Transporte | SMTP | IMAP | Auth |
|---|---|---|---|---|
| **Zoho Mail** | `smtp_imap` | `smtp.zoho.com` · 465/587 | `imap.zoho.com` · 993 | senha de app; OAuth2 depois |
| **Google** | `smtp_imap` | `smtp.gmail.com` · 465/587 | `imap.gmail.com` · 993 | OAuth2 ou senha de app |
| **Microsoft 365** | `microsoft_graph` (default) ou `smtp_imap` | `smtp.office365.com` · 587 | `outlook.office365.com` · 993 | OAuth2 |
| **Outlook.com** | `microsoft_graph` | `smtp-mail.outlook.com` · 587 | `imap-mail.outlook.com` · 993 | OAuth2 |
| **Genérico** | `smtp_imap` | livre | livre | senha/app password |

- Porta 25 nunca é usada. Hosts/portas validados no E0; "Avançado" permite editar.
- `transport ∈ smtp_imap | microsoft_graph`.
- **Limite de anexo por transporte:** `smtp_imap` = 20 MB; `microsoft_graph` = **3 MB inline** (upload session em fase futura). A UI mostra o limite da conta ativa e bloqueia com mensagem clara.
- **XOAUTH2:** contas `smtp_imap` com `auth_kind='oauth2'` usam XOAUTH2 no SMTP e no IMAP (Gmail/M365). Documentado no catálogo.
- Limites de referência por provider (versionados, revisar no E0): Gmail ≈ 500 destinatários/dia, Zoho ≈ 250/hora, M365 ≈ 30 msg/min.
- **Zoho é regional:** `region` na conta; lista candidata no E0 (`zoho.com`, `zoho.eu`, `zoho.in`, `zoho.com.au`, `zoho.jp`).

---

## 3. Distribuição: interno × público (gate do E0)

| Cenário | Caminho | Prazo |
|---|---|---|
| **Uso interno** (test users) | App em modo interno/teste | Curto |
| **Distribuição pública** | Verificação Google + **CASA Tier 2/3** anual | Semanas a meses |
| **MVP sem OAuth Google** | Senha de app do Gmail | Imediato |

- E0 registra `distribution_scope = internal | public`.
- Se público: iniciar a verificação no dia 1 do E0, sem bloquear o resto; Google fica com senha de app até aprovar.
- **Microsoft:** registrar `microsoft_app_mode = single_tenant | multi_tenant`. Single-tenant (app no tenant do escritório) dispensa verificação de publisher; multi-tenant público pode exigi-la.
- **Zoho:** registrar app OAuth; senha de app no MVP.

---

## 4. Autenticação

### 4.1 Senha / senha de app (MVP)

- Zoho, Hostinger, Locaweb e Gmail com 2FA.
- Campo transitório: via IPC, cifrado no Main, nunca devolvido.
- `535/EAUTH` → "senha inválida ou senha de app necessária".

### 4.2 OAuth2 (PKCE, cliente público)

- Authorization Code + **PKCE**, redirect em loopback, navegador externo.
- `access_token` curto + `refresh_token` longo, cifrados; refresh no Main.
- `state`/`code_verifier` só em memória; timeout de 5 min.
- Escopos concedidos em `oauth_granted_scopes`.
- Escopos (confirmar no E0):
  - **Google:** `https://mail.google.com/` ou `gmail.send` + `gmail.readonly`; `openid email profile`.
  - **Microsoft Graph:** `offline_access`, `Mail.Send`, `Mail.Read`.
  - **Microsoft IMAP/SMTP (fallback):** `offline_access`, `SMTP.Send`, `IMAP.AccessAsUser.All`.
  - **Zoho:** escopos de Mail/IMAP; endpoints regionais.
- `oauth_tenant` (`common|organizations|consumers|<tenant-id>`) e `oauth_issuer` validados.
- Client IDs na configuração do app; **client secrets não pertencem à conta**.

### 4.3 Refresh inválido

`invalid_grant` → conta `auth_error`, notificação e "Reconectar". Nunca silenciar.

---

## 5. Sem e-mail profissional

### Caminho A — Conta pessoal (imediato)

- Conectar Gmail/Outlook pessoal.
- **Banner permanente no compose:** *"Enviando de <pessoal@gmail.com> em nome do escritório."*
- Display name do escritório + `reply-to` do contato, se houver.
- Limites do provedor se aplicam.

### Caminho B — Criar o e-mail profissional (definitivo)

1. Escolher provedor.
2. Abrir a página de criação no navegador externo.
3. Checklist DNS no Registro.br: **MX, SPF, DKIM, DMARC**.
4. "Verificar domínio novamente" (DNS no Main).
5. Conectar a conta no app.

### Caminho C — Relay de emergência (opcional)

- Relay do produto com domínio do fornecedor e `reply-to` do escritório.
- Custo/abuso/credenciais compartilhadas; **não é default**. Recomendação: A até B.

---

## 6. Modelo de dados — Migration 46

```sql
CREATE TABLE email_accounts (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('zoho','google','microsoft','outlook','generic')),
  email_address TEXT NOT NULL,
  display_name TEXT,
  auth_kind TEXT NOT NULL CHECK (auth_kind IN ('password','app_password','oauth2')),
  transport TEXT NOT NULL DEFAULT 'smtp_imap'
    CHECK (transport IN ('smtp_imap','microsoft_graph')),
  smtp_host TEXT, smtp_port INTEGER, smtp_secure INTEGER,
  imap_host TEXT, imap_port INTEGER, imap_secure INTEGER,
  oauth_tenant TEXT, oauth_issuer TEXT, region TEXT,
  oauth_granted_scopes TEXT,
  preset_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK (status IN ('connected','auth_error','offline','disabled')),
  is_default INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (email_address)
);
CREATE UNIQUE INDEX email_accounts_one_default
  ON email_accounts(is_default) WHERE is_default = 1;

CREATE TABLE email_credentials (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('password','access_token','refresh_token')),
  secret_enc TEXT NOT NULL,
  vault_ref TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, kind)
);

CREATE TABLE email_folders (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  delimiter TEXT,
  special_use TEXT,
  uid_validity INTEGER,
  is_selectable INTEGER NOT NULL DEFAULT 1,   -- \Noselect = 0
  PRIMARY KEY (account_id, name)
);

CREATE TABLE email_sync_state (
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid_validity INTEGER,
  uid_next INTEGER,
  modseq INTEGER,
  delta_link TEXT,                           -- Graph
  delta_expires_at TEXT,                     -- Graph
  graph_folder_id TEXT,                      -- Graph
  last_sync_at TEXT,
  last_error TEXT,
  PRIMARY KEY (account_id, folder)
);

CREATE TABLE email_messages (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  message_id TEXT,
  provider_ref TEXT,
  in_reply_to TEXT,
  references_json TEXT,
  thread_id TEXT,
  from_json TEXT NOT NULL,
  to_json TEXT NOT NULL,
  cc_json TEXT,
  bcc_json TEXT,
  subject TEXT,
  sent_at TEXT,
  snippet TEXT,                              -- metadado truncado (140), ver §13
  size_bytes INTEGER,
  body_text_enc TEXT,
  body_html_enc TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  folder TEXT NOT NULL DEFAULT 'INBOX',
  uid INTEGER,
  seen INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  is_dsn INTEGER NOT NULL DEFAULT 0,
  auth_results_json TEXT,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  job_id TEXT REFERENCES document_delivery_jobs(id) ON DELETE SET NULL,
  parsed_intent TEXT CHECK (parsed_intent IN ('yes','no','opt_out','ambiguous')),
  reviewed_intent TEXT CHECK (reviewed_intent IN ('yes','no','opt_out','ambiguous')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX email_messages_message_id
  ON email_messages(account_id, message_id) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX email_messages_folder_uid
  ON email_messages(account_id, folder, uid) WHERE uid IS NOT NULL;
CREATE INDEX email_messages_inbox_idx
  ON email_messages(account_id, folder, sent_at DESC);
CREATE INDEX email_messages_thread_idx
  ON email_messages(account_id, thread_id, sent_at);
CREATE INDEX email_messages_client_idx
  ON email_messages(client_id, sent_at);

CREATE TABLE email_attachments (
  id TEXT PRIMARY KEY NOT NULL,
  email_id TEXT NOT NULL REFERENCES email_messages(id) ON DELETE CASCADE,
  media_id TEXT REFERENCES communication_media(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  content_id TEXT,
  scan_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (scan_status IN ('pending','clean','blocked')),
  blocked_reason TEXT
);

CREATE TABLE email_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  to_json TEXT NOT NULL, cc_json TEXT, bcc_json TEXT,
  subject TEXT,
  body_text_enc TEXT, body_html_enc TEXT,
  in_reply_to TEXT, references_json TEXT,
  attachments_json TEXT,
  sent_message_id TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE email_outbox (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  draft_id TEXT REFERENCES email_drafts(id) ON DELETE SET NULL,
  job_id TEXT REFERENCES document_delivery_jobs(id) ON DELETE SET NULL,
  payload_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','sending','sent','failed','bounced','attention')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  undo_until TEXT,
  last_error_code TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  message_id TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX email_outbox_status_idx ON email_outbox(status, next_attempt_at);

CREATE TABLE email_signatures (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT REFERENCES email_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE email_sync_runs (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL REFERENCES email_accounts(id) ON DELETE CASCADE,
  folder TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  fetched INTEGER NOT NULL DEFAULT 0,
  stored INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  latency_ms INTEGER
);
```

- Corpos, rascunhos e payload da outbox cifrados pelo `VaultService`.
- `references_json` é JSON array (contrato documentado).
- Busca no MVP por remetente/assunto/cliente/data; corpo sob demanda.
- **Flags de módulo não apagam tabelas:** a Migration 46 roda sempre; as flags só controlam comportamento.

---

## 7. Sincronização

### 7.1 IMAP (`imapflow`)

- Um worker por conta; `IDLE` quando disponível, senão polling de 2 min; **IDLE reemitido a cada 25 min**, com heartbeat e timeout de socket (reconexão com backoff).
- Pastas descobertas com `LIST` + `special-use` (RFC 6154); `\Noselect` → `is_selectable=0` e sync pula.
- Sync por UID com `uidValidity`; se mudou, resync da pasta.
- **Sync inicial:** últimos 30 dias, **teto de 500 mensagens**; "baixar mais" para backfill.
- `BODY.PEEK[]`, limite de 20 MB por mensagem, timeout de 60 s.
- Dedupe por `Message-ID` (Gmail All Mail repete com UIDs diferentes; índice de UID é por pasta).
- **Flags:** `seen`/`archived` locais; `emailMarkSeenOnServer=false` por padrão; se ligado, grava `\Seen` só após persistir.
- **Pastas Enviados:** não são sincronizadas por padrão. Na verificação de idempotência, o Main roda `SEARCH HEADER Message-ID <id>` na pasta `\Sent` sob demanda; se o servidor não indexar, sincroniza apenas as últimas 50 mensagens da pasta. `sentIdempotencyCheck=true` por padrão.
- Marca como lida **depois** de persistir; erro não consome a mensagem.

### 7.2 Microsoft Graph (`microsoft_graph`)

- Delta query (`/me/messages/delta`), seguindo `@odata.nextLink` até `@odata.deltaLink`; `delta_link`/`delta_expires_at` persistidos.
- `410 Gone` (delta expirado) → full resync da pasta.
- Envio por `/me/sendMail`; a pasta Enviados é consultada por `internetMessageId` quando necessário.
- Anexos até 3 MB inline; acima → bloqueado com mensagem até existir upload session.
- Escopos `Mail.Send`, `Mail.Read`, `offline_access`.

### 7.3 DSN / bounce

- Detecta `multipart/report` + `message/delivery-status`.
- Casa `Original-Message-ID`/`In-Reply-To` com `email_outbox.message_id`.
- Outbox → `bounced`; `email_outbox.job_id` → job `failed` com `email_bounced`; alerta na UI.

### 7.4 Observabilidade

- `email_sync_runs` (com `error_code`/`error_message`) + logs estruturados **sem conteúdo**.
- Painel: último sync, latência, erros, contas em `auth_error`, fila, taxa de falha.
- Runbook para IDLE caído, token revogado, pasta cheia e delta expirado.

---

## 8. Envio

- `nodemailer` (SMTP) ou Graph no Main; `from` = conta; `replyTo` opcional.
- **Outbox persistente:** `queued → sending → sent | failed | bounced | attention`; retry com backoff; `next_attempt_at`.
- **Idempotência:** `idempotency_key = sha256(account_id ∥ draft_id ∥ draft.revision)`; o botão "Enviar" desabilita no primeiro clique; retries preservam a key.
- **Undo send:** `undo_until = now + 8 s`, persistido; o dispatcher só envia depois do prazo; se o app fechar e reabrir, o prazo é respeitado. UI mostra "Cancelar envio".
- **Checagem antes de reenviar:** procura o `Message-ID` em Enviados (IMAP SEARCH ou Graph). Achou → `sent`; não conseguiu verificar → `attention` (nunca reenvio cego).
- Avisos de documentos usam `Message-ID` determinístico `<job-<jobId>@<domínio-do-escritório>`.
- E-mails humanos: `<timestamp.uuid@<domínio-do-from>>`.
- Anexos: `document_files` (hash revalidado) ou mídia; limite do transporte; erro claro.
- `sent` só após `accepted` (SMTP) ou 2xx (Graph).
- Rate limit por provider aplicado no dispatcher (token bucket versionado) + 429/4xx backoff; 5xx → `failed`.

---

## 9. Threads, consentimento e autenticação de remetente

1. `thread_id` = raiz de `References` (ou `In-Reply-To`); sem referência, o próprio `Message-ID`.
2. Casamento de resposta:
   - 1º `In-Reply-To` = `Message-ID` do aviso → job exato;
   - 2º remetente = `client_channels.external_id` + janela/assunto;
   - 3º "Vincular a cliente" na UI.
3. **Anti-spoofing:**
   - Ler o **primeiro** header `Authentication-Results` do topo (adicionado pelo servidor receptor); múltiplos headers → o primeiro vale.
   - Registrar `spf`, `dkim`, `dmarc`, `dmarc_aligned` em `auth_results_json`.
   - "Sim" automático **só** com `dmarc=pass` alinhado ao domínio do remetente **ou** `dkim=pass` com `d=` alinhado.
   - Sem isso → `ambiguous`; humano decide.
4. **Política `first_human` (default):** a primeira entrega de cada cliente exige aprovação humana, mesmo com DMARC pass. Depois disso, auto só com DMARC pass. Sem DMARC → humano sempre; o operador vê a evidência (In-Reply-To + histórico) e aprova em 1 clique.
5. **Métrica no E5:** % de respostas "yes" com `dmarc=pass`. Se < 30%, o caminho automático é raro e o fluxo humano precisa ser excelente.
6. **ARC:** documentado como limitação (forwarding pode quebrar DMARC).
7. `parsed_intent` é o que o parser viu; **`reviewed_intent`** é o que vale: o sistema só o preenche automaticamente quando a política permite (`reviewed_by='system'`); caso contrário, o operador decide (`reviewed_by=<actor>`, `reviewed_at`).
8. `delivery_consents` consome **somente `reviewed_intent`**.
9. `delivery_consents.answer_message_id` UNIQUE; dedupe por `Message-ID`.

---

## 10. Interface própria (menu E-mail)

Menu de topo **"E-mail"**, independente de "Comunicação".

```
/email                 → caixa de entrada (3 painéis)
/email/enviados        → enviados
/email/respostas       → respostas ligadas a entregas
/email/contas          → contas conectadas
/email/configuracao    → sync, assinaturas, retenção, notificações
```

```
┌ Contas ─────────┬ Lista ─────────────────┬ Leitura ──────────────────────┐
│ ● Escritório    │ De: Cliente X          │ Assunto                       │
│ ○ Pessoal       │ Assunto · 10:42        │ [HTML sanitizado]             │
│ + Conectar      │ ...                    │ Anexos · Vincular cliente     │
│                 │                        │ [Responder] [Responder todos] │
├─────────────────┴────────────────────────┴───────────────────────────────┤
│ [Novo e-mail] [Atualizar] [Sincronizando…]              [Fila: 2]        │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Compose:** To/Cc/Bcc, assunto, corpo texto, assinatura (multipart/alternative), anexos, modelo, **banner de identidade** em conta pessoal, auto-save (debounce, incrementa `revision`), undo send.
- **Lista:** thread por `thread_id` (default), alternável para plana; badge de não lidos; notificação desktop opt-in.
- **Leitura:** HTML sanitizado, imagens remotas bloqueadas, links no navegador externo com confirmação.
- **Estados:** sem conta (CTA), offline, `auth_error` (Reconectar), sincronizando, vazio; "Tentar novamente" na fila.
- **Desconectar conta:** revoga tokens (best effort), apaga credenciais, mantém mensagens locais salvo "remover dados locais" marcado; auditado.
- **Excluir mensagem:** exclusão **local**; não apaga no servidor (documentado na UI).
- **Responsivo:** 3 painéis ≥ 1280 px; 2 em 1024–1279; 1 abaixo.
- **A11y:** papéis de lista/artigo, foco, atalhos básicos, teste automatizado.
- **Fora do MVP:** labels, filtros, regras, calendário, rich text avançado, busca full-text no corpo, shared inbox.
- **"Marcar como pedido de documentos":** escolhe um job aberto do cliente; se não houver, só marca para acompanhamento (não cria job). Grava `reviewed_intent='yes'`, `reviewed_by`, `reviewed_at` e auditoria.

---

## 11. Integração com o módulo de comunicação

- A fila de entregas usa a conta padrão para avisos e documentos.
- Resposta com `reviewed_intent='yes'` → `delivery_consents` → job `ready_to_send`.
- **Primeira entrega por cliente:** aprovação humana por padrão (`communicationFirstDeliveryReview=true`, Q12).
- Opt-out por e-mail → `client_channels.opt_out_at`.
- Comunicados em massa usam SMTP com limite por hora.
- **Comunicação ligada e e-mail desligado:** o aviso por WhatsApp pode sair, mas a entrega de documentos fica em `attention` com `email_not_configured` (adicionar ao enum do plano-mãe). A UI explica e oferece "Configurar e-mail".
- A caixa funciona sozinha com `emailModuleEnabled`.

---

## 12. Segurança e privacidade

| Risco | Controle |
|---|---|
| XSS em HTML | DOMPurify com allowlist; sem script/iframe/object/form; sem `data:` em href/src; sem SVG inline; handlers removidos; CSP |
| Exfiltração por CSS | Remover `style` com `url(...)`, `@import`, `expression`; só propriedades seguras |
| Imagens remotas | Bloqueadas; fetch no Main sem cookies/referrer; **o IP do escritório ainda é exposto** (documentado) |
| CRLF/header injection | Sanitizar Subject, display name, To/Cc/Bcc |
| Links maliciosos | Navegador externo, URL visível, confirmação; bloquear `javascript:`, `data:`, `file:` |
| Anexos | Nome sanitizado, hash, limite, quarentena; bloquear executáveis e `.iso/.js/.lnk/.html`; limite de descompressão; AV opcional (sem AV: "não verificado") |
| Tokens | Cofre + AAD; refresh no Main; nunca no renderer/log |
| Refresh revogado | `auth_error` + notificação + "Reconectar" |
| MITM | TLS obrigatório, certificado validado, sem fallback |
| Phishing | Remetente destacado; identidade pelo canal cadastrado; aviso |
| Conteúdo não confiável | Nunca vira instrução, template ou comando |
| Privacidade | Corpo cifrado; retenção; sem log de conteúdo |
| Abuso | Limite por hora; opt-out; aprovação de comunicado |

---

## 13. LGPD, retenção e fonte da verdade

- **Fonte da verdade:** o servidor de e-mail. O SQLite local é cache/índice: se for perdido, o app ressincroniza. A exceção são rascunhos locais e a fila de saída.
- **Excluir no app é local:** não apaga no Gmail/Zoho/Outlook. A UI diz isso; "mover para a lixeira do servidor" fica fora do MVP.
- Dados locais em `userData`; sem nuvem (o relay do WhatsApp não guarda e-mail).
- **Retenção:** proposta de 365 dias para corpos e anexos (configurável); envelope e auditoria permanecem. Ao vencer, apaga corpo/anexo; exclusão manual remove corpo/anexo e registra.
- **Snippet:** metadado em claro, truncado em 140 caracteres, configurável (`emailStoreSnippets=false` desliga). Documentado como trade-off de busca.
- Rascunhos com `updated_at` > 30 dias e itens de outbox `sent|failed|bounced` há > 30 dias são limpos.
- **Sem backup automático:** a responsabilidade é do escritório; o servidor cobre o e-mail recebido/enviado, não rascunhos.
- Consentimento e opt-out registrados.

---

## 14. Fases (com DoD)

| Fase | Entregável | DoD |
|---|---|---|
| **E0 — Spike e gates (4–6 d)** | `distribution_scope`; CASA se público; `microsoft_app_mode`; decisão Graph × IMAP; presets dos 3 providers; client IDs; diagnóstico DNS; regiões Zoho | Documento com status por provider + 1 envio e 1 recebimento reais em homologação de cada provider (ou bloqueio documentado com mensagem) |
| **E1 — Fundação (1–2 sem)** | Migration 46, accounts, credenciais, catálogo, wizard, SMTP, drafts, outbox | `verify` limpo; envio real; rascunho persiste após restart; idempotência do duplo clique |
| **E2 — Recebimento (2 sem)** | IMAP/Graph, pastas, sync inicial com teto, backfill, DSN, flags | 1.000 mensagens reais sem perda/duplicata; retomada após kill; Gmail All Mail deduplicado; `\Noselect` ignorada |
| **E2.5 — Autoconfig (opcional, 2 d)** | `.well-known/autoconfig` + SRV | Provider genérico preenche host/porta |
| **E3 — UI E-mail (2 sem)** | Menu próprio, 3 painéis, leitura sanitizada, compose CC/BCC, reply-all, auto-save, undo, fila, banner, responsivo, a11y | E2E ler/responder/anexar; a11y; breakpoints; desconectar conta |
| **E4 — OAuth2 e Graph (2 sem)** | PKCE loopback, tokens, refresh, Google/Microsoft/Zoho; transporte Graph | Consentimento e refresh sem senha; Graph envia e lista; delta expirado ressincroniza |
| **E5 — Integração (1 sem)** | Casamento de resposta, DMARC, consentimento, opt-out, comunicados, assinaturas, métrica DMARC | Fluxo baixa → aviso → resposta autenticada → PDF; métrica registrada |
| **E6 — Endurecimento (1 sem)** | Stress, sanitização, observabilidade, retenção, rollback, docs, runbook | `test:stress` + `test:e2e` verdes; rollback da 46 testado |

**Linha do tempo:** MVP interno **6–8 semanas**. Distribuição pública depende de Google CASA.

---

## 15. Testes

| # | Cenário | Tipo | Resultado |
|---|---|---|---|
| E-T1 | Preset Zoho/Google/Outlook resolve host/porta | unit | correto |
| E-T2 | Senha errada | unit | `auth_error` traduzido |
| E-T3 | Teste SMTP ok | unit | `accepted`, sem senha no retorno |
| E-T4 | Envio com anexo | unit | Message-ID e anexo corretos |
| E-T5 | Sync inicial com teto | unit | ≤ 500 / 30 dias |
| E-T6 | Sync incremental | unit | sem duplicata |
| E-T7 | Dedupe por Message-ID | unit | 1 registro |
| E-T8 | Gmail INBOX + All Mail | unit | 1 registro |
| E-T9 | `uidValidity` mudou | unit | resync |
| E-T10 | Pastas localizadas | unit | mapeadas por special-use |
| E-T11 | IMAP offline | unit | backoff, sem perda |
| E-T12 | Mensagem > limite | unit | pulada com registro |
| E-T13 | Thread por References | unit | thread correta |
| E-T14 | Resposta por In-Reply-To | unit | job exato |
| E-T15 | Fallback por remetente | unit | vínculo correto |
| E-T16 | **Spoof "Sim" sem DMARC** | unit | `ambiguous`, nenhum PDF |
| E-T17 | "Sim" com DMARC pass | unit | consentimento + evidência |
| E-T18 | "Sim" ambíguo | unit | humano |
| E-T19 | Opt-out por e-mail | unit | `opt_out` |
| E-T20 | DSN/bounce | unit | outbox `bounced`, job `failed` |
| E-T21 | HTML com script/iframe/form | unit | removido |
| E-T22 | CSS `url()` / data URI / SVG | unit | removido |
| E-T23 | Imagem remota | unit | bloqueada |
| E-T24 | CRLF em Subject/From/To | unit | rejeitado |
| E-T25 | Anexo executável / filename `../` | unit | bloqueado, nome sanitizado |
| E-T26 | Anexo > limite / zip bomb | unit | rejeitado |
| E-T27 | OAuth PKCE | unit | state/verifier validados |
| E-T28 | Refresh de token | unit | novo access token |
| E-T29 | `invalid_grant` | unit | `auth_error` + notificação |
| E-T30 | SMTP AUTH desabilitado (M365) | unit | mensagem clara ("use Graph") |
| E-T31 | Outbox: crash no envio | unit | sem duplicata (checa Enviados) |
| E-T32 | Outbox: retomada após restart | unit | reenvia 1 vez |
| E-T33 | Rascunho persiste | unit | após restart |
| E-T34 | Kill no meio do sync | unit | retomada sem duplicata |
| E-T35 | Múltiplas contas em paralelo | unit | sem corrupção |
| E-T36 | Caixa 100k mensagens | stress | não baixa tudo (≤ 500), backfill funciona, memória limitada |
| E-T37 | MIME: ISO-8859-1 / quoted-printable / multipart aninhado | unit | parse correto |
| E-T38 | IDLE reconnect | unit | volta a sincronizar |
| E-T39 | CC/BCC e reply-all | e2e | campos corretos |
| E-T40 | Conta pessoal (caminho A) | e2e | banner de identidade |
| E-T41 | UI sem conta / auth_error / offline | e2e | estados e CTAs |
| E-T42 | A11y da inbox e do compose | e2e | sem violações críticas |
| E-T43 | Nenhuma credencial no preload | **type + lint** | campo de segredo não existe na API |
| E-T44 | Schemas IPC rejeitam segredo no payload de saída | unit | Zod recusa |
| E-T45 | Graph delta pagination + deltaLink expirado | unit | full resync no 410 |
| E-T46 | Graph sendMail + list Sent | unit | envio e idempotência |
| E-T47 | Graph anexo > 3 MB | unit | bloqueio com mensagem |
| E-T48 | Zoho região | unit | endpoint da região |
| E-T49 | Múltiplos Authentication-Results | unit | primeiro do topo |
| E-T50 | Outbox respeita rate limit | unit | token bucket por provider |
| E-T51 | Enviar sem conta padrão | unit | IPC rejeita |
| E-T52 | Desconectar conta | unit | tokens apagados, dados conforme escolha |
| E-T53 | Undo window com app fechado | unit | retomada correta |
| E-T54 | `\Noselect` ignorada | unit | sync não falha |

---

## 16. Riscos

| Risco | Impacto | Mitigação |
|---|---|---|
| Google CASA/verificação | Alto | Gate no E0; senha de app no MVP; verificação em paralelo |
| Microsoft SMTP AUTH | Alto | Graph como transporte; detecção e mensagem clara |
| Graph muda / deltaLink expira / tenant revoga consentimento | Médio | Delta expirado → full resync; `auth_error` visível; IMAP como fallback |
| Spoof de "Sim" | Crítico | DMARC/DKIM obrigatórios; humano no caso contrário |
| Conta pessoal expor identidade | Médio | Banner no compose; caminho B |
| Domínio sem MX | Alto | Diagnóstico DNS + guia |
| Phishing | Alto | Sanitização, aviso, links externos |
| Caixa grande | Médio | Tetos, UID, backfill |
| Token roubado | Alto | Cofre, AAD, rotação, sem logs |
| Bounce silencioso | Médio | Parser DSN + alerta |
| Duplicidade | Alto | Outbox idempotente + checagem de Enviados |
| Preset desatualizado | Médio | `preset_version` + revisão na UI |
| Retenção curta/longa | Médio | 365 d default, configurável, exclusão explícita |
| Custo de e-mail em massa | Médio | Limite por hora; Brevo/SES |

---

## 17. ADRs

- **ADR-A (registrada):** Microsoft Graph é o transporte default; IMAP/SMTP é fallback.
- **ADR-D (registrada):** e-mail é módulo peer da comunicação.
- **ADR-B (aberta):** OAuth cliente público (PKCE) sem backend × com backend.
- **ADR-C (aberta):** rascunhos locais × espelhados no servidor.

---

## 18. Perguntas abertas

| # | Pergunta | Default |
|---|---|---|
| Q1 | Qual conta é padrão da fila? | A do escritório |
| Q2 | Cliente de e-mail completo? | Não: inbox, thread, compor, anexos |
| Q3 | Busca no corpo? | Sob demanda (corpo cifrado) |
| Q4 | Retenção? | 365 dias, configurável |
| Q5 | Relay de emergência? | Não no MVP; caminhos A + B |
| Q6 | OAuth client IDs do produto? | Sim, registrados no E0 |
| Q7 | E-mail com módulo de comunicação desligado? | Sim (`emailModuleEnabled`) |
| Q8 | Conta por usuário ou compartilhada? | Uma conta padrão do escritório no MVP |
| Q9 | Aliases na mesma conta? | Fase posterior |
| Q10 | Microsoft Graph ou IMAP? | E0 decide (Graph é o default proposto) |
| Q11 | Distribuição interna ou pública? | E0 decide (afeta CASA) |
| Q12 | Primeira entrega por cliente exige humano? | Sim (`communicationFirstDeliveryReview=true`) |
| Q13 | Política de consentimento por e-mail? | `first_human` (default), `strict`, `progressive` |
| Q14 | Desconectar conta apaga mensagens locais? | Não por padrão; opção explícita |
