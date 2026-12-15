# ADR 0010 — Módulo de Comunicação, Triagem e Entrega ao Cliente

- **Status:** Revisão 2.7 proposta (fechada para execução) — Q4/Q6/Q7/Q9 resolvidas; Q1/Q8 com defaults; Q2/Q3/Q5 postergadas; canal Telegram superado na prática pelo [plano v4](../comunicacao/PLANO_V4_WHATSAPP_OFICIAL.md) (WhatsApp oficial + e-mail)
- **UX/UI:** [`docs/comunicacao/UX_PROPOSTA.md`](../comunicacao/UX_PROPOSTA.md) — incorporada ao plano v2.7
- **Correções v2.5:** `messages.delivery_id` não-único (thanks + documento), `delivery_consents.channel_id` + regra do mesmo canal, `MAX_DOCUMENT_BYTES=48MB`, prioridade `review > attention`, parse sem `s` isolado com normalização NFD, `comms:templates:test`, purge nunca toca prova de entrega, Q9 no go/no-go, T49 (oferta única)
- **Correções v2.7 (fechamento):** R20 WhatsApp cadastrável desde o MVP (só cadastra/quarentena até F4.1); R21 bot envia código de verificação; R22 `consent_at` na 1ª oferta; R23 Q9 criar slots (`comms:templates:create` + T51); Q7 emendada; Q6 90 dias confirmado
- **Data:** 30/nov/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0001 (emenda opt-in), 0002 (export estático), 0004/0005 (cofre), 0009 (arquivos e automação documental)
- **Substitui:** ADR 0010 v1
- **Correções:** [`docs/comunicacao/REVISAO_V2.md`](../comunicacao/REVISAO_V2.md)

## Contexto

O ADR 0009 entregou `protocolo → baixa`: `registerProtocol()` grava `obligation_deliveries` e para. O dono definiu o objetivo:

> "O escritório conversar com o cliente... Protocolou uma documentação? Dá baixa no sistema e envia para o cliente em sequência."
>
> "Quero um bot para triar atendimento. Um que não seja o do próprio WhatsApp."

Isso tensiona a ADR 0001 (local-only, sem nuvem/telemetria) e exige decisão explícita, não inclusão silenciosa. Há também assimetria de canal: Telegram aceita long polling direto; WhatsApp Cloud API exige webhook público e template aprovado.

## Decisões

1. **Emenda controlada à ADR 0001 — opt-in e desligado por padrão.** `communicationModuleEnabled: false`. Nenhum dado sai sem módulo ligado, consentimento no canal e canal verificado. README e ADR 0001 são emendados no mesmo commit da feature (Q7).

2. **Um canal, dois fluxos, duas filas, três origens.** Conversa (humano, `operator`) e entrega automática (`system`) não compartilham fila; resposta automática do bot é `origin: 'triage'`, com `actorType: 'triage'` na auditoria. Sem isso, não é possível responder em auditoria quem falou.

3. **Envio fora de `registerProtocol()`.** `protocol.ts` permanece síncrono, fail-closed e intocável. A ligação é um decorator em `createFilesContainer()`, usando o seam `input.registerDelivery` que já existe.

4. **Outbox persistente em duas fases (Q4 resolvida).** Link é **rejeitado por arquitetura**: não existe hospedagem compatível com local-only — nuvem criaria cópia de documento fiscal fora do cofre e tunnel/NAT exporia a estação. O fluxo é: baixa → aviso ao cliente ("o escritório enviou documentos; quer receber aqui?") → **consentimento explícito** → PDF direto. `client_delivery_jobs` com `deliveryId` UNIQUE, lease, `attempts`, backoff, FIFO, `provider_rate_limit_until` com teto. Nova tabela `delivery_consents` guarda oferta, expiração (24 h), resposta e `answer_message_id` UNIQUE. Sem consentimento verificado, nenhum PDF sai.

