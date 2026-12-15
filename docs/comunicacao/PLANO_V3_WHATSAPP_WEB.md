# Plano de Implementação v3.1 — Comunicação WhatsApp Web (automação) + E-mail

> **Substituído.** Superado por [PLANO_V4_WHATSAPP_OFICIAL.md](PLANO_V4_WHATSAPP_OFICIAL.md)
> (v4.5). A automação do WhatsApp Web foi descartada em favor da API oficial da Meta; mantido
> como registro da decisão anterior.

- **Data:** 12/dez/2026
- **Status:** **Superado** por `PLANO_V4_WHATSAPP_OFICIAL.md` (decisão do dono: API oficial + e-mail)
- **Versão:** **3.1** (emenda de automação sobre a v3.0)
- **Substitui:** `PLANO_IMPLEMENTACAO.md` v2.7 (Telegram no MVP + WhatsApp só redirecionamento)
- **Mantém da v2.7:** cofre/`VaultService`, auditoria encadeada, consentimento em duas fases, central de templates, seção de contatos no modal do cliente
- **ADR relacionada:** `docs/adr/0010-comunicacao-e-entrega-clientes.md` (precisa de emenda v3)
- **Migration:** a próxima livre é a **45** (`electron/main/db/migrations.ts` já vai até a 44)

> Convenção: **FL1–FL9 = fluxos**; **F0–F5 = fases**.

---

## 0. Decisões fechadas do dono

| # | Decisão | Escolha |
|---|---|---|
| D1 | Automação no WhatsApp Web | **Automação total** (12/dez/2026) — o app abre, envia, anexa e lê as respostas |
| D2 | E-mail | **SMTP + pedido manual** — o app envia o aviso; quando o cliente pede, o operador autoriza o envio dos anexos |
| D3 | Público dos comunicados | **Todos os contatos cadastrados + opt-out** |
| D4 | Execução dos agendamentos | **App aberto/bandeja** — jobs rodam enquanto o app estiver aberto, mesmo minimizado |

### 0.1 Risco aceito (leia antes de aprovar)

Automatizar o WhatsApp Web **viola os Termos de Serviço do WhatsApp** e pode **banir o número**. A automação total foi escolhida pelo dono; este plano a implementa com o máximo de guardrails, mas **não existe garantia de "não dar problema"**. O compromisso do produto é:

- reduzir a chance de banimento (número dedicado, aquecimento, limites, ritmo humano, variação de texto);
- **detectar** sinais de bloqueio e parar sozinho;
- nunca perder documentos nem duplicar envios;
- manter um **fallback manual** operacional se o driver falhar;
- registrar tudo em auditoria.

**Se o número for banido, nenhum software local resolve.** O plano prevê número dedicado e e-mail como canal alternativo.

### 0.2 O que a automação passa a fazer

- Envia texto, documento e mídia pelo WhatsApp Web.
- Lê as mensagens recebidas para detectar "sim", "não" e pedido de descadastro.
- Atualiza status (enviado/entregue/lido) pelos ícones da própria interface.
- Atende comunicados em massa com fila, limites e pausa.

### 0.3 Limitações assumidas

- **Sem garantia de entrega/leitura** além do que a interface mostra; o status é heurístico.
- **O WhatsApp muda a interface.** O driver depende de seletores versionados; quando quebra, a fila pausa e pede atualização.
- **Comunicado em massa no WhatsApp é lento de propósito:** com limite diário, 300 contatos podem levar dias.
- **O telefone precisa estar online**; a sessão é um dispositivo acoplado (companion).

---

## 1. O que muda em relação à v2.7

| v2.7 | v3.1 |
|---|---|
| Telegram como provider do MVP | **Removido.** Nenhum código de Telegram |
| WhatsApp só redirecionamento / Cloud API / aprovação da Meta | **Removido.** O canal é o WhatsApp Web automatizado |
| Inbox, triagem automática, quarentena, `TriageService` | **Fora do MVP.** O inbound é lido só para consentimento/opt-out |
| Webhook, relay, assinatura `X-Hub-Signature-256` | **Removido.** Não há servidor nem webhook |
| `pending_senders` | **Mantido como conceito** de contato não vinculado |
| Entrega em duas fases (aviso → consentimento → PDF) | **Mantida e automatizada:** aviso → resposta lida → PDF |
| Contatos de entrega no modal do cliente | **Mantido**, agora `whatsapp | email` |
| Templates com aprovação da Meta | **Mantidos sem aprovação externa**; validação local + versão + auditoria |
| — | **Novo:** driver automático do WhatsApp Web com guardrails |
| — | **Novo:** e-mail SMTP (aviso e anexos) |
| — | **Novo:** comunicados em massa com opt-out |
| — | **Novo:** rotinas e jobs temporários/recorrentes |
| — | **Novo:** biblioteca de mídia |
| — | **Novo:** leitura de respostas e status no WhatsApp |

---

## 2. Objetivo e escopo

### 2.1 Objetivo

Um módulo **opt-in** de comunicação e entrega que:

1. Conversa e entrega documentos pelo **WhatsApp Web automatizado**, com guardrails e auditoria.
2. Entrega e avisa por **e-mail** (SMTP), com anexos quando o cliente solicitar.
3. Fecha a esteira existente: ao protocolar/dar baixa, o cliente recebe um aviso; **só recebe o PDF depois de pedir**, com registro auditável.
4. Permite **comunicados** para todos os contatos, com opt-out, mídia, agendamento e acompanhamento.
5. Permite **rotinas** temporárias ou recorrentes (diária, semanal, mensal) com anexos.
6. Deixa **prova local auditável** na cadeia existente, sem expor protocolo, valores ou conteúdo fiscal.
7. Não depende de nuvem, API oficial ou relay: **tudo roda na estação do escritório**.

### 2.2 Entregável final

