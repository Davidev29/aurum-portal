# Estado Atual → Estado Futuro: inclusão do Módulo de Comunicação sem quebrar os fluxos existentes

> **Documento histórico.** Análise datada de 30/11/2026, escrita para o plano v2.x (Telegram no
> MVP). O plano vigente é o [PLANO_V4_WHATSAPP_OFICIAL.md](PLANO_V4_WHATSAPP_OFICIAL.md); este
> texto não descreve necessariamente o estado atual.

- **Data:** 30/nov/2026
- **Status:** Proposto para revisão do dono — acompanha [`PLANO_IMPLEMENTACAO.md`](PLANO_IMPLEMENTACAO.md), a [ADR 0010](../adr/0010-comunicacao-e-entrega-clientes.md) e a [proposta de UX/UI](UX_PROPOSTA.md)
- **Premissa:** o módulo é **aditivo e desligado por padrão**. Nenhum fluxo existente é reescrito; o único toque no caminho atual é um decorator em um seam que já existe.

---

## 1. O software hoje (mapa factual)

### 1.1 Bootstrap — `electron/main/index.ts`

Sequência real de inicialização:

| Ordem | Ação | Linha | Caráter |
|---|---|---|---|
| 1 | `app.requestSingleInstanceLock()` | 88 | existente |
| 2 | `protocol.registerSchemesAsPrivileged([app://])` | 90–101 | existente |
| 3 | `app.setName()` + `app.setAppUserModelId('br.com.aurumbit.desktop')` | 106–107 | **já existe — não mexer** |
| 4 | `broadcast()` via `TrustedContentsRegistry` | 145–149 | existente |
| 5 | `migrateLegacyUserDataDir()` (migração única de pasta) | 215 | existente |
| 6 | `createDatabase()` — aplica `MIGRATIONS` em `schema_migrations` | 218 | aditivo por versão |
| 7 | `closeOrphanedSessions()`, `seedBuiltins()` | 219–220 | existente |
| 8 | `verifyChain()` da auditoria — **nunca bloqueia boot** | 223–241 | existente |
| 9 | `releaseDocumentJobLeases()` — recuperação de jobs | 242 | existente |
| 10 | `dedupeBuiltinServices()`, `healCustomServiceRecipes()` | 246, 262 | existente |
| 11 | `SafeStorageKeyStore` + `VaultService` + `verifyVaultIntegrity()` — **fail-closed** | 281–311 | existente |
| 12 | `createFilesContainer({ db, getSettings, broadcast, masterKey })` | 316 | ponto de injeção |
| 13 | `CertificateService`, `SessionManager` | 324, 344 | existente |
| 14 | `registerIpcHandlers({ db, vault, ..., filesContainer })` | 381–391 | ponto de extensão |
| 15 | Checagem de gravação interrompida | 393–412 | existente |
| 16 | `startObligationReminderScheduler({ db, broadcast })` | 413 | existente |
| 17 | `setPermissionRequestHandler` → nega tudo | 415–418 | existente |
| 18 | `createMainWindow()` + lifecycle | 420–421 | existente |
| 19 | Watcher e purga **somente** com `filesModuleEnabled` | 423–435 | padrão de flag a seguir |
| 20 | `before-quit`: para reminders/watcher/purga, cancela extrações, fecha sessões, **fecha banco**, limpa cache da chave | 177–207 | ponto de desligamento |

**Lição do bootstrap:** módulos opcionais entram **depois** de `registerIpcHandlers` e param **antes** de `database.close()` (linha 204), seguindo exatamente o padrão já usado por watcher/purga/reminders.

### 1.2 Dados — `electron/main/db/`

- `schema.ts` contém as tabelas atuais: `clients` (14), `certificates` (54), `client_obligations`, `obligation_deliveries` (311), `notifications` (338), `document_jobs` (444), `document_files` (472), `document_mandates`, `document_templates`, `credentials`, `sessions`, `audit`…
- `migrations.ts` é uma lista `MIGRATIONS` com `version`, `name`, `sql` em SQL raw (`CREATE TABLE IF NOT EXISTS`, índices nomeados). **Última versão aplicada: 13.**
- `database.ts:31–47` cria `schema_migrations` e aplica somente versões ainda não registradas, cada uma em transação.

### 1.3 IPC e fronteira de confiança

