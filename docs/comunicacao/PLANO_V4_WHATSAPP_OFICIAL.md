# Plano de Implementação v4.0 — Comunicação WhatsApp Business (API oficial) + E-mail

> **Proposta.** Plano de 12/12/2026 (v4.5), ainda não implementado na parte de WhatsApp. Já
> existem o e-mail (SMTP/IMAP, OAuth2 Google/Microsoft, outbox, comunicados e rotinas); seguem
> pendentes o provider oficial da Meta, o relay/webhook de respostas, os templates aprovados, a
> coexistência do número e a emenda da ADR 0010. O estado atual está em
> [Comunicação WhatsApp Business oficial + E-mail](../../knowledge/comunicacao-whatsapp-web.md).

- **Data:** 12/dez/2026
- **Status:** Proposto — aguardando revisão do dono
- **Versão:** **4.5** (subsistema de e-mail detalhado em [`PLANO_EMAIL.md`](PLANO_EMAIL.md))
- **Substitui:** `PLANO_V3_WHATSAPP_WEB.md` v3.1 (WhatsApp Web automatizado) e `PLANO_IMPLEMENTACAO.md` v2.7
- **Decisão do dono:** caminho híbrido — **API oficial da Meta para avisos/entrega de documentos** e **e-mail para comunicados em massa**
- **Mantém:** cofre/`VaultService`, auditoria encadeada, consentimento em duas fases, templates versionados, seção de contatos no modal do cliente
- **ADR relacionada:** `docs/adr/0010-comunicacao-e-entrega-clientes.md` (precisa de emenda v4)
- **Migration:** a próxima livre é a **45** (`electron/main/db/migrations.ts` já vai até a 44)

> Convenção: **FL1–FL9 = fluxos**; **F0–F6 = fases**.

---

## 0. Decisões fechadas do dono

| # | Decisão | Escolha |
|---|---|---|
| D1 | Canal WhatsApp | **API oficial do WhatsApp Business (Meta)** — sem automação do app comum |
| D2 | Comunicados em massa | **E-mail (SMTP)**; WhatsApp opcional, só com template aprovado e opt-in |
| D3 | E-mail transacional | **SMTP + pedido manual** — aviso por e-mail; anexos quando o cliente pedir |
| D4 | Público dos comunicados | **Todos os contatos cadastrados + opt-out** |
| D5 | Execução dos agendamentos | **App aberto/bandeja**; inbound via relay |

### 0.1 Por que este caminho

- **Cada escritório usa o seu número e a sua identidade.** Na API oficial, o escritório tem o próprio número, nome comercial e perfil; nada é compartilhado com outro escritório.
- **Não há banimento por automação.** A API é o caminho permitido pela Meta. Restrições de política (spam, opt-in) continuam valendo.
- **O preço:** aprovação da Meta, custo por mensagem/conversa, templates aprovados e um **relay HTTPS** para receber as respostas. O app continua local; só o relay fica exposto.
- **Sem relay**, não há leitura automática de respostas: o operador registra o pedido manualmente. O relay é o único componente fora da máquina.

### 0.2 Limitações assumidas

- **Custo por mensagem** é do escritório, pago à Meta; o software não absorve.
- **Template aprovado** é obrigatório fora da janela de 24 h; texto livre só dentro da janela aberta por uma resposta do cliente.
- **A aprovação da Meta é externa** e pode levar dias; o plano separa o que é engenharia do que é processo.
- **O relay precisa de domínio, TLS e hospedagem**; pode ser operado pelo escritório ou pelo fornecedor.
- **A API oficial não é "sem regra":** opt-in, categorias de template e política de mensagens continuam valendo.

---

## 1. O que muda em relação à v3.1

| v3.1 | v4.0 |
|---|---|
| Driver do WhatsApp Web com DOM, seletores e sessão QR | **Removido.** Provider oficial via HTTPS |
| View embutida do WhatsApp Web | **Removida.** A tela vira status do canal + fila |
| Caps, atraso, digitação, kill switch do driver | **Removidos.** A Meta aplica rate limits; o app trata 429 |
| Leitura de inbound por MutationObserver | **Webhook assinado** via relay |
| Sem risco de ban por automação | **Mantido** |
| E-mail, comunicados, rotinas, mídia, auditoria | **Mantidos** |
| Templates locais sem aprovação | **Templates locais mapeados para templates Meta aprovados** |

---

## 2. Objetivo e escopo

### 2.1 Objetivo

Um módulo **opt-in** de comunicação e entrega que:

1. Envia avisos e documentos pelo **WhatsApp Business oficial**, com o número e a identidade de cada escritório.
2. Recebe respostas por **webhook assinado** (relay) e fecha o ciclo de consentimento.
3. Entrega e avisa por **e-mail** (SMTP), com anexos quando o cliente solicitar.
4. Fecha a esteira existente: ao protocolar/dar baixa, o cliente recebe um aviso; **só recebe o PDF depois de pedir**.
5. Permite **comunicados** em massa por e-mail, com opt-out, mídia e agendamento.
6. Permite **rotinas** temporárias ou recorrentes com anexos.
7. Deixa **prova local auditável** na cadeia existente, sem expor protocolo, valores ou conteúdo fiscal.
8. Mantém o app local: só o relay de webhook é hospedado.

### 2.2 Entregável final

- Tela `/comunicacao` com: visão geral, canal WhatsApp, comunicados, rotinas, entregas, contatos, modelos, mídia e configuração.
- Seção **"Contatos de entrega"** no modal do cliente (`ClientFormDialog`) e no detalhe.
- `WhatsAppCloudProvider` no Main (Graph API), com credenciais no cofre.
- **Relay de webhook** (pacote `relay/`) com assinatura, isolamento por escritório e retenção curta.
- Envio de **e-mail** pelo Main (nodemailer), com credenciais no cofre.
- **Agendador** no Main (tick de 1 minuto).
- **Broadcast** por e-mail com prévia de público, aprovação, pausa/cancelamento e progresso.
- **Biblioteca de mídia** local com hash, preview e retenção.
- **Painel do canal**: conexão, templates aprovados, relay, janelas de 24 h e fila.