- Tela `/comunicacao` com: visão geral, WhatsApp, comunicados, rotinas, entregas, contatos, modelos, mídia e configuração.
- Seção **"Contatos de entrega"** no modal do cliente (`ClientFormDialog`) e no detalhe.
- **Driver do WhatsApp Web** em `WebContentsView` (partição persistente) com envio de texto/mídia, leitura de inbound e status.
- Envio de **e-mail** pelo Main (nodemailer), com credenciais no cofre.
- **Agendador** no Main (tick de 1 minuto), com jobs persistentes e retomada na abertura.
- **Broadcast** com prévia de público, aprovação, pausa/cancelamento e progresso.
- **Biblioteca de mídia** local com hash, preview e retenção.
- **Painel de automação**: uso diário, saúde da sessão, pausa geral (kill switch) e fila.

### 2.3 Fora de escopo (v3.1)

- API oficial WhatsApp Cloud API / Meta (pode voltar como adapter futuro).
- Telegram, grupos, status, chamadas, áudio gravado no app.
- LLM embutido, triagem automática, inbox sincronizada.
- Sincronização entre estações (o banco é local; jobs rodam na estação aberta).
- Substituição da Central de Avisos existente.

---

## 3. Arquitetura alvo

```
                      ┌──────────────────────────────────────────────────┐
                      │ Main (Electron) — dono da rede, do banco e do    │
                      │ agendador                                        │
  WhatsApp Web ◄──────┤ WebContentsView (partição persist:whatsapp-web)   │
   (driver injeta)    │   ▲ executeJavaScript / CDP                      │
                      │   │                                              │
                      │ whatsapp-web-driver.ts                           │
                      │   ├─ selectors.ts      (mapa versionado de DOM)  │
                      │   ├─ chat-opener.ts    (deep link + validação)   │
                      │   ├─ sender.ts         (texto, mídia, legenda)   │
                      │   ├─ inbound-observer.ts (MutationObserver)      │
                      │   ├─ status-reader.ts  (enviado/entregue/lido)   │
                      │   ├─ session-health.ts (QR, logout, checkpoint)  │
                      │   └─ pacing.ts         (caps, atraso, digitação)  │
                      │                                                  │
  SMTP ◄──────────────┤ EmailSmtpProvider (nodemailer)                   │
                      │                                                  │
                      │ delivery-outbox.ts   broadcast-runner.ts         │
                      │ (fila, lease, idempotência) (público, progresso) │
                      │ communication-scheduler.ts (tick 1 min)          │
                      │ consent-parser.ts  media-store.ts  templates.ts   │
                      │ audit-chain.ts                                   │
                      └───────────────┬──────────────────────────────────┘
                                      │ IPC validado (Zod)
                      ┌───────────────▼─────────────────────────────────────────────┐
                      │ preload → React Query → Next.js (renderer)       │
                      │ /comunicacao/{whatsapp,comunicados,rotinas,      │
                      │  entregas,contatos,modelos,midia,configuracao}   │
                      └──────────────────────────────────────────────────┘
```

**Fronteiras de confiança**

- O renderer nunca vê senha SMTP, sessão do WhatsApp, caminho absoluto de arquivo nem `fs`.
- A senha SMTP é cifrada em `provider_credentials.secret_enc` via `VaultService` (`vault/service.ts`).
- A sessão do WhatsApp Web fica na partição persistente do Chromium (`persist:whatsapp-web`), não no banco do app.
- O script do driver roda apenas no Main e injeta código mínimo na página; **a página do WhatsApp é tratada como não confiável** (nada de Node, `require` ou acesso ao preload do app).
- Conteúdo de mensagens é gravado cifrado (`body_enc`) quando `communicationEncryptMessages=true` (default).
- Todo IPC passa por `handle()` com Zod + `assertTrustedSender` (`electron/main/ipc/index.ts`).
- O caminho de arquivo vira HMAC `files:<rootId>:<hmac16>` antes de sair do Main.

---

## 4. Modelo de dados — Migration 45

Arquivo: `electron/main/db/migrations.ts`, `version: 45`; espelho em `electron/main/db/schema.ts`; repositório em `db/repositories/communication.ts`.

### 4.1 `client_channels`

```sql
CREATE TABLE IF NOT EXISTS client_channels (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  external_id TEXT NOT NULL,                  -- E.164 só dígitos | e-mail
  label TEXT,
  verified_at TEXT,                           -- operador confirmou a posse
  consent_at TEXT,                            -- cliente autorizou receber
  opt_out_at TEXT,                            -- descadastro de comunicados
  opt_out_reason TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX client_channels_unique
  ON client_channels(client_id, provider, external_id);
CREATE UNIQUE INDEX client_channels_external_unique
  ON client_channels(provider, external_id);
CREATE INDEX client_channels_enabled_idx
  ON client_channels(provider, enabled, verified_at);
```

**Regras**

- `clients.phone/email` e `client_contacts.mobile/email` **não viram canal automaticamente**; a UI sugere e o operador confirma.
- WhatsApp: `external_id` = dígitos E.164 (`55…`). E-mail: endereço normalizado em minúsculas.
- `verified_at` é preenchido pelo operador após confirmar com o cliente (auditado). Sem verificação, o canal não recebe documento.
- `consent_at` é preenchido no primeiro "sim" detectado ou por confirmação explícita (auditado).
- `opt_out_at` bloqueia **comunicados**; avisos de entrega fiscal continuam, com registro e canal alternativo (§ 8.4).

### 4.2 `communication_media`

```sql
CREATE TABLE IF NOT EXISTS communication_media (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image','video','audio','document')),
  mime TEXT NOT NULL,
  original_name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER, height INTEGER, duration_ms INTEGER,
  created_at TEXT NOT NULL,
  created_by TEXT,
  UNIQUE (sha256)
);
CREATE INDEX communication_media_kind_idx ON communication_media(kind, created_at);
```

- Arquivos em `userData/comms-media/<aa>/<id>.<ext>`.
- Limites: 16 MB imagem, 64 MB vídeo/áudio, 48 MB documento.
- Dedupe por `sha256`; remoção só quando não referenciada.
- Retenção: `communicationRetentionDays`, exceto mídia referenciada por auditoria.

### 4.3 `message_templates` e `message_template_versions`