- `ipc/index.ts:314` — `registerIpcHandlers(deps)`.
- `ipc/index.ts:333–348` — wrapper `handle(channel, zodSchema, fn)` faz `assertTrustedSender(event, trusted)` → `schema.parse(raw)` → resposta `IpcResponse<T>`. **Nenhum novo canal pode pular esse wrapper.**
- `electron/main/index.ts:145–149` — `broadcast(channel, payload)` envia somente para `trusted.all()`.
- `electron/preload/index.ts:1–241` — `contextBridge.exposeInMainWorld('aurumBitPortal', api)`; `call()` e `subscribe()` são os dois únicos caminhos renderer→main e main→renderer.
- `shared/contracts.ts` — `AurumBitPortalApi` (linha 1507) e `AurumBitPortalEvents` tipam o bridge; `IPC` centraliza os nomes de canais.

### 1.4 Renderer — `src/`

- `src/components/app-shell.tsx:26–50` — navegação em 3 seções (Operação, Trabalho, Sistema).
- `app-shell.tsx:52–53` e `107–116` — item **Arquivos** entra condicionalmente quando `settings.filesModuleEnabled === true`. **É o molde exato para o item "Comunicação".**
- `app-shell.tsx:235` — `<NotificationCenter />` no cabeçalho (central de avisos de obrigações). **Permanece onde está.**
- `src/app/arquivos/page.tsx:21` — página inteira gated pela mesma flag.
- `src/app/settings/page.tsx:866–874` — switches de `filesModuleEnabled` e `autoProtocolEnabledDefault`.
- `src/lib/obligations-queries.ts` — padrão de React Query + invalidação por evento IPC que deve ser replicado em `src/lib/communication-queries.ts`.

### 1.5 O fluxo documental atual — **a linha de base mais sensível**

```
watcher (chokidar)  →  document_jobs (queued/lease)  →  worker de extração
   →  competência canônica + confidence  →  dry-run  →  commit em document_files
   →  [faixa verde] protocolo direto com 5 guardrails  OU  [faixa âmbar] revisão humana
   →  registerProtocol()  (protocol.ts:126)
   →  registerDelivery()  (container.ts:87 → setDelivery)
   →  obligation_deliveries  (baixa)
   →  document_files.deliveryId preenchido
   →  auditoria delivery.protocol_recorded (HMAC, sem valores extraídos)
   →  broadcast obligations:changed / notifications:changed
   →  FIM DO FLUXO HOJE
```

**Invariante atual que precisa sobreviver:** a baixa é gravada, auditada e reversível por 5 min; `protocol.ts` é síncrono e fail-closed; nenhuma dependência de rede participa dessa decisão.

### 1.6 Notificações e auditoria hoje

- `notifications/obligations-scheduler.ts` — gera avisos de vencimento, roda no boot (5 s) e a cada 6 h, faz dedupe por `(tipo, obrigação, cliente, vencimento)` e emite `notifications:changed`.
- `src/components/notification-center.tsx` — UI da central, com `sonner` para toasts.
- `files/audit.ts` + `db/repositories/audit.ts` — trilha encadeada com `hash_prev/hash`, `verifyChain()` no boot, metadata por allowlist e caminhos em HMAC.
- Flag `filesModuleEnabled: true` (ligada por padrão); **`communicationModuleEnabled` vai nascer `false`**.

---

## 2. Fluxos atuais que são linha de base (não podem mudar)

| # | Fluxo | Encadeamento real | Invariante | Teste que protege hoje |
|---|---|---|---|---|
| B1 | Abertura e cofre | `index.ts:281–311` | Integridade do cofre bloqueia boot se falhar | `tests/unit/vault.test.ts`, `key-store.test.ts`, `security.test.ts` |
| B2 | Sessões isoladas e certificado | `sessions/manager.ts`, `sessions/selection.ts` | TLS escolhe certificado explicitamente; nenhuma seleção automática | `session-manager-hops.test.ts`, `partition.test.ts`, `certificate-*.test.ts` |
| B3 | Protocolo e baixa | `protocol.ts:126–241` → `container.ts:87–139` | Fail-closed, 5 guardrails, sem I/O de rede | `protocol-decisions.test.ts`, `files-container.test.ts` |
| B4 | Arquivos e watcher | `documents/watcher.ts`, `documents/automation.ts` | Fila com lease, dry-run antes de mover, nada destrutivo | `files-watcher.test.ts`, `documents-automation.test.ts`, `files-path.test.ts` |
| B5 | Obrigações e visão mensal | `obligations-month-view.tsx`, `lib/obligations-queries.ts` | Baixa refletida no calendário; feriados e antecedência | `obligations.test.ts`, `e2e/obligations-month-view.spec.ts` |
| B6 | Auditoria encadeada | `files/audit.ts`, `db/repositories/audit.ts` | Append-only, `verifyChain()` no boot, sem valores em claro | `audit-chain.test.ts`, `e2e/files-flows.spec.ts` |
| B7 | Central de avisos | `obligations-scheduler.ts`, `notification-center.tsx` | Dedupe por competência; avisos locais | `obligations.test.ts`, `e2e/aurumbit-portal.spec.ts` |
| B8 | Lock/unlock e IPC confiável | `ipc/trusted.ts`, `handle()` em `ipc/index.ts:333` | `assertTrustedSender` em todo handler; sem canal novo sem Zod | `contracts.test.ts`, `security.test.ts` |

