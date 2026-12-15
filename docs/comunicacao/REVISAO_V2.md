# Revisão crítica — Plano v2.0 (Módulo de Comunicação, Triagem e Entrega)

> **Documento histórico.** Revisão datada de 30/11/2026 do plano v2.0; a versão corrigida (v2.1)
> foi depois superada pela v3.1 e pela v4. Consulte
> [PLANO_V4_WHATSAPP_OFICIAL.md](PLANO_V4_WHATSAPP_OFICIAL.md) para o plano vigente.

- **Data:** 30/nov/2026
- **Resultado:** 18 achados — 6 altos, 9 médios, 3 baixos. **Plano aprovado com correções**; a versão corrigida é [`PLANO_IMPLEMENTACAO.md`](PLANO_IMPLEMENTACAO.md) **v2.1**.
- **Método:** confrontei o plano entregue com o código real (`vault/service.ts`, `vault/key-store.ts`, `files/audit.ts`, `db/repositories/audit.ts`, `shared/settings.ts`, `db/schema.ts`, `migrations.ts`, `index.ts`).

---

## Achados

| # | Sev | Onde | Problema | Correção aplicada |
|---|---|---|---|---|
| R1 | **Alto** | Fases / testes | T7 (webhook com assinatura inválida) está no gate de F1, mas o relay do WhatsApp só existe em F4.1. Gate impossível. | T7 movido para o gate de **F4.1**. F1 fica com T1–T6, T8–T14, T20–T23, T27–T31. |
| R2 | **Alto** | `provider_credentials` | `vault_ref` não existe como conceito: `SafeStorageKeyStore` (`key-store.ts:8–61`) guarda **apenas a chave mestra**; `VaultService` (`vault/service.ts`) é só `encryptString/decryptString`. Um `vault_ref` apontando para "chave no cofre" não tem implementação. | Tabela passa a ter `secret_enc TEXT NOT NULL`, cifrada com `vault.encryptString(secret, 'comms:credential:v1')`. `vault_ref` vira **rótulo de domínio/AAD**, não ponteiro de arquivo. |
| R3 | **Alto** | Auditoria | O plano diz "todos os eventos novos entram na mesma cadeia". **Falso**: `appendAuditEvent()` (`db/repositories/audit.ts:26–37`) só insere em `audit_events` — não grava `auditChain` nem `auditEventMeta`. Quem faz isso é `appendFileAuditEvent()` (`files/audit.ts:228–286`), com allowlist em `eventMetadata()` (linhas 168–181). `verifyChain()` enxergaria apenas os eventos encadeados. | Novos eventos usam um builder encadeado (`appendCommunicationAuditEvent`) que espelha `appendFileAuditEvent`, gravando as três tabelas. Eventos faltantes adicionados: `client_delivery.approved`, `client_delivery.channel_linked`, `pending_sender.promoted`, `pending_sender.auto_replied`. |
| R4 | **Alto** | `messages` | Coluna `edited_at` contradiz "messages append-only; operador só marca `read_at`". Editar mensagem quebraria a premissa de trilha. | `edited_at` removida. Correção de texto, se algum dia existir, será nova mensagem com `reply_to_message_id`, nunca UPDATE. |
| R5 | **Alto** | `messages` | FL5 diz "grava mensagem pending", "marca failed", "ícone de pendente" — mas a tabela não tem `status`. Estado de envio não existe no modelo. | Adicionadas `status ('pending','sending','sent','failed')` e `provider_error_code`. |
| R6 | **Médio** | `client_channels` / IPC | `comms:channels:verify` recebe `{ channelId, code }`, mas não há onde guardar o código, expiração ou tentativas. | Adicionadas `verify_code_hash`, `verify_code_expires_at`, `verify_attempts`. Hash, nunca código em claro. |
| R7 | **Médio** | Dispatcher | 429 seta `provider_rate_limit_until` e **não incrementa `attempts`** — sem teto, job pode ficar preso indefinidamente em 429. | Adicionado `rate_limit_retries`; após 5 ocorrências → `dead` + alerta. Espera é feita por lease/reagendamento, nunca `sleep` bloqueante no worker. |
| R8 | **Alto** | Nomenclatura | Os mesmos rótulos F1–F9 designam **fluxos** e **fases**. "F2" é ao mesmo tempo "Dispatcher envia o documento" e "Telegram end-to-end"; "F4" é "Mensagem recebida → triagem" e "WhatsApp". Isso torna o plano ambíguo em revisão e em código. | Fluxos renomeados **FL1–FL9**. Fases permanecem **F0–F5**, F4.0/F4.1. |
| R9 | **Médio** | Q1–Q7 | "Apenas Q4 bloqueia F1" contradiz o go/no-go (ADR v2 aprovada + README reescritos) e a tabela F0 ("Q4 e Q1 respondidas"). Q7, na prática, bloqueia o início. | Declaração corrigida: **Q4 bloqueia código de F1**; **Q7 bloqueia F0** (documentação, antes de F1); Q1 tem default Telegram e só precisa de confirmação antes de F2; Q2/Q3 ficam em F4.0. |
| R10 | **Médio** | Gates | Tabela de fases marca T1–T14/T20–T22/T27 em F1, mas o item 13 inclui T23, T25 e T28–T31 em F1, enquanto a matriz coloca T25 em F5 e T26 em F2. | Gates realinhados por fase: F1 = T1–T6, T8–T14, T20–T23, T27–T31; F2 = T15–T17, T22, T26; F3 = T18(parcial), T24; F4.1 = T7, T32; F5 = T18, T19, T25, T26(doc). |
| R11 | **Médio** | `pending_senders` | Promoção cria `client_channel` com `verified_at = NULL`, mas o dispatcher exige canal **verificado** para enviar. Usuário promoveria e ainda não conseguiria entregar. | Explicitado: promoção libera **conversa**, não entrega. Envio exige `consent_at` + `verified_at` + `enabled`. |
| R12 | **Médio** | `comms:credentials:upsert` | "Renderer nunca vê token" é falso se o operador digita o token num formulário React. | Exceção documentada: entrada transiente no renderer, sem persistência em estado/React Query, sem log, sem devolução no retorno; token trafega uma vez no IPC e é cifrado no Main. Alternativa futura: prompt nativo. |
| R13 | **Médio** | Criptografia | "Decidida em F0, implementada em F1" sem spike. SQLCipher exige rebuild nativo de `better-sqlite3`, mexe em `electron-builder`/CI e contradiz ADR 0009 ("zero dependência nativa no MVP"). | F0 passa a incluir **spike técnico obrigatório**. Defaults: (A) cifragem de campo via `VaultService` — recomendado, sem novo binário; (B) SQLCipher somente se o spike passar em `dist:dir` + CI. Schema já reserva `body_enc`. |
| R14 | **Baixo** | WhatsApp | `conversations.provider` aceita `whatsapp`, mas FL9 diz que nenhuma conversa de atendimento é criada. | Invariante explícito: linhas `whatsapp` em `conversations` existem **somente** com `status='quarantine'`; nunca viram `open`, nunca geram `messages` de atendimento. |
| R15 | **Médio** | Flag de revisão | `communicationReviewBeforeSend` default `true` nas primeiras 4 semanas, mas F5 diz "desligado por padrão" — transição sem critério. | Definido: `true` em F1–F3; F5 só altera o default para `false` após aceite do dono + 4 semanas sem erro de envio; auditoria `client_delivery.approved` obrigatória. |
| R16 | **Baixo** | Settings | `communicationTriageEndpoint` sem validação de esquema; `autoReply=true` poderia ficar órfão de `triageEnabled=false`. | Zod exige `https://`; validação cruza as duas flags e rejeita combinação inválida. |
| R17 | **Baixo** | Auditoria | Faltam eventos para promoção de remetente, auto-reply e aprovação manual. | Eventos adicionados à allowlist (ver R3). |
| R18 | **Baixo** | FK | `client_delivery_jobs.delivery_id ... ON DELETE CASCADE` apagaria o job (e a prova de entrega) se uma baixa for removida. | Documentado: `obligation_deliveries` **nunca é deletada**; exclusão manual é fora do fluxo e bloqueada por teste. |