```sql
CREATE TABLE IF NOT EXISTS message_templates (
  key TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL DEFAULT 'any' CHECK (channel IN ('any','whatsapp','email')),
  subject TEXT,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS message_template_versions (
  id TEXT PRIMARY KEY NOT NULL,
  template_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'any',
  changed_at TEXT NOT NULL,
  changed_by TEXT,
  outcome TEXT NOT NULL,
  UNIQUE (template_key, version)
);
```

**Slots fixos:** `delivery.offer`, `delivery.thanks`, `delivery.declined_ack`, `delivery.reminder`, `delivery.sent`, `broadcast.default`, `unknown.sender.auto_reply` (reservado).

**Variáveis permitidas:** `{{cliente}}`, `{{obrigacao}}`, `{{competencia}}`, `{{escritorio}}`, `{{prazo}}`, `{{saudacao}}`.
**Proibidas:** `{{protocolo}}`, `{{valor}}`, `{{cpf}}`, `{{cnpj}}`, `{{caminho}}`, `{{arquivo}}`, `{{link}}` e qualquer token fora da allowlist.

### 4.4 `communication_messages` (append-only)

Criada **antes** de `document_delivery_jobs` por causa das FKs.

```sql
CREATE TABLE IF NOT EXISTS communication_messages (
  id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email')),
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  kind TEXT NOT NULL CHECK (kind IN ('text','document','media')),
  body TEXT,
  body_enc TEXT,
  media_id TEXT REFERENCES communication_media(id) ON DELETE SET NULL,
  document_file_id TEXT REFERENCES document_files(id) ON DELETE SET NULL,
  job_id TEXT,
  broadcast_id TEXT,
  template_key TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','sending','sent','delivered','read','failed','received','parsed'
  )),
  provider_ref TEXT,                          -- SMTP messageId
  provider_status TEXT,                       -- WhatsApp: sent/delivered/read/failed
  conversation_external_id TEXT,              -- inbound: número/e-mail da conversa
  external_ref TEXT,                          -- hash de dedupe do inbound
  parsed_intent TEXT CHECK (parsed_intent IN ('yes','no','opt_out','ambiguous')),
  actor_id TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX communication_messages_external_unique
  ON communication_messages(external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX communication_messages_client_idx
  ON communication_messages(client_id, created_at);
CREATE INDEX communication_messages_job_idx
  ON communication_messages(job_id);
```

Sem `edited_at`; correção é nova mensagem.

### 4.5 `document_delivery_jobs` (outbox)

```sql
CREATE TABLE IF NOT EXISTS document_delivery_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_id TEXT NOT NULL REFERENCES obligation_deliveries(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  file_id TEXT NOT NULL REFERENCES document_files(id) ON DELETE CASCADE,
  competence TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued','notice_sending','notice_sent','awaiting_request',
    'sending','sent','declined','expired','attention','failed','cancelled'
  )),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until TEXT,
  last_error_code TEXT,
  size_bytes INTEGER,
  notice_message_id TEXT REFERENCES communication_messages(id) ON DELETE SET NULL,
  document_message_id TEXT REFERENCES communication_messages(id) ON DELETE SET NULL,
  requested_at TEXT,
  requested_via TEXT CHECK (requested_via IN ('whatsapp','email','phone','in_person')),
  sent_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX document_delivery_jobs_delivery_unique
  ON document_delivery_jobs(delivery_id);
CREATE INDEX document_delivery_jobs_status_idx
  ON document_delivery_jobs(status, lease_until);
CREATE INDEX document_delivery_jobs_client_idx
  ON document_delivery_jobs(client_id, created_at);
```

**`last_error_code`:** `channel_unverified`, `channel_opted_out`, `consent_required`, `file_unavailable`, `file_too_large`, `template_invalid`, `smtp_auth_failed`, `smtp_network`, `whatsapp_session_down`, `whatsapp_checkpoint`, `whatsapp_selector_broken`, `whatsapp_wrong_recipient`, `whatsapp_daily_cap`, `whatsapp_ambiguous`, `rate_limited`.

### 4.6 `delivery_consents`

```sql
CREATE TABLE IF NOT EXISTS delivery_consents (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL UNIQUE REFERENCES document_delivery_jobs(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  external_id TEXT NOT NULL,
  offered_at TEXT NOT NULL,
  offer_message_id TEXT,
  expires_at TEXT NOT NULL,                  -- 24 h
  answered_at TEXT,
  answer TEXT CHECK (answer IN ('yes','no')),
  answer_source TEXT CHECK (answer_source IN ('whatsapp_auto','email','phone','in_person','operator')),
  answer_message_id TEXT,
  actor_id TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX delivery_consents_answer_unique
  ON delivery_consents(answer_message_id) WHERE answer_message_id IS NOT NULL;
CREATE INDEX delivery_consents_expiry_idx ON delivery_consents(expires_at);
```

- No máximo **uma oferta pendente por cliente** (garantia lógica no enqueue, testada).
- O "sim" só vale para o mesmo `channel_id` da oferta, verificado e consentido.
- `answer_source='whatsapp_auto'` é resposta lida pelo driver; `operator` é registro manual.

### 4.7 `broadcasts` e `broadcast_recipients`

```sql
CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email','both')),
  template_key TEXT,
  subject TEXT,
  body TEXT NOT NULL,
  media_id TEXT REFERENCES communication_media(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','pending_approval','scheduled','running','paused','completed','cancelled'
  )),
  scheduled_at TEXT,
  approved_at TEXT,
  approved_by TEXT,
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS broadcast_recipients (
  id TEXT PRIMARY KEY NOT NULL,
  broadcast_id TEXT NOT NULL REFERENCES broadcasts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
    'pending','sending','sent','failed','skipped_opted_out','skipped_no_channel','skipped_unverified'
  )),
  message_id TEXT REFERENCES communication_messages(id) ON DELETE SET NULL,
  error_code TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX broadcast_recipients_broadcast_idx
  ON broadcast_recipients(broadcast_id, status);
CREATE UNIQUE INDEX broadcast_recipients_unique
  ON broadcast_recipients(broadcast_id, client_id, provider);
```