**Regra:** se qualquer um desses testes deixar de passar, a inclusão do módulo está reprovada — mesmo que os testes novos do módulo estejam verdes.

---

## 3. Princípios de inclusão

1. **Adição, não reescrita.** Novos arquivos, novas tabelas, novos canais IPC. Nenhuma linha de `protocol.ts`, `automation.ts`, `watcher.ts`, `manager.ts` ou `certificates/*` é alterada.
2. **Desligado por padrão.** `communicationModuleEnabled: false` — com a flag off, o módulo é inerte: sem conexão, sem envio, sem linhas novas, sem item de menu.
3. **Acoplamento único e explícito.** O único ponto onde o fluxo existente encontra o novo é o decorator em `createFilesContainer()`. Ele usa o seam `input.registerDelivery` que **já existe** (`container.ts:154, 192`).
4. **Migração aditiva e irreversível sem dano.** `CREATE TABLE IF NOT EXISTS`; nenhum `ALTER`, `DROP`, `UPDATE` em tabela existente. Rollback = desligar flag + reverter código; tabelas vazias permanecem inofensivas.
5. **Fronteira preservada.** Renderer continua sem token, sem `fs` e sem caminho de arquivo; novos handlers passam pelo mesmo `handle()` com Zod e `assertTrustedSender`.

---

## 4. Matriz de impacto — por arquivo