### 2.3 Fora de escopo (v4.0)

- Automação do WhatsApp Web (descartada).
- Telegram, grupos, status, chamadas.
- LLM embutido, triagem automática, inbox sincronizada.
- Sincronização entre estações.
- Substituição da Central de Avisos existente.
- Comunicado em massa pelo WhatsApp por padrão (só opt-in com template de marketing).

---

## 3. Arquitetura alvo

```
                    ┌─────────────────────────────────────────────────────┐
                    │ Meta WhatsApp Business (Cloud API)                   │
                    │  • envio HTTPS (Graph API)                           │
                    │  • webhook de mensagens e status                     │
                    └───────▲──────────────────────────┬──────────────────┘
                            │                          │
                    envia   │                          │ webhook assinado
                            │                          ▼
┌───────────────────────────┴──────────────┐   ┌───────────────────────────┐
│ Main (Electron) — local                  │   │ Relay (HTTPS, por escrit.)│
│  WhatsAppCloudProvider                   │◄──┤  • valida X-Hub-Signature │
│  EmailSmtpProvider (nodemailer)           │   │  • fila por tenant       │
│  delivery-outbox  broadcast-runner        │   │  • retenção curta        │
│  communication-scheduler (1 min)         │   │  • sem log de conteúdo   │
│  consent-parser  templates  media         │   └───────────────────────────┘
│  audit-chain  VaultService               │
└───────────────┬──────────────────────────┘
                │ IPC validado (Zod)
┌───────────────▼──────────────────────────┐
│ preload → React Query → Next.js renderer  │
│ /comunicacao/{whatsapp,comunicados,       │
│  rotinas,entregas,contatos,modelos,       │
│  midia,configuracao}                     │
└──────────────────────────────────────────┘
```

**Fronteiras de confiança**

- O renderer nunca vê access token, app secret, senha SMTP, token do relay nem caminho de arquivo.
- Credenciais Meta e SMTP são cifradas em `provider_credentials.secret_enc` via `VaultService`.
- O relay é **multi-tenant** por escritório: cada um tem o seu token; nenhum dado cruza tenants.
- O relay valida `X-Hub-Signature-256` antes de enfileirar; o app revalida ao consumir quando tem o app secret.
- Todo IPC passa por `handle()` com Zod + `assertTrustedSender`.
- Caminho de arquivo vira HMAC `files:<rootId>:<hmac16>` antes de sair do Main.

---

## 4. Modelo de dados — Migration 45

### 4.1 `client_channels`