- Público **congelado** na criação.
- `skipped_opted_out` e `skipped_unverified` são visíveis, não silêncio.

### 4.8 `communication_schedules` (rotinas e jobs)

```sql
CREATE TABLE IF NOT EXISTS communication_schedules (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('broadcast','delivery_notice','delivery_documents')),
  payload_json TEXT NOT NULL,
  recurrence TEXT NOT NULL CHECK (recurrence IN ('once','daily','weekly','monthly')),
  run_at TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'America/Fortaleza',
  weekdays_json TEXT,
  day_of_month INTEGER,
  next_run_at TEXT,
  last_run_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX communication_schedules_next_idx
  ON communication_schedules(enabled, next_run_at);
```

- Tick de 1 minuto no Main (padrão do `obligations-scheduler.ts`).
- **Catch-up:** ≤ 2 h executa uma vez; acima disso registra `communication.schedule_missed` e salta.
- **Horário de silêncio:** desloca para a próxima janela.
- Recorrência mensal no dia 31 usa o último dia do mês.

### 4.9 `provider_credentials` e `whatsapp_session`

```sql
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider TEXT PRIMARY KEY NOT NULL CHECK (provider IN ('smtp')),
  kind TEXT NOT NULL CHECK (kind IN ('smtp_password')),
  secret_enc TEXT NOT NULL,
  vault_ref TEXT NOT NULL,
  metadata_json TEXT,
  configured_at TEXT NOT NULL,
  verified_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_session (
  id TEXT PRIMARY KEY NOT NULL DEFAULT 'singleton',
  linked_at TEXT,
  last_opened_at TEXT,
  last_status TEXT CHECK (last_status IN ('unknown','qr','connected','checkpoint','logged_out')),
  health_checked_at TEXT,
  daily_sent INTEGER NOT NULL DEFAULT 0,
  daily_reset_at TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
```

- A sessão real é do Chromium (`persist:whatsapp-web`); a tabela guarda estado operacional e contador diário.
- `daily_sent` é reiniciado à meia-noite local.

### 4.10 Settings (`shared/settings.ts`)

| Chave | Default | Finalidade |
|---|---|---|
| `communicationModuleEnabled` | `false` | Desliga tudo; fila preservada; nenhum envio |
| `communicationChannelDefault` | `'whatsapp'` | Desempate quando há mais de um canal elegível |
| `communicationQuietHoursStart` | `'08:00'` | Início da janela de envio |
| `communicationQuietHoursEnd` | `'18:00'` | Fim da janela |
| `communicationWhatsAppAutoSend` | `true` | Liga o driver de envio |
| `communicationWhatsAppDailyCap` | `50` | Teto diário de mensagens WhatsApp |
| `communicationWhatsAppHourlyCap` | `10` | Teto por hora |
| `communicationWhatsAppMinDelayMs` | `20000` | Atraso mínimo entre envios |
| `communicationWhatsAppMaxDelayMs` | `90000` | Atraso máximo |
| `communicationWhatsAppWarmupDays` | `7` | Período de aquecimento (caps menores) |
| `communicationWhatsAppTyping` | `true` | Simular digitação |
| `communicationWhatsAppBroadcastEnabled` | `true` | Permite comunicado por WhatsApp (respeita caps) |
| `communicationMaxPerHour` | `20` | Ritmo do e-mail |
| `communicationRetentionDays` | `90` | Retenção de mensagens/mídia |
| `communicationEncryptMessages` | `true` | `body_enc` AES-GCM |
| `communicationNotifyContent` | `false` | Nunca mostrar conteúdo fiscal na notificação |
| `communicationEmailMaxAttachmentMb` | `20` | Limite de anexo SMTP |
| `communicationRequireApprovalForBroadcast` | `true` | Comunicado exige aprovação |

---

## 5. Fluxos

### FL1 — Baixa de obrigação → aviso enfileirado

1. `registerProtocol()` grava `obligation_deliveries` como hoje.
2. Um **decorator** no container (`files/container.ts`) chama `enqueueDocumentDelivery()`.
3. Para cada cliente: escolhe canal elegível (`verified_at`, `enabled=1`). Preferência: WhatsApp; fallback e-mail. Opt-out não bloqueia aviso fiscal (§ 8.4).
4. Sem canal → job `attention` com `channel_unverified` e CTA "Vincular canal".
5. Job nasce `queued`.

**Critério:** a baixa nunca falha por causa do módulo.

### FL2 — Aviso pelo WhatsApp (automático)

1. O outbox pega o job com lease e chama o driver.
2. O driver verifica a sessão (`session-health`) e o kill switch.
3. Abre o chat por deep link `/send?phone=<E.164>&text=<texto>` e **valida que o cabeçalho da conversa corresponde ao número**; se não, aborta com `whatsapp_wrong_recipient`.
4. Digita (se `typing=true`), envia e espera a bolha aparecer.
5. Grava `communication_messages(kind='text', status='sent')`; job → `notice_sent` → `awaiting_request`.
6. Status (entregue/lido) é atualizado pelo `status-reader` enquanto a conversa estiver aberta.
7. Falha: backoff 30 s → 2 min → 10 min; 3ª falha → `attention` com fallback manual.

**Critério:** nenhum envio sem validação de destinatário; nenhum `sent` sem a bolha na tela.

### FL3 — Aviso por e-mail (SMTP)

1. O outbox renderiza `delivery.offer` (assunto + corpo) e envia via `EmailSmtpProvider`.
2. Sucesso SMTP (`accepted`) → `communication_messages(provider_ref=messageId, status='sent')`; job → `awaiting_request`.
3. Falha (`smtp_auth_failed`, `smtp_network`) → `failed` com retry; credencial inválida → `attention`.

### FL4 — Cliente pede → envio dos documentos