| Arquivo | Tipo de mudança | Detalhe | Risco | Proteção |
|---|---|---|---|---|
| `electron/main/db/schema.ts` | **Adição** | **9** tabelas novas no fim do arquivo (`client_channels`, `conversations`, `messages`, `client_delivery_jobs`, `provider_credentials`, `pending_senders`, `delivery_consents`, `message_templates`, `message_template_versions`) | Baixo | Nenhuma tabela existente é editada |
| `electron/main/files/audit.ts` | **Adição** | Builder `appendCommunicationAuditEvent()` + allowlist de `intent`/`urgency` **antes do primeiro evento** | Médio | Usar `appendAuditEvent()` deixaria os eventos fora do `verifyChain()` |
| `electron/main/db/migrations.ts` | **Adição** | Nova entrada `version: 14` | Baixo | `CREATE TABLE IF NOT EXISTS`, transação já existente em `database.ts:37` |
| `electron/main/files/container.ts` | **Alteração mínima** | Decorator em `registerDelivery` | **Médio** — é o único ponto de contato | Seam existente + `files-container.test.ts` + `protocol-decisions.test.ts` |
| `electron/main/documents/protocol.ts` | **Nenhuma** | — | Zero | — |
| `electron/main/documents/automation.ts`, `watcher.ts` | **Nenhuma** | — | Zero | — |
| `electron/main/index.ts` | **Adição** | Import + instância do serviço após `registerIpcHandlers` (≈ linha 392); `stop()` no `before-quit` antes da linha 204; `appUserModelId` **inalterado** | Médio | Seguir o padrão de `stopObligationReminders`/`stopPurgeSchedulerFn` |
| `electron/main/ipc/index.ts` | **Adição** | Novos `handle(...)` no fim; reusa `handle`, `broadcast`, `audit` | Baixo | Nenhuma mudança no wrapper `handle()` |
| `electron/preload/index.ts` | **Adição** | Métodos `comms.*` e eventos no objeto `api`/`events` | Baixo | Mesmos `call()`/`subscribe()` |
| `shared/contracts.ts` | **Adição** | Novos canais em `IPC`, novos tipos e namespaces na API | Médio | Adicionar chave nova em `AurumBitPortalApi` pode quebrar mocks tipados — atualizar mocks no mesmo commit |
| `shared/settings.ts` | **Adição** | 9 chaves + Zod (`communication*`), default `false` para o módulo; só `communicationModuleEnabled` editável em `/settings`, demais em `/comunicacao/configuracao` | Baixo | `settings.test.ts` / `office-settings.test.ts` |
| `src/components/app-shell.tsx` | **Adição** | Item de nav condicional, ao lado do padrão de Arquivos | Baixo | `NotificationCenter` permanece na linha 235 |
| `src/app/settings/page.tsx` | **Adição** | 1 switch novo | Baixo | Segue o padrão das linhas 866–874 |
| `src/components/clients/client-form-dialog.tsx` + `client-form.tsx` | **Adição (v2.6)** | Seção "Contatos de entrega" (`ClientCommunicationSection.tsx`), gated por `communicationModuleEnabled`; reusa `comms:channels:*` com `clientId` do modal | Baixo | Modal continua idêntico com flag off; nenhum campo de `clients` alterado |
| `src/app/comunicacao/**` (6 rotas) | **Novo** | Inbox+conversa, entregas, canais (visão operacional — cadastro primário no modal do cliente v2.6), quarentena, mensagens, configuração — IA canônica em `UX_PROPOSTA.md` | Baixo | Rotas novas, não substituem `/arquivos` nem `/obrigacoes`; `/settings` fica só com o switch global |
| `src/components/communication/*` | **Novo** | 8 componentes + `useCommsInvalidate()`, seguindo `src/components/ui/*` e tokens `--pv-*` | Baixo | Nenhuma dependência nova; `NotificationCenter` existente permanece na linha 235 |
| `src/components/notification-center.tsx` | **Nenhuma** | Central atual continua intacta | Zero | — |
| `docs/adr/0001`, `README.md` | **Emenda** | Declarar comunicação opt-in | Documental | F0 bloqueante (Q7) |

---

## 5. O único ponto de acoplamento real

**Antes** (`createFilesContainer`, `container.ts:192`):

```ts
const registerDelivery = input.registerDelivery ?? createRegisterDelivery(db)
```

**Depois:**

```ts
const baseRegisterDelivery = input.registerDelivery ?? createRegisterDelivery(db)

const registerDelivery: RegisterDeliveryFn = (deliveryInput) => {
  const delivery = baseRegisterDelivery(deliveryInput) // baixa — exatamente como hoje
  try {
    enqueueClientDelivery(db, {
      deliveryId: delivery.id,
      clientId: deliveryInput.clientId,
      obligationId: deliveryInput.obligationId,
      fileId: deliveryInput.fileId,
      competence: deliveryInput.competence,
    }) // INSERT ... ON CONFLICT(delivery_id) DO NOTHING
  } catch (error) {
    // NUNCA desfaz a baixa; auditoria + fila observável cuidam do resto.
    logger.warn('comms.enqueue_failed', { deliveryId: delivery.id })
  }
  return delivery
}
```

Por que isso é seguro:

- `protocol.ts` continua chamando `deps.registerDelivery(...)` e recebendo `{ id, completedAt }` — **contrato idêntico**.
- `registerProtocol()` não sabe que existe comunicação; testes existentes com `registerDelivery` customizado (`protocol-decisions.test.ts:43`) continuam passando sem alteração.
- Com `communicationModuleEnabled = false`, `enqueueClientDelivery()` é no-op — ou seja, o comportamento é **bit a bit igual ao de hoje**.
- O `UNIQUE(delivery_id)` garante que reattempts não dupliquem a entrega.

---

## 6. Bootstrap: antes e depois

**Hoje** (`index.ts`):

```
... verifyChain() → releaseDocumentJobLeases() → vault → filesContainer
→ registerIpcHandlers(...) → startObligationReminderScheduler()
→ createMainWindow() → [se flag] watcher + purge
→ before-quit: reminders → watcher → purge → extrações → sessões → banco → chave
```

**Depois** (adições marcadas com `+`):