```sql
CREATE TABLE IF NOT EXISTS client_channels (
  id TEXT PRIMARY KEY NOT NULL,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp','email')),
  external_id TEXT NOT NULL,                  -- E.164 só dígitos | e-mail
  label TEXT,
  verified_at TEXT,
  consent_at TEXT,
  opt_out_at TEXT,
  opt_out_reason TEXT,
  last_inbound_at TEXT,                       -- abre a janela de 24 h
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

### 4.2 `communication_media`

Mesma tabela da v3.1: `kind`, `mime`, `original_name`, `relative_path`, `sha256`, `size_bytes`, dimensões/duração, `UNIQUE(sha256)`. Arquivos em `userData/comms-media/`; limites 16/64/48 MB; retenção configurável.

### 4.3 `message_templates` e `message_template_versions`

```sql
CREATE TABLE IF NOT EXISTS message_templates (
  key TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL DEFAULT 'any' CHECK (channel IN ('any','whatsapp','email')),
  subject TEXT,
  body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  meta_name TEXT,                            -- nome do template na Meta
  meta_language TEXT DEFAULT 'pt_BR',
  meta_category TEXT CHECK (meta_category IN ('utility','marketing','authentication')),
  approval_status TEXT NOT NULL DEFAULT 'not_required'
    CHECK (approval_status IN ('not_required','pending','approved','rejected','paused')),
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
  meta_name TEXT,
  approval_status TEXT NOT NULL DEFAULT 'not_required',
  changed_at TEXT NOT NULL,
  changed_by TEXT,
  outcome TEXT NOT NULL,
  UNIQUE (template_key, version)
);
```

- **Slots fixos:** `delivery.offer` (utility), `delivery.thanks`, `delivery.declined_ack`, `delivery.reminder`, `delivery.sent`, `delivery.document` (utility com header de documento), `broadcast.default` (marketing), `unknown.sender.auto_reply` (reservado).
- **Variáveis permitidas:** `{{cliente}}`, `{{obrigacao}}`, `{{competencia}}`, `{{escritorio}}`, `{{prazo}}`, `{{saudacao}}`.
- **Proibidas:** `{{protocolo}}`, `{{valor}}`, `{{cpf}}`, `{{cnpj}}`, `{{caminho}}`, `{{arquivo}}`, `{{link}}` e tokens fora da allowlist.
- **Fail-closed:** `approval_status != 'approved'` no WhatsApp → o envio WhatsApp não acontece; a UI mostra o estado e a CTA de reenvio para aprovação.

### 4.4 `communication_messages` (append-only)

```sql
CREATE TABLE IF NOT EXISTS communication_messages (
  id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','email')),
  channel_id TEXT REFERENCES client_channels(id) ON DELETE SET NULL,
  client_id TEXT REFERENCES clients(id) ON DELETE SET NULL,
  direction TEXT NOT NULL CHECK (direction IN ('out','in')),
  kind TEXT NOT NULL CHECK (kind IN ('text','document','media','template')),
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
  provider_ref TEXT,                          -- wamid / SMTP messageId
  provider_status TEXT,                       -- sent/delivered/read/failed
  conversation_external_id TEXT,
  external_ref TEXT,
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

### 4.5 `document_delivery_jobs`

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
  rate_limit_retries INTEGER NOT NULL DEFAULT 0,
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

**`last_error_code`:** `channel_unverified`, `channel_opted_out`, `consent_required`, `file_unavailable`, `file_too_large`, `template_invalid`, `template_pending`, `template_rejected`, `window_expired`, `smtp_auth_failed`, `smtp_network`, `meta_auth_invalid`, `meta_rate_limited`, `relay_offline`.

### 4.6 `delivery_consents`

Mesma estrutura da v3.1, com `answer_source IN ('whatsapp_webhook','email','phone','in_person','operator')`, `answer_message_id UNIQUE` e expiração de 24 h. O "sim" só vale para o mesmo `channel_id` da oferta.

### 4.7 `broadcasts` e `broadcast_recipients`

Mesmas tabelas da v3.1, com `channel IN ('whatsapp','email','both')`; default operacional **e-mail**. WhatsApp só quando `communicationWhatsAppBroadcastEnabled=true` e com template `marketing` aprovado + opt-in.

### 4.8 `communication_schedules`

Mesma tabela da v3.1 (recorrências `once|daily|weekly|monthly`, `next_run_at`, timezone, catch-up de 2 h, janela de silêncio).

### 4.9 `provider_credentials`

```sql
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider TEXT NOT NULL CHECK (provider IN ('smtp','whatsapp_cloud')),
  kind TEXT NOT NULL CHECK (kind IN (
    'smtp_password','access_token','app_secret','verify_token','relay_token'
  )),
  secret_enc TEXT NOT NULL,
  vault_ref TEXT NOT NULL,
  metadata_json TEXT,
  configured_at TEXT NOT NULL,
  verified_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider, kind)
);
```

`metadata_json` do WhatsApp: `{ phoneNumberId, wabaId, displayPhoneNumber, businessName, graphVersion }` — **nunca** o segredo. Cada escritório configura o seu.

### 4.10 `whatsapp_webhook_events`

```sql
CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
  id TEXT PRIMARY KEY NOT NULL,              -- event id da Meta
  received_at TEXT NOT NULL,
  processed_at TEXT,
  payload_enc TEXT NOT NULL,                 -- corpo cifrado
  signature_ok INTEGER NOT NULL,
  error_code TEXT
);
CREATE INDEX whatsapp_webhook_events_pending_idx
  ON whatsapp_webhook_events(processed_at) WHERE processed_at IS NULL;
```

- Dedupe por `id` (a Meta reenvia eventos).
- Payload cifrado; purge após 30 dias.
- O relay mantém a fila; o app puxa e marca `processed_at`.

### 4.11 Settings

| Chave | Default | Finalidade |
|---|---|---|
| `communicationModuleEnabled` | `false` | Desliga tudo |
| `communicationChannelDefault` | `'whatsapp'` | Desempate de canal |
| `communicationQuietHoursStart` / `End` | `'08:00'` / `'18:00'` | Janela de envio |
| `communicationMaxPerHour` | `20` | Ritmo do e-mail |
| `communicationRetentionDays` | `90` | Retenção |
| `communicationEncryptMessages` | `true` | `body_enc` AES-GCM |
| `communicationNotifyContent` | `false` | Nunca mostrar conteúdo fiscal |
| `communicationEmailMaxAttachmentMb` | `20` | Anexo SMTP |
| `communicationRequireApprovalForBroadcast` | `true` | Aprovação do comunicado |
| `communicationWhatsAppBroadcastEnabled` | `false` | Comunicado por WhatsApp (opt-in) |
| `communicationRelayUrl` | `null` | URL HTTPS do relay |
| `communicationRelayPollSeconds` | `30` | Poll do relay |

---

## 5. Fluxos

### FL1 — Baixa de obrigação → aviso enfileirado

1. `registerProtocol()` grava `obligation_deliveries`.
2. Decorator no container chama `enqueueDocumentDelivery()`.
3. Escolhe canal elegível (`verified_at`, `enabled=1`); preferência WhatsApp, fallback e-mail.
4. Sem canal → `attention` com `channel_unverified`.
5. Job `queued`.

### FL2 — Aviso pelo WhatsApp oficial

1. Outbox pega o job com lease.
2. Verifica janela de 24 h (`last_inbound_at`):
   - **Dentro:** pode enviar texto livre renderizado de `delivery.offer`.
   - **Fora:** envia o template `delivery.offer` aprovado (utility) com variáveis.
3. Chama a Graph API; grava `wamid` em `provider_ref`; job → `notice_sent` → `awaiting_request`.
4. 429 → `rate_limit_retries` com teto e `provider_rate_limit_until`.
5. Template `pending/rejected` → `attention` com `template_pending`/`template_rejected` (fail-closed).
6. 401/403 → `attention` com `meta_auth_invalid`.

### FL3 — Aviso por e-mail

Outbox renderiza assunto/corpo e envia via SMTP; `provider_ref=messageId`; job → `awaiting_request`. Falha → retry/attention.

### FL4 — Cliente pede → envio dos documentos

1. Webhook recebido pelo relay → app consome `whatsapp_webhook_events`.
2. Normaliza o texto (lowercase, trim, NFD sem acento, colapsa espaços, remove pontuação final) e aceita tokens exatos de sim/não.
3. **Identidade:** número da conversa deve casar com o `channel_id` da oferta (verificado, habilitado, consentido) e com o `client_id` do job.
4. Ambíguo → `attention`; "não" → `declined`; "sim" → consentimento (`answer_source='whatsapp_webhook'`), `delivery.thanks`, job → `sending`.
5. **Janela aberta:** envia o PDF como documento + legenda.
6. **Janela expirada:** usa o template `delivery.document` aprovado (header de documento) ou `attention` se não houver.
7. Revalida `sha256`/tamanho; grava `document_message_id`; job → `sent`; auditoria.
8. Sem resposta em 24 h → `expired`; reoferta com `delivery.reminder`.

### FL5 — Comunicado em massa

1. Operador cria: título, canal (**default e-mail**), modelo/texto, mídia, agendamento.
2. Prévia do público: total, e-mail, WhatsApp, opt-out, sem verificação.
3. Aprovação → `running`; destinatários congelados.
4. **E-mail:** runner envia respeitando `communicationMaxPerHour`.
5. **WhatsApp (opcional):** só com template `marketing` aprovado + opt-in + `communicationWhatsAppBroadcastEnabled=true`; custo por mensagem é mostrado antes.
6. Pausar/cancelar; progresso; resumo final.

### FL6 — Rotina / job agendado

Tick de 1 min; `next_run_at`; catch-up ≤ 2 h; janela de silêncio; recorrência mensal no dia 31 usa o último dia; auditoria por execução.

### FL7 — Opt-out

Webhook reconhece tokens exatos (`sair`, `parar`, `descadastrar`, `nao quero receber`) e marca `opt_out`; o operador pode reverter. Comunicados pulam o contato; avisos fiscais seguem por outro canal com registro.

### FL8 — Mídia

Importa no app, valida, calcula hash, grava. No WhatsApp oficial, faz upload na Meta e envia por `media_id`/link; no e-mail, anexa.

### FL9 — Relay e webhook

1. Meta chama o relay (HTTPS) com `X-Hub-Signature-256`.
2. Relay valida a assinatura com o app secret do escritório e enfileira por tenant.
3. App puxa (poll de 30 s ou WSS), grava `whatsapp_webhook_events`, processa e marca.
4. Status (`sent/delivered/read/failed`) atualiza `communication_messages.provider_status`.
5. Relay sem conexão → `relay_offline` na UI; o envio continua, só o inbound atrasa.

---

## 6. Contratos IPC e bridge

### 6.1 Canais novos

| Canal | Payload → retorno |
|---|---|
| `comms:channels:list` | `{ clientId? }` → canais |
| `comms:channels:upsert` | `{ clientId, provider, externalId, label }` → canal |
| `comms:channels:verify` | `{ channelId }` → canal |
| `comms:channels:revoke` | `{ channelId, reason }` → void |
| `comms:channels:markOptOut` | `{ channelId, reason }` → canal |
| `comms:media:import` / `list` / `remove` / `reveal` | `{}` / `{kind?}` / `{mediaId}` / `{mediaId}` |
| `comms:templates:list` | `{}` → slots + status Meta |
| `comms:templates:update` | `{ key, subject?, body }` → template |
| `comms:templates:preview` | `{ key, sample }` → texto |
| `comms:templates:history` / `restore` | `{ key }` / `{ key, version }` |
| `comms:templates:syncMeta` | `{}` → status de aprovação atualizado |
| `comms:deliveries:list` | `{ status?, clientId? }` → jobs |
| `comms:deliveries:registerRequest` | `{ jobId, via }` → job |
| `comms:deliveries:decline` / `retry` / `offer` | `{ jobId }` → job |
| `comms:broadcasts:create` | `{ title, channel, body, subject?, mediaId?, templateKey?, scheduledAt? }` → broadcast |
| `comms:broadcasts:previewAudience` | `{ channel }` → contagens |
| `comms:broadcasts:approve` / `start` / `pause` / `cancel` | `{ broadcastId }` → broadcast |
| `comms:broadcasts:list` / `recipients` | `{ status? }` / `{ broadcastId, status? }` |
| `comms:schedules:list` / `create` / `update` / `toggle` / `delete` / `runNow` | conforme payload |
| `comms:credentials:upsertSmtp` / `testSmtp` | credenciais / `{ok}` |
| `comms:credentials:upsertWhatsApp` | `{ phoneNumberId, wabaId, accessToken, appSecret, verifyToken, displayPhoneNumber }` → void |
| `comms:credentials:testWhatsApp` | `{}` → `{ ok, errorCode? }` |
| `comms:relay:configure` | `{ url, token }` → void |
| `comms:relay:test` | `{}` → `{ ok, pending, errorCode? }` |
| `comms:whatsapp:status` | `{}` → `{ configured, templates, relay, windows }` |

**Eventos:** `comms:changed`, `comms:deliveries:changed`, `comms:broadcasts:progress`, `comms:schedules:changed`, `comms:whatsapp:status`, `comms:whatsapp:alert` (`{ code }`).

### 6.2 Bridge e renderer

- `electron/preload/index.ts` via `call()`/`subscribe()`.
- `shared/contracts.ts` estendido; mocks tipados no mesmo commit.
- `src/lib/communication-queries.ts`.
- `src/components/clients/ClientCommunicationSection.tsx`.
- Rotas: `/comunicacao`, `/whatsapp`, `/comunicados`, `/rotinas`, `/entregas`, `/contatos`, `/modelos`, `/midia`, `/configuracao`.
- Componentes: `whatsapp-channel-status.tsx`, `broadcast-composer.tsx`, `broadcast-progress.tsx`, `schedule-form.tsx`, `delivery-queue.tsx`, `channel-dialog.tsx`, `media-library.tsx`, `template-editor.tsx`, `meta-settings.tsx`, `smtp-settings.tsx`, `relay-settings.tsx`.

---

## 7. UI/UX

### 7.1 `/comunicacao/whatsapp` — status do canal

```
┌ Conexão ─────────────────────────────────────────────────────────────┐
│ ● Número +55 85 9… · Escritório X · API oficial                      │
│ Templates: delivery.offer ✓ · delivery.document ✓ · broadcast ⏳     │
│ Relay: ● online · último evento 10:41 · janelas abertas: 3            │
│ [Testar conexão] [Sincronizar templates] [Configurar relay]           │
├ Fila de entregas ─────────────────────────────────────────────────────┤
│ Aviso · Cliente X · enviando…        Documento · Cliente Y · pedido  │
│ Comunicado “Férias” (e-mail) · 120/312                                │
└──────────────────────────────────────────────────────────────────────┘
```

Sem view do WhatsApp Web. O operador vê conexão, templates, relay, janelas de 24 h e fila.

### 7.2 `/comunicacao/comunicados`

- Editor com canal default **e-mail**; WhatsApp desabilitado por padrão.
- Prévia de público, aprovação, progresso, pausa/cancelar.
- Aviso de custo e template quando WhatsApp estiver habilitado.

### 7.3 `/comunicacao/rotinas`

- Lista com próxima/última execução; pausar/executar agora/excluir.
- Formulário de recorrência; aviso de que roda com o app aberto.

### 7.4 `/comunicacao/entregas`

- Fila por status; ações por estado (reenviar, registrar pedido, recusar, reofertar, abrir atenção).
- Indicador de janela de 24 h por cliente.

### 7.5 `/comunicacao/contatos`

- Canais com verificado, consentido, opt-out, último inbound e janela.
- Ações em lote.

### 7.6 `/comunicacao/modelos`, `/midia`, `/configuracao`

- **Modelos:** editor, variáveis, prévia, histórico, status Meta e sincronização.
- **Mídia:** grade com preview, hash, uso e remover.
- **Configuração:** credenciais Meta (phone number ID, WABA, token, app secret, verify token), relay (URL/token), SMTP, janela, limites e retenção.

---

## 8. Segurança, privacidade e operação

### 8.1 Segredos

| Segredo | Onde fica |
|---|---|
| Access token Meta | `provider_credentials.secret_enc` (AAD `comms:meta:v1`) |
| App secret / verify token | idem |
| Token do relay | idem |
| Senha SMTP | idem (`comms:smtp:v1`) |
| Chave mestra | `SafeStorageKeyStore` |
| Corpo de mensagens | `body_enc` AES-GCM |

### 8.2 Auditoria

`appendCommunicationAuditEvent()` gravando `audit_events` + `audit_event_meta` + `audit_chain` (visível ao `verifyChain()`).

Eventos: `client_channel.created/verified/revoked/opted_out`, `client_delivery.queued/notice_sent/requested/declined/expired/sent/retried`, `broadcast.created/approved/started/paused/cancelled/completed`, `broadcast.recipient_sent/skipped/failed`, `schedule.created/updated/run/missed`, `message_template.updated/restored/meta_synced`, `smtp.configured/tested`, `whatsapp.credentials_configured/tested`, `whatsapp.webhook_received/rejected`, `relay.configured/tested`.

Campos: `actorId`, `actorType`, `outcome`, `correlationId`, `resource` em HMAC, `sha256` quando houver arquivo. Nunca corpo, protocolo, valores ou caminho.

### 8.3 Relay

- HTTPS obrigatório, domínio próprio, TLS válido.
- Valida `X-Hub-Signature-256` com o app secret de cada escritório.
- Fila por tenant; nenhum payload cruza escritórios.
- Corpo cifrado em repouso; retenção máxima de 7 dias; remoção após ack.
- Sem log de conteúdo; só metadados (event id, tenant, timestamp, status).
- Token do relay rotacionável; revogação imediata.

### 8.4 LGPD

- Base legal: obrigação legal/execução de contrato para documentos fiscais; consentimento para comunicados.
- Minimização: sem protocolo, valores ou dados extraídos.
- Opt-out respeitado em comunicados.
- Retenção configurável; auditoria e consentimentos respondidos não expiram.
- Parecer jurídico recomendado antes de produção.

### 8.5 Janela de 24 h e templates

- `last_inbound_at` por canal define a janela.
- Fora da janela: somente template aprovado.
- Dentro: texto livre e documentos.
- Template `pending/rejected/paused` → fail-closed no WhatsApp, com CTA na UI.

---

## 9. Fases e entregáveis

| Fase | Entregável | Gate |
|---|---|---|
| **F0 — Pré-requisitos (externo)** | Meta Business verificada, WABA, número dedicado, app com webhook, templates submetidos; relay de homologação | Número e templates aprovados; relay com TLS |
| **F1 — Fundação (1–2 sem)** | Migration 45, repositories, auditoria, templates, canais, settings, provider fake, mídia | `npm run verify` limpo; T1–T12 |
| **F2 — E-mail (1 sem)** | SMTP, teste, aviso, anexos, fila | T13–T18 |
| **F3 — WhatsApp Cloud (2 sem)** | Provider Graph API, credenciais, templates, upload de mídia, 429/erros, janela | T19–T26 |
| **F4 — Relay + inbound (2 sem)** | Relay assinado, fila por tenant, poll, dedupe, consentimento, opt-out, PDF | T27–T34 |
| **F5 — Comunicados + rotinas (2 sem)** | Composer (e-mail default), público, aprovação, runner, progresso, agendador | T35–T42 |
| **F6 — Endurecimento (1 sem)** | Purge, stress, runbook, docs, UX, go/no-go | `test:stress` + `test:e2e` verdes |

**Estimativa total:** 8–10 semanas de engenharia + aprovação da Meta (externa).

---

## 10. Plano de testes

| # | Cenário | Tipo | Fase | Resultado |
|---|---|---|---|---|
| T1 | Baixa → 1 job | unit | F1 | `queued` |
| T2 | Baixa duplicada | unit | F1 | 1 job |
| T3 | Sem canal | unit | F1 | `attention` |
| T4 | Módulo desligado | unit | F1 | nenhum envio |
| T5 | Canal revogado | unit | F1 | `attention` |
| T6 | Template inválido | unit | F1 | `template_invalid` |
| T7 | Variável proibida | unit | F1 | rejeitada |
| T8 | Renderização | unit | F1 | texto correto |
| T9 | Versão/restore | unit | F1 | auditado |
| T10 | Opt-out | unit | F1 | comunicado pulado |
| T11 | Corpo cifrado | unit | F1 | `body_enc` |
| T12 | Auditoria encadeada | unit | F1 | `verifyChain()` |
| T13 | SMTP ok | unit | F2 | `messageId` |
| T14 | SMTP auth inválida | unit | F2 | `smtp_auth_failed` |
| T15 | SMTP offline | unit | F2 | retry |
| T16 | Anexo > limite | unit | F2 | `file_too_large` |
| T17 | Hash divergente | unit | F2 | `file_unavailable` |
| T18 | Teste SMTP | unit | F2 | `{ok}` sem segredo |
| T19 | Envio Graph API | unit | F3 | `wamid`, `sent` |
| T20 | 429 | unit | F3 | `rate_limit_retries` com teto |
| T21 | 401/403 | unit | F3 | `meta_auth_invalid` |
| T22 | Template pending | unit | F3 | fail-closed |
| T23 | Janela aberta → texto | unit | F3 | texto livre |
| T24 | Janela fechada → template | unit | F3 | template utility |
| T25 | Upload de mídia | unit | F3 | `media_id` |
| T26 | Documento na janela | unit | F3 | PDF + legenda |
| T27 | Assinatura inválida | unit | F4 | 401, nada persistido |
| T28 | Webhook duplicado | unit | F4 | 1 evento |
| T29 | "Sim" válido | unit | F4 | consentimento + PDF |
| T30 | "Sim" de outro número | unit | F4 | `attention` |
| T31 | "Sim" ambíguo | unit | F4 | `attention` |
| T32 | "Não" | unit | F4 | `declined` |
| T33 | Opt-out via webhook | unit | F4 | `opt_out` |
| T34 | Expiração 24 h | unit | F4 | `expired` |
| T35 | Público do comunicado | unit | F5 | snapshot |
| T36 | Aprovação obrigatória | unit | F5 | não roda |
| T37 | Pausar/cancelar | unit | F5 | nada novo |
| T38 | Dedupe destinatário | unit | F5 | 1 envio |
| T39 | Progresso | unit | F5 | contadores |
| T40 | Recorrência + dia 31 | unit | F5 | `next_run_at` |
| T41 | Catch-up ≤ 2 h / > 2 h | unit | F5 | 1 execução / perda |
| T42 | Janela de silêncio | unit | F5 | desloca |
| T43 | Flag off no renderer | unit | F3 | sem hooks |
| T44 | CTA por estado | unit | F3 | sem botão mudo |
| T45 | Fluxo ponta a ponta | e2e | F6 | baixa → aviso → resposta → PDF |
| T46 | Comunicado ponta a ponta | e2e | F6 | criar → aprovar → rodar |
| T47 | Stress 500 jobs | stress | F6 | sem perda/duplicata |
| T48 | Trilha íntegra | stress | F6 | `verifyChain()` |

**Gate:** `npm run typecheck && npm run lint && npm run format:check && npm test && npm run test:stress && npm run test:e2e`.

---

## 11. Riscos e mitigação

| Risco | Impacto | Mitigação |
|---|---|---|
| Aprovação da Meta demorar | Alto | F0 separada; templates submetidos cedo |
| Custo por mensagem | Médio | E-mail para massa; WhatsApp só para entrega/aviso |
| Template rejeitado | Alto | Texto utility sem marketing; fail-closed; CTA de correção |
| Relay indisponível | Médio | Fila no relay; retry; UI `relay_offline`; envio continua |
| Relay vazado | Alto | TLS, assinatura, tenant isolation, cifra, retenção curta |
| Token Meta vazado | Alto | Cofre + AAD; nunca no renderer/log |
| Resposta mal interpretada | Alto | Parser restrito + identidade + humano no ambíguo |
| Inbound malicioso | Médio | Dado não confiável; sem execução; sem LLM |
| Janela expirada | Médio | Template de documento; reoferta |
| Duplicidade | Alto | UNIQUEs + wamid + dedupe de evento |
| Documento fiscal vazado | Alto | Templates sem protocolo/valor; cifra; sem link |
| LGPD | Alto | Consentimento, opt-out, retenção, parecer |

---

## 12. Go/no-go

- [ ] Meta Business verificada e WABA criada.
- [ ] Número dedicado do escritório na API oficial.
- [ ] Templates `delivery.offer` e `delivery.document` aprovados.
- [ ] Relay HTTPS implantado com domínio e TLS.
- [ ] Credenciais Meta e SMTP testadas.
- [ ] Parecer jurídico LGPD/ToS registrado.
- [ ] `communicationModuleEnabled=false` no default.
- [ ] Nenhum envio sem canal verificado + pedido.
- [ ] `npm run verify`, `test:stress`, `test:e2e` verdes.
- [ ] T1–T48 executados; `verifyChain()` sem divergência.
- [ ] Runbook em `docs/SUPPORT.md`.
- [ ] UX revisada pelo dono.

### Perguntas abertas

| # | Pergunta | Default proposto |
|---|---|---|
| Q1 | Quem hospeda o relay? | O fornecedor, com um tenant por escritório (ou o escritório, se preferir) |
| Q2 | Provedor SMTP? | Conta do domínio do escritório |
| Q3 | Retenção de mídia/mensagens? | 90 dias (auditoria não expira) |
| Q4 | Opt-out bloqueia entrega fiscal? | Não; só comunicados |
| Q5 | Quem aprova comunicado? | O dono (ou dois operadores) |
| Q6 | Comunicado por WhatsApp? | Desligado por padrão; só com template marketing + opt-in |
| Q7 | Limite de anexo de e-mail? | 20 MB |
| Q8 | Coexistência ou número dedicado? | Coexistência se disponível; senão dedicado |
| Q9 | O produto será Tech Provider Meta? | Sim, para onboarding simples (a decidir) |

---

## 13. Emenda v4.1 (12/dez/2026) — chat humano, coexistência e onboarding

### 13.1 Chat humano no WhatsApp Web (sem automação)

- A tela `/comunicacao/chat` embute o WhatsApp Web em `WebContentsView` com partição própria (`persist:whatsapp-chat`), como um navegador: o operador conversa normalmente.
- **Nenhum script é injetado** nessa view; nenhum conteúdo é lido, enviado ou alterado pelo app. É a "tela do sistema" pedida pelo dono.
- O app **não registra o conteúdo** dessa conversa (privacidade); o que precisar de registro vai pela API ou por ação explícita do operador.
- A sessão é um **dispositivo vinculado** do WhatsApp do escritório (QR). Limites de dispositivos e regras do WhatsApp se aplicam.
- **Risco de banimento por automação: nenhum nessa superfície**, porque não há automação. As regras normais do WhatsApp continuam valendo.

### 13.2 Mesmo número na API e no WhatsApp Web: coexistência

- **Sem coexistência**, um número não pode estar ao mesmo tempo na API oficial e no app/WhatsApp Web.
- Com **coexistência** (Meta chama de "onboarding WhatsApp Business app users"), o mesmo número usa o WhatsApp Business app + Cloud API: mensagens espelhadas, até 6 meses de histórico 1:1, 20 msg/s, até 4 dispositivos vinculados (não WhatsApp para Windows/WearOS), telefone ativo (~14 dias).
- A coexistência é configurada via **Embedded Signup**, normalmente por um **Solution Partner/Tech Provider**. O escritório sozinho tem mais dificuldade.
- Alternativas sem coexistência: (a) número só API; (b) número só app/Web; (c) dois números (humano e automação).

### 13.3 Custo real da API (verificado em 12/dez/2026)

- Correção do "1.000 mensagens grátis": são **1.000 mensagens de serviço grátis por mês por número**, não todas as mensagens. Templates (utility, marketing, authentication) são **cobrados por mensagem entregue**.
- Ordem de grandeza da tabela Meta para o Brasil (dez/2026): utility ≈ US$ 0,0068; marketing ≈ US$ 0,0625; serviço após o grátis ≈ US$ 0,0068 por mensagem.
- O aviso de documentos é **utility** (cobrado); o PDF enviado como resposta livre dentro da janela de 24 h é **serviço** (grátis até 1.000/mês).
- Mensagens recebidas não são cobradas. Sem método de pagamento, a Meta entrega só o que cabe no grátis.
- O app deve mostrar uma **estimativa mensal** antes de ativar e um medidor de uso.

### 13.4 Onboarding plug-and-play por escritório

Assistente em etapas, com validação e aviso:

1. **Boas-vindas e aviso:** uso, custo, opt-in, janela de 24 h, termos da Meta.
2. **Modo:** coexistência (mesmo número do app) ou número dedicado para API.
3. **Conexão Meta:** Embedded Signup (Tech Provider) ou guia passo a passo do painel Meta; ao final, `phoneNumberId`, `wabaId`, token e app secret vão para o cofre.
4. **Chat humano (opcional):** abre o WhatsApp Web para parear o dispositivo.
5. **E-mail (SMTP):** host, porta, usuário, senha, remetente; testar.
6. **Relay:** URL/token; testar.
7. **Templates:** slots, status de aprovação e reenvio.
8. **Simulação de custo:** "com X avisos/mês, o custo estimado é Y".
9. **Teste final:** envia para o próprio escritório e abre a fila.

- Nada é ativado sem "Testar conexão" verde.
- Credenciais nunca saem do Main.
- O assistente pode ser reaberto depois.

### 13.5 Impacto nas fases e testes

- **F0** ganha: validar coexistência (se possível) e o pareamento do WhatsApp Web na view.
- **F1** ganha: view de chat isolada (sem injeção).
- **F3** ganha: onboarding e estimador de custo.
- Novos testes: **T49** chat sem injeção; **T50** onboarding bloqueia sem teste; **T51** estimativa de custo; **T52** coexistência/número inválido.

### 13.6 Riscos novos

| Risco | Mitigação |
|---|---|
| Coexistência exigir parceiro | Ser Tech Provider ou documentar o modo dedicado |
| Custo mal entendido | Estimador + aviso + medidor |
| Limite de dispositivos vinculados | UI mostra e prioriza o chat |
| Número não suportar coexistência | Alternativa de número dedicado |

---

## 14. Emenda v4.2 (12/dez/2026) — divisão final dos canais e e-mail

### 14.1 Papel de cada canal (decisão do dono)

| Canal | Papel | Automação |
|---|---|---|
| **WhatsApp Web (chat)** | conversa humana do escritório com o cliente | nenhuma (só a view) |
| **API do WhatsApp** | avisos automáticos: documentos disponíveis, guia protocolada, comunicados | total |
| **E-mail** | envio normal de documentos, avisos e comunicados | total via SMTP |

- A **API não envia documentos a partir desta emenda**: ela avisa. O PDF sai por e-mail ou pelo chat humano, se o cliente pedir ali.
- Isso reduz custo: 1 template `utility` por aviso; o resto é e-mail.
- O fluxo de consentimento continua: aviso → cliente responde → app envia o e-mail com o PDF.
- `delivery.offer` passa a dizer que os documentos serão enviados por e-mail; novo slot `delivery.email_sent`.

### 14.2 Serviço de e-mail

- **Abstração:** SMTP no Main (`nodemailer`), com credenciais no cofre.
- **Presets no onboarding:** SMTP do domínio do escritório (Zoho, Google Workspace, Hostinger, Locaweb, Microsoft 365), Gmail/Outlook, Brevo, Amazon SES.
- **Recomendação:**
  - avisos e documentos individuais → **SMTP do domínio do escritório** (identidade e resposta caem na caixa certa);
  - comunicados em massa → **Brevo** (SMTP/API, plano gratuito generoso) ou **Amazon SES** (volume alto, custo baixo);
  - Gmail/Outlook pessoal → só teste; limite baixo e bloqueio de envio em massa.
- **Requisitos de entrega:** SPF, DKIM e DMARC do domínio; remetente igual ao domínio autenticado; anexo máximo de 20 MB.
- O assistente testa a conexão e mostra o resultado; a senha nunca sai do Main.

### 14.3 Impacto

- Custo WhatsApp: só avisos `utility` (≈ US$ 0,0068 no Brasil), sem PDF pela API.
- Novos testes: **T53** SMTP do domínio; **T54** anexo acima do limite; **T55** aviso nunca envia PDF pela API.

### 14.4 Wizard de e-mail assistido (v4.3)

```
1. Provedor      → cards: Zoho · Google · Microsoft 365 · Hostinger · Locaweb
                   · Brevo · Amazon SES · Outro SMTP
2. Conta         → david@aurumbit.com.br
                   (Main consulta o MX do domínio e sugere o provedor;
                    sem MX → "domínio sem e-mail configurado" + guia)
3. Credenciais   → usuário + senha/senha de app (campo transitório; vai ao cofre)
4. Remetente     → nome exibido + e-mail (precisa ser do domínio autenticado)
5. Teste         → [Testar conexão] + [Enviar e-mail de teste para mim]
6. Ativar        → só habilita com teste verde
```

- **Catálogo de presets** (versão no app): host, portas, TLS e tipo de senha por provedor; campos avançados editáveis.
- **Auto-detecção por MX** no Main (`node:dns`), sem acessar conteúdo: `google` → Google, `zoho` → Zoho, `outlook` → Microsoft, `secureserver` → GoDaddy, etc. Sem MX → orientar a criar a caixa primeiro.
- **Erros traduzidos:** `535/EAUTH` → "senha inválida ou senha de app necessária"; `ETIMEDOUT` → "servidor/porta/firewall"; `ESOCKET/TLS` → "porta ou segurança errada"; `550` → "remetente não pertence ao domínio autenticado".
- **Segurança:** senha nunca persiste no renderer, não volta no retorno do IPC e não é logada; credenciais ficam no cofre.
- O catálogo e os presets são validados no F0 contra os provedores reais.

---

## 15. Emenda v4.4 (12/dez/2026) — caixa bidirecional (envio + recebimento)

### 15.1 Decisão

A caixa do escritório passa a ser usada para **enviar e receber**:

- **Envio:** SMTP (`nodemailer`), como já definido.
- **Recebimento:** **IMAP** (`imapflow` + `mailparser`), polling de 2 min com IDLE quando o servidor suportar.
- O app **não vira um cliente de e-mail completo**: ele sincroniza a INBOX (ou pasta configurada), mostra as respostas ligadas às comunicações e deixa o resto na caixa do provedor.

### 15.2 Como funciona

1. Uma thread por conta (`email_sync_state`: pasta, `uidValidity`, `uidNext`, último sync).
2. Busca mensagens novas por UID, sem baixar corpo de tudo; `BODY.PEEK[]` e limites de tamanho.
3. Parse com `mailparser`; guarda `Message-ID`, `In-Reply-To`, `References`, remetente, assunto e data.
4. **Casamento exato da resposta:** o e-mail de aviso sai com `Message-ID` determinístico (`<job-<id>@<escritorio>`); a resposta traz `In-Reply-To` → o job certo. Fallback: remetente ↔ `client_channels.external_id` + janela recente.
5. Conteúdo vira `communication_messages(direction='in')` cifrado; o parser de consentimento/opt-out usa os mesmos tokens exatos do WhatsApp.
6. UI "Respostas": thread por cliente, com o job e a ação (enviar documentos, recusar, responder).
7. Marca como lida só depois de persistir; erro não consome a mensagem.

### 15.3 Estabilidade

- TLS obrigatório (993/143 STARTTLS), validação de certificado.
- Reconexão com backoff, timeout, UM worker por conta e `uidValidity` tratado (mudou → resync da pasta).
- Dedupe por `Message-ID`.
- Limite de tamanho e de anexos; nunca baixar tudo.
- Gmail/Zoho/Hostinger/Locaweb: senha ou senha de app. Microsoft 365 pode exigir OAuth2 (fase posterior).
- OAuth2 (Gmail/Microsoft) entra como fase 2 do e-mail, com PKCE e loopback no Electron.

### 15.4 Segurança

- Credenciais no cofre; TLS sempre; sem log de corpo.
- HTML **sanitizado** antes de renderizar; scripts/iframes removidos; imagens remotas bloqueadas por padrão.
- Links abrem no navegador externo, com confirmação; nunca no contexto do app.
- Anexos vão para quarentena de mídia com hash, limite e sem abertura automática; executáveis bloqueados.
- Conteúdo de e-mail é **dado não confiável**: nunca vira instrução, template ou comando.
- Remetente desconhecido é marcado; o casamento de identidade é sempre pelo canal cadastrado.
- Auditoria de sync, falha, consentimento e opt-out; retenção configurável.

### 15.5 Dados

- `email_sync_state` (nova): conta/canal, pasta, `uid_validity`, `uid_next`, `last_sync_at`, `last_error`.
- `communication_messages` ganha: `email_message_id`, `email_in_reply_to`, `email_references`, `email_from`, `email_subject`, `email_uid`, `email_seen_at`.
- Anexos usam `communication_media`.

### 15.6 Testes novos

**T56** sync inicial + incremental; **T57** dedupe por `Message-ID`; **T58** resposta casada por `In-Reply-To`; **T59** HTML sanitizado (script/iframe removidos); **T60** anexo acima do limite; **T61** falha de autenticação não perde mensagem; **T62** `uidValidity` mudou → resync.

### 15.7 Riscos novos

| Risco | Mitigação |
|---|---|
| OAuth exigido (Microsoft/Gmail) | Senha de app no MVP; OAuth2 em fase 2 |
| Provedor com IMAP irregular | Presets validados no F0; erros claros |
| Phishing no inbox | Sanitização, remetente marcado, link externo |
| Caixa grande/travada | Só INBOX, por UID, limites de tamanho |
| Vazamento de e-mail | Criptografia no cofre, retenção, sem log |

---

## 16. Subsistema de e-mail (v4.5)

O detalhamento completo está em [`PLANO_EMAIL.md`](PLANO_EMAIL.md): conectores nativos **Zoho/Google/Outlook**, OAuth2 com PKCE, IMAP/SMTP, modelo de dados (Migration 46), interface própria com menu "E-mail", caminho para escritório sem e-mail profissional e plano de testes/riscos.

Resumo das decisões:

- Menu de topo **E-mail** com inbox de três painéis, composição, anexos e respostas.
- Conectores nativos + genérico; presets validados no E0.
- Sem e-mail profissional: **conta pessoal imediata** (com aviso) ou **criação guiada do profissional**; relay de emergência não é default.
- Envio por SMTP, recebimento por IMAP; OAuth2 para Google/Microsoft/Zoho; Microsoft pode usar Graph quando SMTP AUTH estiver bloqueado.
- `emailModuleEnabled` é independente de `communicationModuleEnabled`.