1. **Automático:** o `inbound-observer` captura a resposta, normaliza (lowercase, trim, NFD sem acento, colapsa espaços, remove pontuação final) e aceita apenas tokens exatos: `sim|quero|pode enviar|pode mandar|yes` / `nao|n|obrigado|deixa para la`.
2. **Identidade:** o número da conversa precisa casar com o `channel_id` da oferta (verificado, habilitado, consentido) e o `client_id` do job. Resposta de outro número → `attention`, nunca PDF.
3. "Sim" ambíguo ("sim, mas...") → `attention` para humano.
4. "Sim" → grava consentimento (`answer_source='whatsapp_auto'`, `answer_message_id`), envia `delivery.thanks`, job → `sending`.
5. Driver anexa o PDF (CDP `DOM.setFileInputFiles`), revalida `sha256`/tamanho, envia com legenda curta.
6. Sucesso → `communication_messages(kind='document', status='sent')`; job → `sent`; auditoria `client_delivery.sent`.
7. "Não" → `declined`; sem retry. Sem resposta em 24 h → `expired`; reoferta com `delivery.reminder`.
8. O operador também pode registrar o pedido manualmente (telefone/presencial).

**Critério:** nenhum PDF sem pedido; "sim" repetido não gera dois envios; arquivo purgado → `attention` com `file_unavailable`.

### FL5 — Comunicado em massa

1. Operador cria: título, canal (`whatsapp`, `email`, `both`), modelo/texto, mídia, agendamento.
2. **Prévia do público:** total, WhatsApp, e-mail, opt-out, sem verificação.
3. Aprovação (se configurado) → `pending_approval` → aprovado.
4. Início: destinatários congelados; status → `running`.
5. **E-mail:** runner envia respeitando `communicationMaxPerHour`.
6. **WhatsApp:** runner envia pelo driver com `pacing` (caps diário/horário, atraso aleatório, digitação). Se o cap diário estourar, o comunicado **continua no dia seguinte** automaticamente.
7. Pausar/cancelar a qualquer momento; progresso por status; auditoria por destinatário.
8. Fim → `completed` com resumo.

**Critério:** opt-out nunca recebe; ninguém recebe duas vezes; o cap nunca é ultrapassado; o operador pode parar.

### FL6 — Rotina / job agendado

1. Operador cria: nome, tipo, recorrência, horário, payload.
2. Main calcula `next_run_at`.
3. No tick, se vencido: executa uma instância e recalcula.
4. Pausar/retomar/excluir/executar agora; auditoria com `scheduleId` e `runId`.
5. App fechado: catch-up ≤ 2 h; depois registra perda e segue.

### FL7 — Opt-out

1. Cliente pede para sair (mensagem, e-mail ou telefone).
2. **Automático:** o parser reconhece tokens exatos (`sair`, `parar`, `descadastrar`, `nao quero receber`) e marca `opt_out` no canal com auditoria; o operador vê o alerta e pode reverter.
3. **Manual:** operador marca no contato com motivo.
4. Comunicados futuros pulam o contato; avisos fiscais continuam pelo canal alternativo com registro.

### FL8 — Mídia

1. Operador importa em `/comunicacao/midia`.
2. Main valida tipo/tamanho, calcula `sha256`, grava e registra.
3. Ao usar: preview no painel; no WhatsApp o driver anexa via CDP; no e-mail vai como anexo.

### FL9 — Inbound e status

1. `MutationObserver` no contêiner de mensagens captura novas linhas.
2. Extrai direção, texto, horário e remetente; calcula `external_ref = sha256(chat + timestamp + texto)` para dedupe.
3. Grava cifrado em `communication_messages(direction='in')`.
4. Alimenta consentimento (FL4) e opt-out (FL7); o resto fica visível no painel, sem triagem automática.
5. `status-reader` lê os ícones (enviado/entregue/lido) das mensagens de saída.

---

## 6. Contratos IPC e bridge

### 6.1 Canais novos (`shared/contracts.ts`)

| Canal | Payload → retorno |
|---|---|
| `comms:channels:list` | `{ clientId? }` → canais |
| `comms:channels:upsert` | `{ clientId, provider, externalId, label }` → canal |
| `comms:channels:verify` | `{ channelId }` → canal |
| `comms:channels:revoke` | `{ channelId, reason }` → void |
| `comms:channels:markOptOut` | `{ channelId, reason }` → canal |
| `comms:media:import` | `{}` → diálogo no Main → mídia |
| `comms:media:list` | `{ kind? }` → mídias |
| `comms:media:remove` | `{ mediaId }` → void |
| `comms:media:reveal` | `{ mediaId }` → void |
| `comms:templates:list` | `{}` → slots |
| `comms:templates:update` | `{ key, subject?, body }` → template |
| `comms:templates:preview` | `{ key, sample }` → texto renderizado |
| `comms:templates:history` | `{ key }` → versões |
| `comms:templates:restore` | `{ key, version }` → template |
| `comms:deliveries:list` | `{ status?, clientId? }` → jobs |
| `comms:deliveries:registerRequest` | `{ jobId, via }` → job |
| `comms:deliveries:decline` | `{ jobId }` → job |
| `comms:deliveries:retry` | `{ jobId }` → job |
| `comms:deliveries:offer` | `{ jobId }` → job |
| `comms:deliveries:sendManual` | `{ jobId }` → abre o chat para envio manual (fallback) |
| `comms:broadcasts:create` | `{ title, channel, body, subject?, mediaId?, templateKey?, scheduledAt? }` → broadcast |
| `comms:broadcasts:previewAudience` | `{ channel }` → `{ total, whatsapp, email, optedOut, unverified }` |
| `comms:broadcasts:approve` | `{ broadcastId }` → broadcast |
| `comms:broadcasts:start` | `{ broadcastId }` → broadcast |
| `comms:broadcasts:pause` | `{ broadcastId }` → broadcast |
| `comms:broadcasts:cancel` | `{ broadcastId }` → broadcast |
| `comms:broadcasts:list` | `{ status? }` → broadcasts |
| `comms:broadcasts:recipients` | `{ broadcastId, status?, before? }` → destinatários |
| `comms:schedules:list` | `{}` → rotinas |
| `comms:schedules:create` | `{ name, kind, payload, recurrence, runAt, weekdays?, dayOfMonth? }` → rotina |
| `comms:schedules:update` | `{ scheduleId, ... }` → rotina |
| `comms:schedules:toggle` | `{ scheduleId, enabled }` → rotina |
| `comms:schedules:delete` | `{ scheduleId }` → void |
| `comms:schedules:runNow` | `{ scheduleId }` → void |
| `comms:credentials:upsertSmtp` | `{ host, port, secure, user, password, fromName, fromAddress }` → void |
| `comms:credentials:testSmtp` | `{}` → `{ ok, errorCode? }` |
| `comms:email:sendTest` | `{ to }` → `{ ok, errorCode? }` |
| `comms:whatsapp:openSession` | `{}` → void (abre a view para QR) |
| `comms:whatsapp:status` | `{}` → `{ status, linkedAt?, dailySent, dailyCap }` |
| `comms:whatsapp:pause` | `{ paused }` → `{ paused }` (kill switch) |
| `comms:whatsapp:sendTest` | `{ channelId, text }` → mensagem |
| `comms:whatsapp:openChat` | `{ channelId }` → `{ opened: true }` (inspeção manual) |