---

## O que ficou mantido (sem objeção)

- Bot de triagem **próprio e plugável** (`TriageService`), com `rules.ts` local como default, `n8n.ts` opt-in e `fake.ts` determinístico. Boa decisão: mantém o produto livre de LLM embutido.
- WhatsApp **somente redirecionamento**, F4 separada em F4.0 (operacional) e F4.1 (código). Correta a distinção entre processo externo e engenharia.
- Migration 14 **completa** e única — coerente com `MIGRATIONS` append-only por versão (`database.ts:37–47`).
- `pending_senders` + quarentena — necessário contra engenharia social; o auto-reply único por 24 h está bem especificado.
- `origin: 'triage'` distinto de `system` e `operator` — preserva autoria.
- Reaproveitamento do `app.setAppUserModelId('br.com.aurumbit.desktop')` em `index.ts:107`.
- Estados `review`, `attention` e `dead` com ação obrigatória na UI — evita beco sem saída.
- Defaults documentados para Q1, Q2, Q3, Q5, Q6 — destrava o cronograma sem decisão formal imediata.

---

## Impacto no cronograma

Nenhuma fase nova. As correções R2–R7 e R13 são **schema/ADR**, então precisam entrar em **F0/F1 antes da primeira linha de código** — depois de F1, mudariam a Migration 14 já aplicada e gerariam retrabalho. É o mesmo princípio que o dono já adotou em "Migration 14 completa, não incremental".