```
... verifyChain() → releaseDocumentJobLeases() → vault → filesContainer
→ registerIpcHandlers(...)
+ → communicationService = createCommunicationService({ db, keyStore, getSettings, broadcast, resource, audit })
+ → registerCommunicationIpcHandlers(...)   [ou dentro de registerIpcHandlers, por deps]
  → startObligationReminderScheduler()
  → createMainWindow()
  → [se flag] watcher + purge
+ → [se communicationModuleEnabled] communicationService.start()
→ before-quit:
+   communicationService.stop()   ← ANTES de database.close() (linha 204)
    reminders → watcher → purge → extrações → sessões → banco → chave
```

**Regra de ouro do desligamento:** `stop()` cancela o long polling, derruba o WebSocket do relay e libera leases; se chamado depois de `database.close()`, gravaria em banco fechado. Por isso entra antes da linha 204, junto dos outros stops.

---

## 7. Renderer: antes e depois

| Elemento | Hoje | Depois |
|---|---|---|
| Nav "Trabalho" | Assinatura digital, Sessões, [Arquivos se flag] | + **Comunicação** (se `communicationModuleEnabled`), mesmo padrão `filesEnabled` |
| Cabeçalho | `<NotificationCenter />` de obrigações | **Inalterado**; alertas de entrega aparecem como notificação nativa do Windows, não dentro da central antiga |
| `/obrigacoes` | Visão mensal com faixas verde/âmbar | **Inalterada**; o job de entrega é visível como novo estado na fila, sem mudar a visão mensal |
| `/arquivos` | Explorador + revisão + protocolo | **Inalterado**; o botão "Protocolar" continua idêntico |
| Configurações | Switches de Arquivos/Auto-protocol | + switch "Comunicação com clientes" (default off) |
| Nova rota `/comunicacao` | — | Inbox por cliente + fila de entregas + cadastro/verificação de canal |

**Nenhuma página existente é removida, renomeada ou tem seu layout alterado.**

---

## 8. Migração de dados — o que é seguro

- A migration 14 **só cria tabelas novas**. Não há `ALTER TABLE` em `clients`, `document_files`, `obligation_deliveries` ou `notifications`.
- Consequência direta: o `verifyChain()` da auditoria continua enxergando exatamente a mesma tabela de auditoria; novos eventos são **append** com os mesmos campos `hash_prev/hash`.
- Bancos antigos (versão 13) e bancos novos (versão 14) abrem igual; a migração é aplicada no boot por `database.ts:44–47`.
- Sem `DROP`/`DELETE`: desinstalar a versão nova e voltar à anterior deixa apenas tabelas órfãs vazias, que a versão antiga ignora.

---

## 9. Rollback e contenção

| Situação | Ação | Efeito |
|---|---|---|
| Bug no envio | Desligar `communicationModuleEnabled` em Configurações | Dispatcher para; fila preservada; nenhum pacote de rede |
| Bug no decorator | Revert de `container.ts` apenas | Volta ao `registerDelivery` original; baixa continua idêntica |
| Credencial do provider vazada | Revogar token no provedor + apagar do cofre via ferramenta existente | Nenhuma mensagem nova; histórico local permanece |
| Migration problemática | Reverter código, **não** editar migration já aplicada | Tabelas vazias permanecem; `schema_migrations` intacto |
| Webhook da Meta Inválido | Desligar F4 e manter Telegram | Nada do MVP é afetado (F4 é independente) |

**Nunca:** apagar tabelas, apagar mensagens, editar eventos de auditoria, apagar `obligation_deliveries` para "desfazer" um envio.

---

## 10. Testes de não regressão (gate obrigatório)

### 10.1 Suíte existente — deve continuar verde, sem edição

| Comando | O que protege |
|---|---|
| `npm run typecheck` | Contratos (`AurumBitPortalApi`, IPC, schemas Zod) |
| `npm run lint`, `npm run format:check` | Padrão do repositório |
| `npm test` | `protocol-decisions`, `files-container`, `documents-automation`, `files-watcher`, `obligations`, `audit-chain`, `vault`, `key-store`, `security`, `contracts`, `office-settings` — ou seja, B1–B8 |
| `npm run test:e2e` | `files-flows`, `files-mandate-retention`, `obligations-month-view`, `aurumbit-portal`, `pdf-sign` |
| `npm run test:stress` | `files-replication-stress`, `obligations-audit-sessions-stress`, `vault-pdf-stress` |

### 10.2 Testes novos — específicos da inclusão