**Eventos de estado:** `comms:changed`, `comms:deliveries:changed`, `comms:broadcasts:progress` (`{ broadcastId, sent, failed, pending }`), `comms:schedules:changed`, `comms:whatsapp:status`, `comms:whatsapp:alert` (`{ code }`).

### 6.2 Bridge e renderer

- `electron/preload/index.ts`: métodos via `call()`/`subscribe()`.
- `shared/contracts.ts`: estender `AurumBitPortalApi` e `AurumBitPortalEvents`; mocks tipados no mesmo commit.
- `src/lib/communication-queries.ts`: `useChannels`, `useDeliveries`, `useBroadcasts`, `useSchedules`, `useTemplates`, `useMedia`, `useWhatsAppStatus`, `useCommsInvalidate()`.
- `src/components/clients/ClientCommunicationSection.tsx`: seção no `ClientFormDialog` e no detalhe, gated por `communicationModuleEnabled`.
- Rotas: `src/app/comunicacao/page.tsx`, `whatsapp/page.tsx`, `comunicados/page.tsx`, `rotinas/page.tsx`, `entregas/page.tsx`, `contatos/page.tsx`, `modelos/page.tsx`, `midia/page.tsx`, `configuracao/page.tsx`.
- Componentes: `whatsapp-monitor.tsx`, `broadcast-composer.tsx`, `broadcast-progress.tsx`, `schedule-form.tsx`, `delivery-queue.tsx`, `channel-dialog.tsx`, `media-library.tsx`, `template-editor.tsx`, `smtp-settings.tsx`.

---

## 7. UI/UX

### 7.1 `/comunicacao/whatsapp` — monitor da automação

```
┌ Status ──────────────────────────────────────────────────────────────┐
│ ● Conectado · número +55 85 9… · hoje 12/50 · próxima janela 08–18h  │
│ [Pausar automação] [Abrir WhatsApp Web] [Testar envio]                │
├ Fila ────────────────────────────────┬ Últimos eventos ───────────────┤
│ Aviso · Cliente X · enviando…        │ 10:42 aviso enviado (X)        │
│ Documento · Cliente Y · aguardando   │ 10:41 resposta “sim” (Y)       │
│ Comunicado “Férias” · 3/25           │ 10:40 entregue (W)             │
│                                     │                                │
│ [Pausar] [Ver no WhatsApp] [Fallback]│ [Ver auditoria]                │
└─────────────────────────────────────┴────────────────────────────────┘
```

- A view do WhatsApp Web fica **oculta por padrão**; "Abrir WhatsApp Web" mostra para QR/inspeção.
- O operador vê a fila, o uso diário, a saúde da sessão e os alertas.
- **Kill switch** sempre visível; pausa toda a automação.
- Fallback manual por item quando o driver falhar.

### 7.2 `/comunicacao/comunicados`

- Editor: título, canal, modelo, texto com variáveis, mídia, agendamento.
- **Prévia de público** antes de salvar.
- Fluxo: rascunho → aprovação → agendado/rodando → concluído.
- Progresso: barra, contadores, pausar/cancelar, ETA (considerando caps), lista de destinatários.
- Aviso explícito: "WhatsApp respeita o limite diário; este comunicado pode levar N dias."

### 7.3 `/comunicacao/rotinas`

- Lista com próxima/última execução e ações pausar/executar agora/excluir.
- Formulário: nome, tipo, recorrência, horário, dias, payload.
- Aviso: "as rotinas rodam enquanto o app estiver aberto (inclusive na bandeja)".

### 7.4 `/comunicacao/entregas`

- Fila por status: `aviso`, `aguardando pedido`, `enviando documento`, `enviado`, `atenção`, `recusado`, `expirado`.
- Ações por estado (nenhum botão mudo): reenviar, registrar pedido, recusar, reofertar, fallback manual.

### 7.5 `/comunicacao/contatos`

- Canais com verificado, consentido, opt-out e último envio.
- Ações em lote: verificar, revogar, marcar opt-out.
- Entrada primária continua no modal do cliente.

### 7.6 `/comunicacao/modelos`, `/midia`, `/configuracao`

- **Modelos:** editor com variáveis permitidas, prévia, histórico e restaurar.
- **Mídia:** grade com preview, tipo, tamanho, hash curto, uso e remover.
- **Configuração:** sessão do WhatsApp, SMTP, caps/delays/aquecimento, janela de silêncio, retenção e kill switch.

### 7.7 Acessibilidade e estados

- Toda ação tem `aria-label`, foco visível e retorno de foco.
- Erros em `role="alert"` com texto legível.
- Empty states com CTA; confirmação para ações destrutivas.

---

## 8. Segurança, privacidade e operação

### 8.1 Segredos

| Segredo | Onde fica |
|---|---|
| Senha SMTP | `provider_credentials.secret_enc` (VaultService, AAD `comms:smtp:v1`) |
| Sessão WhatsApp Web | Partição Chromium `persist:whatsapp-web` |
| Chave mestra | `SafeStorageKeyStore` (`vault.key`) |
| Corpo de mensagens | `body_enc` AES-GCM quando `communicationEncryptMessages=true` |