5. **Provedor abstrato; Telegram primeiro; WhatsApp redireciona no MVP.** `CommunicationProvider` com `telegram.ts` (MVP), `whatsapp-redirect.ts` (F4.1) e `fake.ts`. O `n8n.ts` é implementação opcional de `TriageService`, não de provider. **Q8 em aberto:** habilitar em F4.1 a mesma entrega sob consentimento pelo WhatsApp (a resposta do cliente abre a janela de 24 h da Cloud API, permitindo documento em texto livre). Default: redirecionamento apenas. **`whatsapp-web.js`/Baileys/WAHA rejeitados em produção.**

6. **Triagem própria e plugável.** Contrato `TriageService.classify()`; implementação default `rules.ts` local (zero dependência), `n8n.ts` opt-in via HTTPS e `fake.ts` determinístico. Auto-reply desligado por padrão, só com `confidence ≥ 0.85`. Falha do serviço cai para humano; a inbox nunca trava. O serviço recebe `conversationRef` HMAC e texto redigido — nunca `clientId`, PDF ou caminho.

7. **Migration 14 completa e única**, com **nove** tabelas: `client_channels`, `conversations`, `messages`, `client_delivery_jobs`, `provider_credentials`, `pending_senders`, `delivery_consents`, `message_templates`, `message_template_versions`. Sem `ALTER`/`DROP` em tabela existente. Chaves de dedupe: `UNIQUE(provider, externalId)`, `UNIQUE(providerMessageId)`, `UNIQUE(clientMessageId)`, `UNIQUE(deliveryId)`.

8. **Auditoria na cadeia existente — decisão corrigida.** `appendAuditEvent()` não grava `auditChain`; portanto **todos** os eventos novos usam `appendCommunicationAuditEvent()`, espelhando `appendFileAuditEvent()` e gravando `audit_events` + `audit_event_meta` + `audit_chain`. Um único `verifyChain()` no boot. Metadata por allowlist; `intent`/`urgency` entram na allowlist em F1, antes do primeiro evento. Cadeia paralela com `parent_hash` cruzado foi rejeitada: complexidade sem benefício proporcional.

9. **Criptografia em repouso em F0 (decisão) e F1 (implementação).** Padrão recomendado: cifragem de campo com `VaultService` (`secret_enc`, `body_enc`, AAD `comms:*`), sem nova dependência nativa — coerente com a ADR 0009. SQLCipher só se um **spike em F0** validar rebuild de `better-sqlite3`, `electron-builder` e CI; nesse caso a ADR 0009 precisa de emenda. Não postergar para F5.

10. **Notificação nativa no Main.** Reaproveitar `app.setAppUserModelId('br.com.aurumbit.desktop')` já definido em `index.ts:107` — trocar o valor quebraria taskbar, jump list e updates. `toastXml.appId` no Windows. Alertar mensagem recebida (se janela não focada), entrega concluída e falha; nunca alertar envio do próprio operador nem eco do provider. Nunca incluir corpo, protocolo ou valor extraído.

11. **Allowlist e quarentena.** Remetente fora de `client_channels` vai para `pending_senders` + `conversations.status='quarantine'`, com auto-reply único por 24 h. Promoção libera conversa, **não** entrega (exige `consent_at` + `verified_at`). WhatsApp nunca gera conversa `open` nem mensagem de atendimento.

12. **Histórico append-only.** `messages` sem `edited_at`; correção é nova mensagem com `reply_to_message_id`. Purge por retenção não toca auditoria nem prova de entrega.

13. **IA e UX de terminal controlado (v2.4).** Sete superfícies sob `/comunicacao` (inbox, fila, canais, quarentena, mensagens, configuração) com config do provider consolidada em `/comunicacao/configuracao` e `/settings` limitado ao switch global. Nenhum estado da fila sem ação primária; `last_error_code` é a chave da CTA; erro legível substitui stack trace; notificação é sinal, nunca conteúdo; Central de Avisos existente permanece intacta. Componentes e tokens `--pv-*` reaproveitados, sem dependência nova. A proposta completa está em `UX_PROPOSTA.md`.