| Arquivo | Garante |
|---|---|
| `tests/unit/client-delivery-outbox.test.ts` | decorator não altera o resultado de `registerProtocol`; `deliveryId` único; sem canal → `attention` |
| `tests/unit/communication-dispatcher.test.ts` | FIFO, lease, retry, `sent` só com `providerMessageId` |
| `tests/unit/communication-native-notifier.test.ts` | `appUserModelId` existente reutilizado; alerta sem conteúdo |
| `tests/unit/communication-ipc-contracts.test.ts` | novos canais passam por `assertTrustedSender` + Zod |
| `tests/unit/communication-audit.test.ts` | `verifyChain()` continua OK após eventos novos |
| `tests/e2e/communication-flows.spec.ts` | protocolar → baixa → entrega na conversa; conversa → resposta do operador |
| `tests/stress/communication-delivery-stress.test.ts` | 500 entregas sem duplicata e sem perda |

### 10.3 Regra de gate

Uma fase só é considerada concluída quando **as duas colunas** estiverem verdes. Se um teste existente precisar ser **editado** para passar, isso é sinal de regressão — revisar o ponto de inclusão antes de seguir.

---

## 11. Ordem de materialização (checkpoints)

| Checkpoint | Materializa | Gate para seguir |
|---|---|---|
| CP0 | ADR 0010 + emenda de `README`/ADR 0001 + respostas Q1–Q7 | Dono aprovou a mudança de posicionamento |
| CP1 | Migration 14 + **9 tabelas** (`delivery_consents`, `message_templates`, `message_template_versions` + 6) + builder de auditoria encadeado + repos + provider/TriageService fake + dispatcher das duas fases + renderizador de mensagens inerte | `npm run verify` limpo; **zero chamadas de rede**; suíte antiga intacta |
| CP2 | Flag `false` no default, nav e settings com item condicional, `/comunicacao` vazio com estado "desligado" | Boot com flag off é indistinguível do de hoje (E2E compara) |
| CP3 | Telegram + inbox + notificação nativa | E2E de mensagem recebida/respondida; nenhum teste antigo editado |
| CP4 | Decorator ligado ao protocolo + fila de entregas | E2E ponta a ponta; `protocol-decisions.test.ts` passa **sem alteração** |
| CP5 | Stress, retenção, runbook, go/no-go | `test:stress` + `test:e2e` verdes |
| CP6 | WhatsApp **somente redirecionamento** (F4.0 → F4.1, se Q2/Q3); Q8 pode habilitar entrega sob consentimento | Assinatura válida/inválida; nenhuma conversa `open` sem Q8; rounds de segurança |

**Ponto de parada mais importante:** CP2. Depois dele, o app já "contém" o módulo, mas se comporta exatamente como hoje. É o checkpoint que prova a inclusão sem quebra antes de qualquer envio real.

---

## 12. O que muda e o que não muda para o usuário

| Não muda | Muda (somente com a flag ligada) |
|---|---|
| Login, cofre, certificados, sessões isoladas | Novo menu "Comunicação" |
| Emissão de PDF e assinatura PAdES | Inbox com conversas por cliente |
| Visão mensal de obrigações e faixas verde/âmbar | Cadastro/verificação de canal do cliente |
| Protocolo direto com os 5 guardrails | Depois da baixa: documento enviado ao cliente |
| Explorador/Arquivos, watcher e retenção | Fila de entregas com retry e estados |
| Central de Avisos no cabeçalho | Alertas do Windows para mensagem/entrega/falha |
| Trilha de auditoria e `verifyChain()` | Novos eventos `client_delivery.*` na mesma trilha |
| Backup e pasta de dados | Nada — permanece local e responsabilidade do operador |

---

## 13. Assinatura de revisão

| Item | Decisão do dono |
|---|---|
| Q1 — Telegram como provider inicial | ☐ |
| Q2 — Relay HTTPS para WhatsApp | ☐ |
| Q3 — Template de documento aprovado | ☐ |
| Q4 — PDF / link / só protocolo | ☐ |
| Q5 — Múltiplos atendentes | ☐ |
| Q6 — Retenção das mensagens | ☐ |
| Q7 — Emenda de README + ADR 0001 | ☐ |
| CP2 — "app contém o módulo, mas se comporta como hoje" é o gate obrigatório | ☐ |

> **Nenhuma linha de código de produção será escrita antes da confirmação destes itens.**