### 8.2 Auditoria

Todos os eventos usam `appendCommunicationAuditEvent()`, espelhando `appendFileAuditEvent()` (`files/audit.ts`) para gravar `audit_events` + `audit_event_meta` + `audit_chain` e serem vistos por `verifyChain()`.

Eventos: `client_channel.created/verified/revoked/opted_out`, `client_delivery.queued/notice_sent/requested/declined/expired/sent/retried`, `broadcast.created/approved/started/paused/cancelled/completed`, `broadcast.recipient_sent/skipped/failed`, `schedule.created/updated/run/missed`, `message_template.updated/restored`, `smtp.configured/tested`, `whatsapp.session_opened/checkpoint_detected/driver_error`.

Campos: `actorId`, `actorType ∈ {operator,system}`, `outcome`, `correlationId`, `resource` em HMAC, `sha256` quando houver arquivo. **Nunca** corpo, protocolo, valores ou caminho em claro.

### 8.3 Guardrails da automação

| Guardrail | Regra |
|---|---|
| Número dedicado | Obrigatório; nunca o pessoal |
| Aquecimento | Primeiros 7 dias com cap reduzido (10/dia) |
| Cap diário | 50/dia (configurável) |
| Cap horário | 10/h |
| Ritmo | Atraso aleatório 20–90 s + digitação simulada |
| Janela | Somente 08:00–18:00 |
| Destinatário | Cabeçalho da conversa precisa casar com o E.164 antes de enviar |
| Idempotência | 1 lease por job; em dúvida após crash, vai para `attention` — nunca reenvia às cegas |
| Kill switch | Pausa imediata de toda a automação |
| Detecção | QR, logout, "checkpoint", tela de bloqueio → pausa + alerta |
| Sem grupos/status | Só conversas individuais |
| Conteúdo | Sem links, protocolo, valores ou dados extraídos |

### 8.4 LGPD e consentimento

- Base legal: execução de contrato/obrigação legal para documentos fiscais; consentimento para comunicados.
- Opt-out de comunicados sempre respeitado.
- Minimização: a mensagem nunca leva protocolo, valores ou dados extraídos do PDF.
- Retenção configurável; auditoria e consentimentos respondidos não expiram.
- Parecer jurídico recomendado antes de produção.

### 8.5 Opt-out × entrega fiscal

- Comunicados: opt-out bloqueia totalmente.
- Avisos/entrega de documentos: continuam por outro canal com registro, pois decorrem de obrigação legal/contratual.

### 8.6 Inbound não confiável

- A mensagem recebida é **dado não confiável**: nunca é executada, interpretada como instrução ou usada em template sem escape.
- O parser é restrito a tokens exatos; qualquer ambiguidade vai para humano.
- O número da conversa é validado contra o canal antes de qualquer consentimento.

---

## 9. Fases e entregáveis

| Fase | Entregável | Gate |
|---|---|---|
| **F0 — Spike (4–5 dias)** | Provar: view + QR; deep link; envio de texto; anexo via CDP; observer de inbound; leitura de status; nodemailer com PDF | Spike em `docs/comunicacao/SPIKE_F0_V3.md`; número dedicado + SMTP definidos |
| **F1 — Fundação (1–2 sem)** | Migration 45, repositories, auditoria, templates, canais, settings, provider fake, mídia | `npm run verify` limpo; T1–T12 verdes; zero envio real |
| **F2 — E-mail (1 sem)** | SMTP no Main, teste, aviso, anexos, fila e erros | T13–T18; e-mail real de homologação |
| **F3 — Driver WhatsApp (2 sem)** | Sessão/QR, selectors, chat-opener, sender (texto/mídia), status-reader, pacing, guardrails, kill switch | T19–T28 com página-fixture; teste manual no número dedicado |
| **F4 — Inbound + consentimento (1 sem)** | Observer, dedupe, parser sim/não/opt-out, identidade, envio automático do PDF | T29–T34; fluxo ponta a ponta |
| **F5 — Comunicados + rotinas (2 sem)** | Composer, público, aprovação, runner, progresso, agendador, recorrências | T35–T42; comunicado de teste para o escritório |
| **F6 — Endurecimento (1 sem)** | Retenção/purge, stress, runbook, docs, revisão de UX, go/no-go | `test:stress` + `test:e2e` verdes; `verifyChain()` OK |

**Estimativa total:** 8–10 semanas, fora o parecer jurídico.

---

## 10. Plano de testes

### 10.1 Matriz