14. **Mensagens são conteúdo parametrizável, não código (v2.3).** Central em `message_templates` com slots fixos (`delivery.offer`, `consent.thanks`, `consent.declined_ack`, `consent.reminder`, `unknown.sender.auto_reply`, `triage.fallback`, `whatsapp.redirect`), texto editável pelo escritório, `message_template_versions` append-only, restauração auditada e prévia antes de salvar. Renderização no Main por allowlist de variáveis (`cliente`, `obrigacao`, `competencia`, `escritorio`, `link_bot`, `prazo`); `protocolo`, `valor`, `cpf/cnpj` e caminhos são **proibidos**. Texto efetivamente enviado fica em `messages.body`/`body_enc`. No WhatsApp, editar texto volta para `approval_status='pending'` e exige nova aprovação da Meta (fail-closed enquanto pendente).

15. **Contatos no modal do cliente (v2.6).** `client_channels` nasce no cadastro do cliente — seção "Contatos de entrega" em `ClientFormDialog`/detalhe, gated pela flag, reusando `comms:channels:*`. `/comunicacao/canais` é visão operacional (verificação em lote, revogação, `attention`). `phone/email` de `clients` não viram canal sem verificação + consentimento. Sem canal elegível, a automação vai para `attention` com orientação de cadastro.

## Consequências

**Positivas**

- Fecha protocolo → baixa → cliente → confirmação com prova na trilha já existente.
- Zero dependência nativa no caminho padrão; reaproveita IPC Zod, Drizzle, cofre, workers e React Query.
- Triagem evolui sem tocar no produto (prompt/prompt versionado fora, se usado n8n).
- WhatsApp fica fora do caminho crítico e fora do negócio.

**Negativas**

- Quebra a promessa literal de "sem comunicação externa" da ADR 0001 — mitigada por opt-in, consentimento e documentação; é reposicionamento de produto.
- Dados de cliente passam por terceiros; parecer jurídico é pré-requisito de produção.
- WhatsApp fora da janela de 24 h depende de template aprovado e de relay público.
- Mais um estado na fila (`review`, `attention`, `dead`) exige UI com ação obrigatória.
- Se SQLCipher for escolhido, empacotamento e CI mudam (ADR 0009 emendada).

## Alternativas consideradas

1. Envio dentro de `registerProtocol()` — rejeitado: I/O de rede faria a baixa falhar e duplicaria envios.
2. Fila única para conversa e entrega — rejeitado: perde autoria e auditoria.
3. `whatsapp-web.js`/Baileys/WAHA em produção — rejeitado: risco de banimento e sessão instável.
4. Webhook da Meta direto na estação — rejeitado: exige endpoint público na máquina do escritório.
5. Bot de triagem embutido do WhatsApp — rejeitado pelo dono: quer triagem própria, desacoplada.
6. LLM embutido no produto — rejeitado: `TriageService` plugável, LLM externo e opt-in.
7. Eventos novos via `appendAuditEvent()` — rejeitado: invisíveis ao `verifyChain()`.
8. SQLCipher sem spike — rejeitado: risco de empacotamento e contradição com ADR 0009.

## Pendências

| # | Pergunta | Bloqueia | Default |
|---|---|---|---|
| ~~Q4~~ | ~~PDF / link / só protocolo?~~ **Resolvida:** PDF direto após "sim"; link rejeitado | — | PDF sob consentimento |
| Q8 | WhatsApp só redireciona ou também entrega PDF em F4.1? | F4.1 | Redirecionamento apenas |
| Q9 | O escritório pode criar **novos slots** de mensagem, ou só editar os 7 existentes? | F2 (UI) | Só editar os existentes (mais seguro) |
| Q7 | Emendar README e ADR 0001? | F0 | Rascunho em F0 |
| Q1 | Telegram no MVP? | F2 | Telegram |
| Q5 | Múltiplos atendentes? | UI em F5 | Schema suporta |
| Q6 | Retenção | F5 | 90 dias |
| Q2/Q3 | Relay e template Meta | F4.0/F4.1 | Postergar |