| # | Cenário | Tipo | Fase | Resultado esperado |
|---|---|---|---|---|
| T1 | Baixa → 1 job | unit | F1 | `queued`, `deliveryId` correto |
| T2 | Baixa duplicada | unit | F1 | 1 job (UNIQUE) |
| T3 | Cliente sem canal | unit | F1 | `attention` + `channel_unverified` |
| T4 | Módulo desligado | unit | F1 | nenhum job, nenhum envio |
| T5 | Canal revogado com job em voo | unit | F1 | `attention` |
| T6 | Template desconhecido | unit | F1 | `template_invalid` |
| T7 | Variável proibida | unit | F1 | gravação rejeitada |
| T8 | Renderização permitida | unit | F1 | texto correto |
| T9 | Versão + restore | unit | F1 | nova versão auditada |
| T10 | Opt-out | unit | F1 | comunicado pulado; fiscal com registro |
| T11 | Corpo cifrado | unit | F1 | `body_enc` preenchido |
| T12 | Auditoria encadeada | unit | F1 | `verifyChain()` OK |
| T13 | SMTP ok | unit | F2 | `messageId`, `awaiting_request` |
| T14 | SMTP auth inválida | unit | F2 | `smtp_auth_failed` |
| T15 | SMTP offline | unit | F2 | `failed`, retry |
| T16 | Anexo acima do limite | unit | F2 | `file_too_large` |
| T17 | Hash divergente | unit | F2 | `file_unavailable` |
| T18 | Teste SMTP | unit | F2 | `{ok}` sem vazar senha |
| T19 | Sessão ausente | unit | F3 | `whatsapp_session_down`, fila pausada |
| T20 | Deep link correto | unit | F3 | E.164 + texto encodado |
| T21 | Destinatário errado | unit | F3 | aborta `whatsapp_wrong_recipient` |
| T22 | Envio de texto | unit | F3 | bolha aparece → `sent` |
| T23 | Anexo de mídia | unit | F3 | CDP recebe o arquivo certo |
| T24 | Status entregue/lido | unit | F3 | `provider_status` atualizado |
| T25 | Cap diário | unit | F3 | para e retoma no dia seguinte |
| T26 | Atraso/digitação | unit | F3 | dentro do intervalo |
| T27 | Checkpoint/logout | unit | F3 | pausa + alerta + auditoria |
| T28 | Crash no meio do envio | unit | F3 | `attention`, sem reenvio cego |
| T29 | Inbound dedupe | unit | F4 | 1 mensagem por `external_ref` |
| T30 | "Sim" válido | unit | F4 | consentimento + envio do PDF |
| T31 | "Sim" de outro número | unit | F4 | `attention`, nenhum PDF |
| T32 | "Sim" ambíguo | unit | F4 | `attention` |
| T33 | "Não" | unit | F4 | `declined` |
| T34 | Expiração 24 h | unit | F4 | `expired`, reoferta |
| T35 | Público do comunicado | unit | F5 | snapshot correto |
| T36 | Aprovação obrigatória | unit | F5 | não roda sem aprovação |
| T37 | Pausar/cancelar | unit | F5 | nenhum novo destinatário |
| T38 | Dedupe por destinatário | unit | F5 | 1 envio |
| T39 | Progresso | unit | F5 | contadores batem |
| T40 | Recorrência diária/mensal | unit | F5 | `next_run_at` correto (31 → último dia) |
| T41 | Catch-up ≤ 2 h / > 2 h | unit | F5 | executa 1 vez / registra perda |
| T42 | Janela de silêncio | unit | F5 | desloca execução |
| T43 | Flag off no renderer | unit | F3 | nenhum hook `comms:*` |
| T44 | CTA por estado | unit | F3 | nenhum botão mudo |
| T45 | Fluxo ponta a ponta | e2e | F6 | baixa → aviso → resposta → PDF |
| T46 | Comunicado ponta a ponta | e2e | F6 | criar → aprovar → rodar → concluir |
| T47 | Stress 500 jobs | stress | F6 | sem perda/duplicata, < 60 s |
| T48 | Trilha íntegra após stress | stress | F6 | `verifyChain()` OK |

### 10.2 Página-fixture

O driver é testado contra `tests/fixtures/whatsapp-web-mock.html` — uma página que imita composer, botão enviar, lista de mensagens, input de arquivo e ícones de status. Nenhum teste toca o WhatsApp real. O mapa de seletores é injetável no teste.

### 10.3 Gate

```powershell
npm run typecheck
npm run lint
npm run format:check
npm test
npm run test:stress
npm run test:e2e
npm run verify
```

Fase só avança com `verify` limpo e os testes da fase verdes.

---

## 11. Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| Banimento do número | Alto (aceito) | Número dedicado, aquecimento, caps, ritmo, variação, kill switch, detecção de checkpoint |
| WhatsApp muda o DOM | Alto | `selectors.ts` versionado; fixture; fila pausa e pede atualização |
| Envio para o contato errado | Crítico | Validar cabeçalho da conversa contra o E.164; abortar em divergência |
| Duplicidade após crash | Alto | Lease + estado; em dúvida → `attention`, nunca reenvio cego |
| Sessão cair | Médio | UI mostra estado; fila pausa; QR na view |
| Resposta mal interpretada | Alto | Parser restrito + identidade do canal + humano no ambíguo |
| Inbound malicioso | Médio | Tratar como dado não confiável; sem execução; sem LLM |
| Anexo errado | Médio | Hash, preview, staging, validação no envio |
| SMTP bloqueado | Médio | Teste, retry, limite de anexo |
| E-mail em spam | Médio | SPF/DKIM do domínio; sem links |
| Spam em comunicado | Alto | Aprovação, opt-out, janela, caps, público visível |
| Vazamento fiscal | Alto | Templates sem protocolo/valor; corpo cifrado; sem link |
| Credencial SMTP vazada | Alto | Cofre + AAD; nunca no renderer/log |
| Job perdido com app fechado | Médio | Catch-up + registro + UI |
| LGPD | Alto | Consentimento, opt-out, retenção, parecer jurídico |

---

## 12. Go/no-go e perguntas abertas

- [ ] Número de WhatsApp **dedicado** definido (não usar o pessoal).
- [ ] Provedor SMTP definido e credenciais testadas.
- [ ] Parecer jurídico sobre LGPD/ToS registrado.
- [ ] Dono ciente e de acordo com o risco de banimento (§ 0.1).
- [ ] `communicationModuleEnabled=false` no default.
- [ ] Nenhum envio sem canal verificado + pedido registrado.
- [ ] `npm run verify`, `test:stress`, `test:e2e` verdes.
- [ ] T1–T48 executados; `verifyChain()` sem divergência.
- [ ] Runbook de sessão, SMTP e comunicado em `docs/SUPPORT.md`.
- [ ] UX revisada pelo dono.

### Perguntas que ainda precisam de resposta

| # | Pergunta | Default proposto |
|---|---|---|
| Q1 | Número dedicado do WhatsApp? | Sim, um número do escritório |
| Q2 | Provedor SMTP? | Conta do domínio do escritório |
| Q3 | Retenção de mídia/mensagens? | 90 dias (auditoria não expira) |
| Q4 | Opt-out bloqueia entrega fiscal? | Não; só comunicados |
| Q5 | Quem aprova comunicado? | O dono (ou dois operadores) |
| Q6 | Cap diário do WhatsApp? | 50/dia (aquecimento 10/dia) |
| Q7 | Limite de anexo de e-mail? | 20 MB |
| Q8 | Comunicado em massa pelo WhatsApp ou só e-mail? | Ambos, com caps e ETA |
