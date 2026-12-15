# AurumBit Portal — Plano de Implementação: Módulo de Arquivos e Automação Documental

> **Documento histórico.** Plano de 28/11/2026; o módulo de Arquivos e Automação Documental está
> implementado no produto. Este texto não descreve necessariamente o comportamento atual;
> consulte [Protocolo e Substituição de Documentos](../../knowledge/protocolo-substituicao-documentos.md)
> para o presente.

> **Status:** PLANO COMPLETO — nada implementado por este documento. Data: 28/nov/2026.
> **Revisão 2 (28/nov/2026):** aprofundamento do editor de âncoras (tamanho totalmente livre, interação fluida) e da tela de obrigações (painel "Prontos para protocolar" × "Atenção necessária", com protocolar direto ou conferir). Nova decisão de produto: **protocolar direto é permitido quando o documento é reconhecido de imediato**, com os guardrails de D16.
> **Base:** [`docs/ESTUDO_MODULO_ARQUIVOS_AUTOMACAO.md`](../ESTUDO_MODULO_ARQUIVOS_AUTOMACAO.md) (sete avaliações independentes) e [`docs/adr/0009-arquivos-automacao-documental.md`](../adr/0009-arquivos-automacao-documental.md) (decisão proposta).
> **Árvore examinada:** HEAD `daec442fac1716f9cc00db75e0713c317b81544f` com modificações não commitadas. Este plano **não alterou** nenhum daqueles arquivos.
> **Ordem recomendada (sujeita a aprovação do dono):** (1) F0 spike; (2) F1 fundação + trilha de auditoria aditiva; (3) F2 templates/extração/dry-run; (4) F3 watcher/arquivamento; (5) F4 UI e visão global; (6) F5 endurecimento e docs. **Nada de extração automática entra em build distribuível antes do P0-3 (trilha) e do P0-7 (semântica arquivar≠entregar).**
> **Regra de ouro:** antes de escrever qualquer componente Next.js, ler o guia em `node_modules/next/dist/docs/` conforme `AGENTS.md` (Next 16.4.6 tem mudanças que quebram APIs/convenções antigas).

---

## Sumário

1. Contexto e fatos verificados
2. Decisões de arquitetura (D1–D18)
3. Modelo de dados e migração v12
4. Contrato IPC / preload / erros
5. Storage: containment no Windows
6. Pipeline de extração e arquivamento
7. Templates de âncoras e replicação
8. Segurança, limites e auditoria
9. Renderer: rotas, componentes, jornadas e textos
10. Testes, fixtures e portões
11. Documentação e ADR
12. Fases de implementação (arquivos tocados, esforço, verificação)
13. Riscos top e mitigações
14. Fora de escopo, pendências e glossário

---

## 1. Contexto e fatos verificados

### 1.1 Decisões do dono da proposta — não reabrir

1. A filosofia **mock → robô replicável** permanece: template criado uma vez, clonado para outros clientes sem nova parametrização.
2. A nomenclatura **`PGDAS DEC -> 10.2026.pdf`** e a estrutura **`<rootPath>/<Cliente>/<Obrigação>/`** são mantidas. Colisões recebem sufixo ` (2)` (padrão ADR 0008) e o tipo do documento vai para o metadado.
3. A separação de visões é mantida: **árvore no modal do cliente** × **explorador global em "Meus Arquivos"**, separado por clientes ativos/inativos.
4. Acesso a disco exclusivamente no Main; Renderer consome IPC validado com Zod.

### 1.2 Fatos do código (verificados em 28/nov/2026)

- **Não é monorepo.** Um `package.json` na raiz; `electron/` (main+preload), `src/` (renderer), `shared/` (contratos). Electron 45.2.1, Next 16.4.6, React 19.3.1, Zod 4.6.7, Drizzle 0.45.4, better-sqlite3 13.0.3, pdfjs-dist 6.5.438, Vitest 5.1.0, Node `.node-version` = `22`, `engines.node >= 22`.
- **Bootstrap:** `electron/main/index.ts:197-368`; serviços com `Deps` injetados (`VaultService`, `CertificateService`, `SessionManager`), sem container de DI. `registerIpcHandlers({ db, vault, certificates, sessions, trusted, broadcast, ... })` em `:368`.
- **IPC:** catálogo `IPC` em `shared/contracts.ts:64-229` (**não** em `shared/ipc.ts`, que só contém `IpcResponse`); `handle()` em `electron/main/ipc/index.ts:312-327` faz `assertTrustedSender` (`:220-227`) + `schema.parse` + envelope `{ok,value}`; **não valida saída**. Preload `electron/preload/index.ts` expõe `AurumBitPortalApi` (`contracts.ts:887-1094`) via `contextBridge`.
- **Persistência:** `electron/main/db/schema.ts` (18 tabelas), `database.ts:17-60` (WAL, FK ON, `busy_timeout=5000`), migrações manuais em `migrations.ts` (v11 é a última; **v12 livre**), repositórios funcionais em `db/repositories/*.ts`, banco em `app.getPath('userData')/aurumbit-portal.db`.
- **Settings:** `settings` é KV com **uma linha `key='app'`** contendo o `AppSettings` inteiro (`db/seed.ts:252-272`, `shared/settings.ts:24-43,138-174`). `settingsUpdateSchema` (`contracts.ts:681-707`) é uma cópia manual `.partial()` — **campos novos precisam ser adicionados nos dois schemas**.
- **Auditoria:** `appendAuditEvent` (`db/repositories/audit.ts:26-37`) faz `redactRecord` no metadata; triggers `RAISE(ABORT)` para UPDATE/DELETE em `migrations.ts:150-160`; sem actor/outcome/correlation/hash (achado A2 do estudo anterior); `AUDIT_TYPES` em `shared/constants.ts:54-133` controla o filtro da tela. `scripts/spike/purge-new-builtins-full.ts:16-52` apaga `audit_events` — endurecer/remover.
- **Workers:** `worker_threads` (`electron/main/pdf/worker-client.ts:14-65`, timeout 120 s, `terminate()`), entries separados em `tsup.config.ts:56-73`, `external:['electron','better-sqlite3']`. Limite 50 MB em `shared/signature.ts:136`, token de prévia com `mtime+sha256` em `pdf/pick.ts:147-174`, escrita com `flag:'wx'` em `ipc/index.ts:1616-1630`, wipe de buffer em `:1586`. **Não há `utilityProcess` no projeto.**
- **Renderer:** App Router com `output:'export'` (`next.config.ts`), menu em `src/components/app-shell.tsx:25-49` (seções Operação / Trabalho / Sistema) — novo item "Arquivos" entra em **Trabalho**; `src/components/providers.tsx:68-150` tem `EventBridge` que invalida queries por evento; modal de cliente em `src/components/clients/{client-form-dialog,client-form}.tsx`; obrigações em `src/components/obligations/obligations-month-view.tsx`.
- **Dependências:** `chokidar`, LiteParse, `@repeato/ocr`, `@doubleshot/nest-electron` e file explorers **não estão declarados/importados**. `chokidar@6.0.0` exige `node>=22.22`, mas `.node-version` é `22` → **pinar `chokidar@5.0.0`**.
- **Testes:** `npm test` em 28/nov/2026 = **769/769**, 66 arquivos, 71,01 s (HEAD `daec442`, diff hash `983f12e`). README (618) e laudo de stress (497) estão defasados. `npm run verify` = typecheck+lint+format+test; `npm run test:stress` (`maxWorkers:1`); `npm run test:e2e` (já inclui build).
- **Código morto:** `src/lib/knowledge-graph/**` não usar (sem persistência, cliente LLM externo); tabelas removidas na v10.

---

## 2. Decisões de arquitetura (D1–D20)

Formato: decisão — justificativa — alternativa rejeitada.

- **D1. Três objetos no Main, não um servidor.** `FileStorageService` (I/O puro, sem Zod/IPC), `DocumentAutomationService` (âncoras, competência, nomeação) e `DocumentWatcher` (adaptador chokidar que **só enfileira**). *Rejeitada:* NestJS/HTTP — o Main já tem serviços diretos.
- **D2. Contratos em `shared/contracts.ts`.** Novo bloco `IPC.files/templates/jobs`, schemas Zod, eventos e entrada em `AurumBitPortalApi`; tipos em `shared/types.ts`; códigos de erro em `electron/main/errors.ts`; eventos em `AUDIT_TYPES` (`shared/constants.ts`). *Rejeitada:* criar `shared/ipc-files.ts` paralelo.
- **D3. `rootPath` em `AppSettings` (linha `app`).** Novo campo `filesRoot` (objeto `{ path, rootId, canonicalPath, validatedAt } | null`), adicionado a `DEFAULT_SETTINGS`, `appSettingsSchema`, `settingsUpdateSchema` e `coerceSettings`. *Rejeitada:* tabela nova para config — duplicaria KV existente.
- **D4. Quatro tabelas novas + duas tabelas de auditoria aditivas.** `document_templates`, `document_template_clients`, `document_files`, `document_jobs`; `audit_event_meta` (1:1) e `audit_chain`. *Rejeitada:* `ALTER TABLE audit_events` — preserva triggers e export existentes.
- **D5. Pipeline em duas fases (`prepare` / `commit`), com dois modos de `commit`.** `prepare` lê, extrai, calcula destino e devolve um **dry-run** com diff; nada é escrito no disco do cliente. `commit` pode ser `review` (dry-run → conferência → confirmação) ou `direct` (reconhecimento imediato → **protocolar em um clique**, habilitado por opt-in do par cliente/obligação e pelos guardrails de D16). *Rejeitada:* mover/renomear automático no `add` do watcher; *rejeitada também:* exigir conferência para documento reconhecido com segurança — isso anularia o objetivo de reduzir conferência.
- **D6. Fila persistente com lease.** `document_jobs.status ∈ queued|running|done|failed|dead`, `leaseUntil`, `attempts`, backoff 1/4/16 s, `idempotencyKey` única, cancelamento e retry. *Rejeitada:* booleano `pdfSigning` (`ipc/index.ts:1453-1460`) — sem retry, sem observabilidade.
- **D7. Watcher é adaptador, não dono da verdade.** `awaitWriteFinish:{stabilityThreshold:2000,pollInterval:200}`, `ignoreInitial:true`, dedupe por `(path.toLowerCase(), size, mtimeMs, sha256)` em janela de 2 s; `unlink` cancela job `queued` e gera `file.removed` — nunca apaga a origem. *Rejeitada:* processar direto no evento.
- **D8. Extração via `pdfjs-dist`, atrás de `ExtractionAdapter`.** `getTextContent()` → bbox com `Util.transform(viewport.transform, item.transform)` + `Util.applyTransform` nos cantos; `extract(input): Promise<AnchorHit[]>` com fake determinístico nos testes e contrato real atrás de `AURUMBIT_OCR_REAL`. *Rejeitados:* LiteParse e `@repeato/ocr`.
- **D9. Competência canônica `YYYY-MM`, nunca adivinhada.** Origem = período declarado; prioridade: protocolo/metadado do portal > texto selecionável > OCR; `confidence`, `metodo`, `reviewStatus`; 0 ou ≥2 divergentes → `needs_review` em staging. *Rejeitada:* inferir por mtime ou pelo nome do arquivo.
- **D10. Template = geometria + texto âncora + assinatura de layout.** Nenhum valor, CNPJ, competência ou protocolo. Aplicação exige `(serviceId, regime, assinatura do layout, âncoras presentes e únicas)`; divergência → `template.mismatch` + fail-closed. *Rejeitada:* aplicar âncora só por `templateId`.
- **D11. Replicação é cópia de registro + vínculo.** `INSERT INTO document_template_clients` para cada cliente-alvo, idempotente, auditado. Edição gera **nova versão**; vínculos antigos permanecem na versão anterior. *Rejeitada:* sobrescrever template em uso.
- **D12. `worker_threads` no MVP.** Mesmo padrão de `pdf-sign-worker`: timeout 60–90 s com `terminate()`, `workerData` com Buffer transferido, `finally` zera buffers. **`utilityProcess` torna-se obrigatório se OCR nativo for introduzido.** *Rejeitada:* `utilityProcess` já no MVP — não há addon nativo; custo de ciclo de vida sem benefício.
- **D13. Explorador próprio.** `ui/*` (Radix/Tailwind) + React Query sobre IPC, `role="tree"`, paginação/lazy loading, breadcrumb, busca, undo. *Rejeitados:* `@nextdj/file-explorer` (sem licença + Uppy/tus) e `@vryzel/file-next-ui` (S3/R2 + server actions).
- **D14. Validador de caminho centralizado.** `assertSafeRelativePath` → `resolveContainedPath` → `assertNoReparsePoints` → `realpath` containment, em `electron/main/files/storage.ts`, chamado antes de **todo** `fs`. *Rejeitada:* confiar em `path.resolve` + `startsWith`.
- **D15. Auditoria por allowlist + encadeamento.** Builder `buildFileAuditEvent()` com campos fixos; HMAC curto do caminho com chave DPAPI; `audit_event_meta` + `audit_chain`; `verifyChain()` no boot. *Rejeitada:* `redactRecord(objeto cru)` — não cobre `fileName`/`path`/`clientName`.
- **D16. Arquivar ≠ protocolar, mas protocolar pode ser direto.** Eventos `file.downloaded → file.extracted → file.archived → delivery.protocol_recorded`. A baixa em `obligation_deliveries`/registro de protocolo é permitida **sem conferência** apenas quando, simultaneamente: (a) confiança da extração ≥ `AUTO_PROTOCOL_MIN_CONFIDENCE` (0,90), (b) `protocolo` oficial extraído e validado, (c) não existe protocolo anterior conflitante, (d) `mandate_id` presente, (e) `autoProtocolEnabled` ligado para o par cliente/obligação. Qualquer falta ⇒ item vai para **"Atenção necessária"** e exige decisão humana. Toda baixa é auditada (`actor`, `correlation`, `outcome`) e reversível por 5 min. *Rejeitada:* baixa por mera presença de arquivo ou por competência adivinhada.
- **D17. Limites e quarentena.** 50 MB/arquivo, 200 MB descomprimido, 200 páginas, 40 MP, magic bytes, recusa de PDF criptografado, timeout de worker, suspeito → `.quarantine/` com ACL restrita + `file.quarantined`. *Rejeitada:* tentar parser permissivo como fallback.
- **D18. Feature flag desligada por padrão.** `filesModuleEnabled: false` em `AppSettings` (ou chave equivalente em `settings`), ligável apenas em desenvolvimento/até P0 fechar. *Rejeitada:* habilitar no build 0.1.x.
- **D19. Âncora de tamanho totalmente livre.** De uma palavra à página inteira; sem travamento de proporção, sem tamanho mínimo imposto além de 1 px lógico, com redimensionamento por 8 alças + 4 bordas, sobreposição permitida e estratégia de extração por **região** (`region-text`) quando a âncora é maior que um rótulo. A geometria é normalizada 0..1 e o texto é reconsultado na extração — nunca congelado no template. *Rejeitada:* âncora de tamanho fixo/"quadrado de label" que obrigaria o usuário a adaptar o documento ao molde.
- **D20. Painel de documentos na visão mensal de obrigações.** Cada competência/cliente passa a ter uma seção com duas faixas — **"Prontos para protocolar"** e **"Atenção necessária"** — com ações específicas por motivo (parametrizar, escolher competência, conferir, substituir, complementar, manter). O operador escolhe **conferir** ou **protocolar direto**; o painel é alimentado pelo mesmo job pipeline, sem segundo robô. *Rejeitada:* esconder o estado dos documentos numa tela separada só de arquivos — o operador vive na tela de obrigações.

---

## 3. Modelo de dados e migração v12

### 3.1 Tipos compartilhados (`shared/types.ts` + Zod em `shared/contracts.ts`)

```ts
export const DOCUMENT_ANCHOR_TYPES = [
  'competence', 'documentType', 'protocol', 'partner', 'value', 'free',
] as const

export const ANCHOR_STRATEGIES = [
  'region-text',    // padrão: todo o texto cujo bbox intersecta a região (funciona em QUALQUER tamanho)
  'label-right',    // rótulo pequeno → valor à direita na mesma linha
  'label-below',    // rótulo pequeno → valor na linha seguinte
  'nearest',        // valor mais próximo do centro da região
  'regex',          // aplica `pattern` dentro da região
] as const

export const documentAnchorSchema = z.object({
  page: z.number().int().min(1).max(200),
  bbox: z.object({
    x: z.number().min(0).max(1),          // normalizado 0..1, origem superior-esquerda
    y: z.number().min(0).max(1),
    width: z.number().min(0.0005).max(1), // 0,05% da página → permite âncora minúscula
    height: z.number().min(0.0005).max(1),
  }).refine((b) => b.x + b.width <= 1.0001 && b.y + b.height <= 1.0001),
  anchorText: z.string().trim().max(200).optional(), // opcional: região pura é válida
  fieldName: z.string().trim().min(1).max(80),
  type: z.enum(DOCUMENT_ANCHOR_TYPES),
  strategy: z.enum(ANCHOR_STRATEGIES).default('region-text'),
  pattern: z.string().max(200).optional(),          // só com strategy='regex'
  multiline: z.boolean().default(true),             // regiões grandes podem quebrar linha
  expectedFormat: z.string().max(60).optional(),    // ex.: 'MM.AAAA', 'AAAMM'
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
}).superRefine((a, ctx) => {
  if (a.strategy === 'regex' && (!a.pattern || !isSafeRegex(a.pattern))) {
    ctx.addIssue({ code: 'custom', message: 'Regex inválida ou insegura' })
  }
  if (a.strategy !== 'regex' && a.pattern) {
    ctx.addIssue({ code: 'custom', message: 'pattern só é usado com strategy=regex' })
  }
})
export type DocumentAnchor = z.infer<typeof documentAnchorSchema>
```

> Mantém as chaves pedidas pelo dono (`page`, `anchorText`, `bbox`, `fieldName`, `type`); os demais campos são aditivos e com defaults retrocompatíveis. `isSafeRegex` rejeita quantificadores aninhados e comprimento excessivo (e a execução roda no worker com timeout — nunca regex executada no Main). `anchorText` é **opcional**: uma região que ocupa a página inteira, um rodapé ou uma tabela é perfeitamente válida. A extração converte bbox normalizado para pontos do PDF com a geometria da página exibida (mesma regra de `docs/adr/0008`: `cropBox ∩ mediaBox` com `/Rotate` aplicado). `ArchivePreview`, `DocumentTemplate`, `AttentionReason` e `ProtocolDecision` também são tipos novos em `shared/types.ts`, derivados dos respectivos schemas Zod.

### 3.2 Tabelas (`electron/main/db/schema.ts`)

Padrão: `sqliteTable`, `text`, `integer`, `uniqueIndex`, `index`, `$inferSelect/$inferInsert`, nomes snake_case. Adicionar ao objeto `schema` e aos types no fim do arquivo.

```ts
export const documentTemplates = sqliteTable('document_templates', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  version: integer('version').notNull().default(1),
  serviceId: text('service_id').references(() => services.id, { onDelete: 'set null' }),
  anchors: text('anchors_json', { mode: 'json' }).$type<DocumentAnchor[]>().notNull(),
  layoutSignature: text('layout_signature').notNull(), // hash do texto-âncora + regime
  regime: text('regime').notNull().default('generic'),
  createdBy: text('created_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (t) => [
  uniqueIndex('doc_templates_name_version_unique').on(t.name, t.version),
  index('doc_templates_service_idx').on(t.serviceId),
])

export const documentTemplateClients = sqliteTable('document_template_clients', {
  templateId: text('template_id').notNull()
    .references(() => documentTemplates.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull()
    .references(() => clients.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.templateId, t.clientId] }),
  index('doc_template_clients_client_idx').on(t.clientId),
])

export const documentFiles = sqliteTable('document_files', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull()
    .references(() => clients.id, { onDelete: 'cascade' }),
  obligationId: text('obligation_id')
    .references(() => obligations.id, { onDelete: 'set null' }),
  templateId: text('template_id')
    .references(() => documentTemplates.id, { onDelete: 'set null' }),
  jobId: text('job_id').references(() => documentJobs.id, { onDelete: 'set null' }),
  relativePath: text('relative_path').notNull(),   // relativo ao root; nunca absoluto
  storedName: text('stored_name').notNull(),
  competence: text('competence'),                  // YYYY-MM
  documentType: text('document_type'),
  protocolo: text('protocolo'),
  protocolStatus: text('protocol_status', {
    enum: ['none','pending','registered','superseded','complemented'],
  }).notNull().default('none'),
  protocolDecision: text('protocol_decision', { enum: ['replace','complement','keep'] }),
  parentFileId: text('parent_file_id'),  // self-FK: complemento aponta para o documento original
  deliveryId: text('delivery_id')
    .references(() => obligationDeliveries.id, { onDelete: 'set null' }),
  attentionReason: text('attention_reason', {
    enum: ['no-template','template-mismatch','ambiguous-competence','missing-competence',
           'invalid-month','low-confidence','protocol-missing','protocol-exists','duplicate',
           'encrypted','corrupt'],
  }),
  autoProtocolEligible: integer('auto_protocol_eligible', { mode: 'boolean' })
    .notNull().default(false),
  reviewStatus: text('review_status', { enum: ['pending','confirmed','rejected','direct'] })
    .notNull().default('pending'),
  reviewedBy: text('reviewed_by'),
  reviewedAt: text('reviewed_at'),
  confidence: integer('confidence'),     // 0..100, origem do cálculo em extraction_json
  sizeBytes: integer('size_bytes'),
  sha256: text('sha256'),
  status: text('status', { enum: ['staged','archived','quarantined','deleted'] })
    .notNull().default('staged'),
  archivedAt: text('archived_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (t) => [
  uniqueIndex('doc_files_dest_unique').on(t.clientId, t.obligationId, t.competence, t.storedName),
  index('doc_files_client_status_idx').on(t.clientId, t.status),
  index('doc_files_sha_idx').on(t.sha256),
  // alimenta diretamente o painel da visão mensal (D20)
  index('doc_files_obligation_panel_idx').on(t.clientId, t.obligationId, t.competence, t.protocolStatus),
])

export const documentJobs = sqliteTable('document_jobs', {
  id: text('id').primaryKey(),
  idempotencyKey: text('idempotency_key').notNull(),
  kind: text('kind', { enum: ['extract','archive','replicate'] }).notNull(),
  clientId: text('client_id'),
  obligationId: text('obligation_id'),
  templateId: text('template_id'),
  sourcePath: text('source_path').notNull(),       // relativo ao root/staging
  sha256: text('sha256'),
  status: text('status', { enum: ['queued','running','done','failed','dead'] })
    .notNull().default('queued'),
  attempts: integer('attempts').notNull().default(0),
  leaseUntil: text('lease_until'),
  lastErrorCode: text('last_error_code'),
  preview: text('preview_json', { mode: 'json' }).$type<ArchivePreview | null>(),
  createdAt: text('created_at').notNull(),
  finishedAt: text('finished_at'),
}, (t) => [
  uniqueIndex('doc_jobs_idempotency_unique').on(t.idempotencyKey),
  index('doc_jobs_status_lease_idx').on(t.status, t.leaseUntil),
])

// Auditoria aditiva — NENHUM ALTER em audit_events
export const auditEventMeta = sqliteTable('audit_event_meta', {
  eventId: text('event_id').primaryKey()
    .references(() => auditEvents.id, { onDelete: 'cascade' }),
  actorId: text('actor_id'),
  actorType: text('actor_type', { enum: ['operator','system'] }).notNull(),
  mandateId: text('mandate_id'),
  outcome: text('outcome', { enum: ['success','failure','denied'] }).notNull(),
  correlationId: text('correlation_id').notNull(),
  sessionId: text('session_id'),
  resource: text('resource'),            // files:<rootId>:<hmac_path16>
  errorCode: text('error_code'),
  durationMs: integer('duration_ms'),
})

export const auditChain = sqliteTable('audit_chain', {
  eventId: text('event_id').primaryKey()
    .references(() => auditEvents.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  hashPrev: text('hash_prev'),           // null apenas no primeiro evento encadeado
  hash: text('hash').notNull(),
  ntpOffsetMs: integer('ntp_offset_ms'),
}, (t) => [uniqueIndex('audit_chain_seq_unique').on(t.seq)])
```

> `parentFileId` é uma auto-referência; no código real usar `text('parent_file_id').references((): AnySQLiteColumn => documentFiles.id, { onDelete: 'set null' })` (importar `AnySQLiteColumn` de `drizzle-orm/sqlite-core`). `confidence` é inteiro 0–100 para evitar float no SQLite e facilitar a comparação com `AUTO_PROTOCOL_MIN_CONFIDENCE = 90`. `deliveryId` liga o arquivo à baixa existente em `obligation_deliveries` — é o que permite detectar "já existe protocolo" no painel de obrigações.

### 3.3 Migração v12 (`electron/main/db/migrations.ts`)

Append de `{ version: 12, name: 'document_files_automation', sql: `...` }` após v11:

```sql
-- Tudo IF NOT EXISTS: compatível com bancos já migrados até v11.
CREATE TABLE IF NOT EXISTS document_templates (...);
CREATE UNIQUE INDEX IF NOT EXISTS doc_templates_name_version_unique ...;
CREATE TABLE IF NOT EXISTS document_template_clients (...);
CREATE TABLE IF NOT EXISTS document_jobs (...);
CREATE TABLE IF NOT EXISTS document_files (...);
CREATE TABLE IF NOT EXISTS audit_event_meta (...);
CREATE TABLE IF NOT EXISTS audit_chain (...);
-- BACKFILL: um único evento sentinela 'audit.chain_bootstrapped' marca o início da cadeia.
```

- **Nenhum `ALTER`**, nenhum `DROP` de tabela existente. Repositórios novos em `db/repositories/{document-templates,document-files,document-jobs}.ts`.
- `audit_events` continua com os triggers `RAISE(ABORT)` intactos; `verifyChain()` lê `audit_chain` ordenado por `seq`, recalcula `sha256(canonical(event, meta, hashPrev))` e reporta `legacyCount` para eventos sem linha na cadeia.
- `appendAuditEvent` passa a gravar `audit_events + audit_event_meta + audit_chain` em **uma transação** (`db.transaction(...)`); o export CSV/JSON existente continua lendo só `audit_events`.

### 3.4 Settings (`shared/settings.ts`, `shared/contracts.ts`, `db/seed.ts`)

```ts
export const filesRootSchema = z.object({
  path: z.string().min(1).max(4096),
  canonicalPath: z.string().min(1).max(4096),
  rootId: z.string().min(1).max(120),   // UUID persistente; usado no HMAC de resource
  validatedAt: z.string().datetime(),
}).nullable()

// DEFAULT_SETTINGS: filesRoot: null, filesModuleEnabled: false, filesMaxBytes: 52428800
// appSettingsSchema e settingsUpdateSchema: mesmos campos (settingsUpdateSchema é manual!)
```

> Ajustar `coerceSettings` para validar `filesRoot` com `filesRootSchema` e descartar valor inválido em vez de quebrar o boot.

---

## 4. Contrato IPC / preload / erros

### 4.1 Canais em `shared/contracts.ts` (bloco novo dentro de `IPC`)

| Canal | Entrada | Saída | Observação |
| --- | --- | --- | --- |
| `files:pickRoot` | `void` | `FilesRootConfig \| null` | Usa `dialog.showOpenDialog({properties:['openDirectory']})` no Main; valida antes de salvar |
| `files:setRoot` | `{path:string}` | `FilesRootConfig` | Teste de escrita com arquivo temporário; grava em `settings` |
| `files:list` | `{clientId?:string,status?:'staged'\|'archived'\|'quarantined',cursor?:string,limit:1..200}` | `{items:FileEntry[],nextCursor?:string}` | `FileEntry` **sem** caminho absoluto |
| `files:reveal` | `{id:string}` | `{revealed:true}` | Reusa `revealedPaths:Set` (padrão `signedOutputPaths`, `ipc/index.ts:1433-1444`) |
| `files:rename` | `{id:string,storedName:filenameSeguro}` | `FileEntry` | Valida containment + `wx`; auditoria |
| `files:move` | `{id:string,clientId:string,obligationId:string}` | `FileEntry` | Dry-run separado via `jobs:submit` |
| `files:delete` | `{id:string}` | `{queuedForPurge:true}` | Move para `.quarantine/`; **nunca** `unlink` |
| `files:restore` | `{id:string}` | `FileEntry` | Desfazer em até 5 min |
| `templates:create` | `{name,serviceId?,regime,anchors:DocumentAnchor[],sourceHash}` | `DocumentTemplate` | Zod revalida no repositório |
| `templates:list/get/update` | `{clientId?}` / `{id}` / `{id,anchors?,name?}` | template com `version+1` | Edição nunca sobrescreve versão em uso |
| `templates:replicate` | `{templateId,clientIds:string[]}` | `{created:number,skipped:number}` | Idempotente; falha por cliente não aborta os demais |
| `templates:preview` | `{id}` | `{pages:number,anchors:DocumentAnchor[]}` | Só metadados; bytes nunca cruzam IPC |
| `templates:suggestAnchors` | `{stagingPath,page?,textQuery?}` | `AnchorSuggestion[]` | Detecta blocos de texto/bbox no worker para o editor "snap" e sugestões |
| `templates:extractPreview` | `{stagingPath,anchors:DocumentAnchor[]}` | `{values:AnchorHit[],confidence:number}` | Prévia ao vivo do dry-run no editor, sem salvar |
| `jobs:submit` | `{kind,clientId,obligationId,templateId?,sourcePath,preconfirm?:boolean}` | `ArchivePreview \| JobStatus` | `preconfirm:true` (default) ⇒ **dry-run**, sem mutação |
| `jobs:commit` | `{jobId,mode:'review'\|'direct',competence?,documentType?}` | `FileEntry` | `direct` exige os 5 guardrails de D16; revalida `sha256+mtime` antes de mover |
| `jobs:status/cancel/retry` | `{jobId}` | `JobStatus` | {ok,value} padrão |
| `jobs:upload` | `{fileName,bytesBase64}` (≤50 MB, magic bytes) | `{stagingPath:string}` | Grava em `staging/`, nunca no destino final |
| `obligations:documents` | `{clientId,obligationId,competence}` | `{ready:DocumentPanelItem[],attention:DocumentPanelItem[],delivery?:Delivery}` | Alimenta o painel D20; `attention.reason` é enum fechado |
| `obligations:protocol` | `{fileId,decision:'register'\|'replace'\|'complement'\|'keep',competence?}` | `{file:FileEntry,deliveryId?:string}` | Registra protocolo/baixa; `replace` marca antigo `superseded`, `complement` cria self-FK |
| `obligations:protocolBatch` | `{fileIds:string[]}` | `{done:number,failed:{fileId,errorCode}[]}` | "Protocolar todos os prontos"; só itens elegíveis |

**Eventos Main→Renderer:** `files:changed`, `files:progress` (`{jobId,stage,pct?,etaMs?}`), `templates:changed`, `files:watcherDetected`, `obligations:documentsChanged`. `EventBridge` em `src/components/providers.tsx:68-150` invalida as query keys correspondentes. Novos códigos de erro: `PROTOCOL_CONFLICT`, `AUTO_PROTOCOL_DISABLED`, `MANDATE_REQUIRED`, `ANCHOR_INVALID_REGION`.

### 4.2 Regras de validação

```ts
const safeFileNameSchema = z.string().trim().min(1).max(200)
  .refine((v) => !/[\\/:*?"<>|]/.test(v) && !/^\s|\s$/.test(v)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(v)
    && !v.endsWith('.') && !v.includes(':'), 'Nome de arquivo inválido no Windows')
const safeRelativePathSchema = z.string().min(1).max(4096)
  .refine((v) => !path.win32.isAbsolute(v) && !v.startsWith('\\\\'), 'Caminho deve ser relativo')
// idSchema existente (contracts.ts:231), anchors = z.array(documentAnchorSchema).min(1).max(200)
```

- **Saída:** handlers que devolvem paths precisam de `schema.parse` explícito (o `handle()` não valida retorno); `FileEntry` expõe `relativePath` — nunca `absolutePath`.
- **Erros:** usar `AppError`/`asAppError` (`electron/main/errors.ts`): `VALIDATION` (fora do root/schema), `NOT_FOUND`, `CONFLICT` (lease/destino existente), `UNAVAILABLE` (worker), `FORBIDDEN` (cofre bloqueado/sem mandato), `INTERNAL`. Códigos de domínio estáveis no `details.code`: `OUTSIDE_ROOT`, `REPARSE_POINT`, `FILE_TOO_LARGE`, `ENCRYPTED_PDF`, `AMBIGUOUS_COMPETENCE`, `MISSING_COMPETENCE`, `INVALID_MONTH`, `TEMPLATE_MISMATCH`, `WORKER_TIMEOUT`, `MANDATE_REQUIRED`, `DUPLICATE_JOB`.
- **Preload:** espelhar todos os canais na `api` e adicionar os eventos em `AurumBitPortalEvents` — sem `require`, `fs` ou `path` no objeto exposto.

---

## 5. Storage: containment no Windows

Implementar em `electron/main/files/storage.ts` (puro, testável sem Electron):

```ts
export function assertSafeRelativePath(rel: string): string {
  if (!rel || rel.length > 4096) throw new AppError('VALIDATION', ...)
  const normalized = rel.replace(/\//g, '\\')
  if (/[\u0000-\u001f<>:"|?*]/.test(normalized)) throw ...     // ":" cobre ADS NTFS
  if (path.win32.isAbsolute(normalized) || normalized.startsWith('\\\\')) throw ...
  const parts = normalized.split('\\')
  if (parts.some((p) => !p || p === '.' || p === '..')) throw ...
  if (parts.some((p) => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(p))) throw ...
  if (parts.some((p) => /^\s|\s$/.test(p))) throw ...
  return parts.join('\\')
}

export function resolveContainedPath(root: string, rel: string): string {
  const base = path.win32.resolve(root)
  const cand = path.win32.resolve(base, assertSafeRelativePath(rel))
  const inside = path.win32.relative(base, cand)
  if (!inside || inside.startsWith('..') || path.win32.isAbsolute(inside)) throw ...
  return cand
}

export async function assertNoReparsePoints(root: string, rel: string): Promise<void> {
  // lstat() de CADA componente: isSymbolicLink() (junção conta no Windows)
}

export async function resolveVerified(root: string, rel: string): Promise<string> {
  const cand = resolveContainedPath(root, rel)
  await assertNoReparsePoints(root, rel)
  const [realRoot, realCand] = await Promise.all([fs.promises.realpath(root), fs.promises.realpath(cand)])
  if (!(realRoot === realCand || realCand.startsWith(realRoot + path.win32.sep))) throw ...
  return realCand
}
```

**Regras adicionais:**

- `rootPath` aceito **somente em disco local**: rejeitar UNC (`\\srv\share`), `\\?\` e drives remotos detectados via `Get-PSDrive`/`net use` no Main **ou** heurística de prefixo + `fs.realpath` (documentar a limitação se não houver API confiável).
- ACL: `icacls <root>` não pode conceder `Everyone`/`Users` com write; recusar root world-writable no `files:setRoot` e revalidar no boot (fail-closed com `files.root_invalid` auditado).
- Toda operação de escrita usa filehandle aberto no caminho **já verificado** e revalida `realpath` imediatamente antes de `rename` (TOCTOU). Nunca confiar em caminho verificado anteriormente.
- Destino final: `fs.open(dest, 'wx')` em `staging/`, depois `fs.rename` atômico; em colisão, sufixo ` (2)`, `(3)`… antes da extensão. Nunca sobrescrever.
- HMAC do caminho para auditoria: `hmacSha256(masterKeySubkey('files:path'), path.toUpperCase())` — normalizar caixa antes do hash (Windows case-insensitive).

---

## 6. Pipeline de extração e arquivamento

### 6.1 Estados do job

```
queued → running → (needs_review | ready) → done
              ├→ failed (attempts<3, backoff 1/4/16 s) → queued
              └→ dead (attempts>=3) + file.archive_failed
```

`prepare` (dry-run) **não** move arquivo: grava `document_jobs.preview` com `{sourcePath, targetRelativePath, competence, documentType, confidence, templateVersion, sha256, warnings[]}` e devolve ao Renderer. `commit` revalida `sha256+mtime`, checa lease, aplica destino com `wx`, grava `document_files` e eventos de auditoria na mesma transação.

### 6.2 Extração

1. Verificar magic bytes (`%PDF-`, PNG, JPEG, TIFF) e tamanho (≤50 MB); PDF criptografado ⇒ `ENCRYPTED_PDF` + quarentena.
2. Worker (`worker_threads`) com `pdfjs-dist`: `getTextContent()` devolve itens com `transform`/`width`/`height`; converter para bbox normalizado com `Util.transform` + `Util.applyTransform` (respeitando `/Rotate`). O texto é lido **na extração**, nunca congelado no template — é isso que permite âncora de qualquer tamanho.
3. Estratégia por âncora (D19): `region-text` coleta todos os itens cujo bbox intersecta a região (IoU ≥ 0,3 ou centro dentro), ordena em ordem de leitura e junta com quebra de linha quando `multiline`; `label-right`/`label-below` procuram o rótulo e leem o valor no corredor lateral/inferior; `nearest` pega o item mais próximo do centro; `regex` aplica `pattern` **no worker, com timeout**. `anchorText` é opcional — regiões puras (rodapé, tabela, página inteira) são válidas.
4. `ExtractionAdapter.extract()` devolve `{fieldName,value,confidence,method,bbox,strategy}`; o `DocumentAutomationService` decide:
   - `competence`: regex `/(0?[1-9]|1[0-2])[./-](\d{4})/` e formatos `AAAMM`, `MMAAAA`, `MMM/AAAA`; validar mês 01–12 e ano plausível; **usar período declarado, não emissão/vencimento/mtime**.
   - 0 candidato → `MISSING_COMPETENCE`; ≥2 divergentes → `AMBIGUOUS_COMPETENCE`; inválido → `INVALID_MONTH`.
5. Layout: comparar `layoutSignature` do template com o texto extraído (todas as âncoras presentes e únicas); divergência ⇒ `TEMPLATE_MISMATCH` + `template.mismatch`.
6. Nome final (decisão do dono): `<Obrigação> -> <MM.AAAA>.<ext>` — ex.: `PGDAS DEC -> 10.2026.pdf`. Colisão ⇒ `PGDAS DEC -> 10.2026 (2).pdf`. `documentType`, `protocolo` e `templateVersion` ficam no `document_files`.
7. Classificar o desfecho no `document_files.attentionReason`/`autoProtocolEligible`:
   - **Pronto** (`reviewStatus:'confirmed'|'direct'`, `autoProtocolEligible:true`): todos os guardrails de D16 satisfeitos ⇒ aparece em "Prontos para protocolar" (D20).
   - **Atenção** (`attentionReason` preenchido): `no-template`, `template-mismatch`, `ambiguous-competence`, `missing-competence`, `invalid-month`, `low-confidence`, `protocol-missing`, `protocol-exists`, `duplicate`, `encrypted`, `corrupt`.

### 6.3 Idempotência

Chave: `sha256 + filesRoot.rootId + templateVersion + clientId + obligationId + competenceNormalizada`. Reexecutar job `done` é no-op. O par `(clientId, obligationId, competence, storedName)` é único no banco, com sufixo automático em colisão.

### 6.4 Protocolar direto × conferência (D16/D20)

```
prepare (dry-run)
   ├─ confiança ≥ 90 ∧ protocolo oficial ∧ sem protocolo conflitante ∧ mandate ∧ autoProtocol
   │      → "Pronto" → [Protocolar] (1 clique) ou protocolar automático se o toggle estiver ligado
   └─ falta QUALQUER guardrail
          → "Atenção" → [Conferir] / [Parametrizar] / [Escolher competência]
                        / [Substituir] / [Complementar] / [Manter atual]
```

- **Protocolar direto** grava `delivery.protocol_recorded`, atualiza `obligation_deliveries.completedAt`, liga `document_files.deliveryId`, marca `reviewStatus:'direct'`, emite auditoria com `actor` e `correlationId=jobId` — e mantém **desfazer por 5 min** que desfaz a baixa e volta o arquivo para "Pronto".
- **Já existe protocolo:** o painel **nunca** escolhe sozinho. Mostra o protocolo antigo (id/resumo sem dados sensíveis) e pergunta: **Substituir** (antigo vira `superseded`, novo `registered`), **Complementar** (novo aponta `parentFileId` para o antigo, `protocolStatus:'complemented'`) ou **Manter atual** (novo fica `pending`, sem baixa).
- **Protocolar todos os prontos** é sempre um lote explícito, com contagem, confirmação e resultado parcial (`done`/`failed` por arquivo). Nunca silencioso.

---

## 7. Templates de âncoras e replicação

### 7.1 Editor de âncoras — tamanho livre e interação fluida

**Arquivos:** `src/components/files/anchor-editor.tsx`, `src/components/files/anchor-layer.tsx`, `src/components/files/anchor-inspector.tsx`, `src/lib/files/anchor-geometry.ts`, `src/hooks/use-anchor-pointer.ts`, `electron/main/documents/anchor-suggestions.ts`.

#### 7.1.1 Modelo de interação (fluido de verdade)

- **Um único gesto contínuo:** `pointerdown` → `setPointerCapture` → `pointermove` → `pointerup`. Sem clique duplo obrigatório, sem "modo desenhar" separado: arrastar no vazio cria, arrastar dentro move, arrastar alça redimensiona.
- **Zero re-render por frame:** a geometria em movimento vive em `useRef` + `requestAnimationFrame`; o React só atualiza no `pointerup`. O layer usa `transform: translate()/scale()` com `will-change` — não recalcula layout do canvas.
- **Coordenadas normalizadas 0..1** em memória; conversão para pixels só no desenho (`viewport` do pdfjs). Zoom/pan nunca altera o template: `screenToNorm()`/`normToScreen()` em `anchor-geometry.ts`, com a mesma geometria de `docs/adr/0008` (`cropBox ∩ mediaBox` + `/Rotate`).
- **Arrasto negativo normalizado:** inverter cantos automaticamente quando o usuário arrasta da direita para a esquerda ou de baixo para cima — sem "retângulo inválido".
- **Zoom com roda do mouse ancorado no cursor** (50–400%), pan com espaço+arrastar ou botão do meio, `fit to page`, miniaturas virtualizadas para PDFs longos. Render do canvas em `devicePixelRatio`, com cleanup de `RenderTask` ao trocar de página (evita corrida de render).

#### 7.1.2 Liberdade total de tamanho

- De **1 caractere à página inteira**: sem travamento de proporção, sem âncora mínima fixa (mínimo real: 0,05% da página, só para evitar região zero), sem limite além da própria página.
- **8 alças de canto/borda + arraste das bordas**, todas com área de toque ≥44 px (visual 8 px). `Shift` mantém proporção **se o usuário quiser** (default: livre); `Alt` redimensiona a partir do centro.
- Âncoras **podem se sobrepor** (ex.: região grande de tabela + âncora pequena de competência dentro dela) e podem ser **multi-página** ("Aplicar à página atual / a todas / às páginas N–M").
- Uma região grande muda a estratégia automaticamente para `region-text` (D19) e mostra no inspetor: "Região ampla — ler todo o texto dentro". Uma região pequena com rótulo sugere `label-right`/`label-below`, mas o usuário pode trocar.
- `anchorText` é **opcional**: o inspetor permite "âncora por região" (sem texto fixo), ideal para campos que mudam de redação.

#### 7.1.3 Qualidade da parametrização

- **Snap inteligente (ligável):** `templates:suggestAnchors` devolve blocos de texto detectados no worker; ao soltar, a âncora ajusta ao menor retângulo de texto que a contém (com tolerância de 3 px) — mas o usuário pode desligar o snap e deixar do jeito que quiser.
- **Sugestões:** painel lateral lista "Competência", "Protocolo", "Valor", "CNPJ/CPF" com as regiões detectadas; um clique cria a âncora já tipada.
- **Prévia ao vivo:** `templates:extractPreview` reextrai debounced (300 ms) e mostra, dentro da própria âncora, o valor que o sistema leria, com `badge` de confiança (verde ≥90, âmbar 70–89, vermelho <70). O operador vê o efeito antes de salvar.
- **Validação amigável:** região sem texto ⇒ "Nenhum texto detectado — reposicione ou marque como âncora por região"; bbox estourando a página ⇒ clamp automático + aviso; regex inválida/insegura ⇒ bloqueio com mensagem; `expectedFormat` inconsistente com o valor lido ⇒ aviso.
- **Undo/redo** local (Ctrl+Z / Ctrl+Y) com pilha de 50 estados, **autosave de rascunho** no SQLite por `draftId` (debounce 800 ms) — fechar o modal não perde trabalho.
- **Dry-run obrigatório antes de salvar:** aplicar o template a um arquivo de teste e mostrar os valores extraídos lado a lado; só salvar se bater com o esperado (ou se o usuário confirmar explicitamente um resultado divergente).

#### 7.1.4 Acessibilidade e estados

- Cada âncora é focável: `aria-label` "Âncora 2 de 4, página 1, Competência, 12% × 6%"; Tab/Setas movem 1% (Shift 10%), Enter abre inspetor, Delete remove, Esc fecha sem perder, foco visível, fonte ≥14 px, contraste AA, `aria-live` para detecção e prévia.
- Estados visíveis: renderizando (skeleton), pronto, rascunho salvo ("Salvo há 2 s"), detectando texto (spinner leve), sem texto (âmbar), erro de worker (vermelho com retry). Nunca travar a UI durante extração — tudo no worker.

### 7.2 Versionamento e replicação

- `templates:update` cria nova linha com `version+1` e mantém a anterior; UI mostra "Usado por 27 clientes — salvar como nova versão?" com diff antes/depois.
- `templates:replicate` copia o registro e insere `(templateId, clientId)` para cada cliente, validando `serviceId`/`regime`; falha em um cliente não aborta os demais e gera `template.replicate_failed` com `error_code`.
- Badge na UI: "Copiado de Cliente X" + cliente destino em destaque; antes de arquivar, validar assinatura de layout (D10).

### 7.3 Painel de documentos na visão mensal de obrigações (D20)

**Arquivos:** `src/components/obligations/obligation-documents-panel.tsx`, `src/components/obligations/document-review-dialog.tsx`, `src/components/obligations/protocol-conflict-dialog.tsx`, `src/lib/obligation-documents-queries.ts`, handler `obligations:documents` em `electron/main/ipc/index.ts`.

#### 7.3.1 Onde fica e como abre

- Dentro de `src/components/obligations/obligations-month-view.tsx`: cada célula cliente×competência ganha um **badge de documentos** (`● 2 prontos · ▲ 1 atenção`) e um botão "Documentos". Clicar abre um **painel lateral (drawer)** na largura da tela — sem sair da visão mensal.
- O cabeçalho do painel mostra: cliente, obrigação, competência, situação da entrega (`dueStatus` existente) e o badge de representação "em nome de **Cliente X**".
- O painel é alimentado por `obligations:documents` (`React Query`, `staleTime` curto + invalidação por `obligations:documentsChanged`). Nunca lê disco direto.

#### 7.3.2 As duas faixas

| Faixa | Conteúdo | Ações |
| --- | --- | --- |
| **Prontos para protocolar** (verde) | Documento reconhecido, competência canônica, protocolo oficial, confiança ≥90, sem conflito. Cartão mostra tipo, competência, confiança e miniatura. | **[Protocolar]** (1 clique), **[Conferir]** (abre revisão), **[Ver PDF]**, **[Protocolar todos os N]**. Se `autoProtocolEnabled`, o protocolo acontece no `commit` sem clique e o cartão vira "Protocolado — desfazer". |
| **Atenção necessária** (âmbar/vermelho) | Motivo em chip: "Sem template", "Layout diferente", "Competência ambígua", "Competência ausente", "Baixa confiança", "Já existe protocolo", "Duplicado", "Criptografado", "Corrompido". | Ação por motivo (tabela abaixo). Nunca esconde o motivo atrás de erro genérico. |

**Ações por motivo:**

| `attentionReason` | Ações oferecidas |
| --- | --- |
| `no-template` / `template-mismatch` | **[Parametrizar]** (abre o editor de âncoras no próprio documento) · **[Usar outro template]** |
| `ambiguous-competence` | **[Escolher competência]** (radio com as candidatas + "Outra") · **[Conferir]** |
| `missing-competence` / `invalid-month` | **[Informar competência]** (campo `MM.AAAA` validado) · **[Conferir]** |
| `low-confidence` | **[Conferir]** (destaque do valor lido) · **[Descartar para staging]** |
| `protocol-missing` | **[Informar protocolo]** (campo validado) · **[Conferir]** · **[Baixar sem protocolo]** (fica `pending`, sem baixa automática) |
| `protocol-exists` | Diálogo: **Substituir** / **Complementar** / **Manter atual** — ver §6.4 |
| `duplicate` | **[Mesclar ao existente]** · **[Manter como (2)]** · **[Ignorar]** |
| `encrypted` / `corrupt` | **[Ver motivo]** · **[Remover da fila]** (nada é apagado do disco) |

#### 7.3.3 Área de conferência

- `document-review-dialog.tsx`: **PDF/imagem à esquerda, campos extraídos à direita**, com o bbox de cada âncora destacado sobre a página (mesmo overlay do editor, em modo somente-leitura). Clique num campo → rola/destaca a região correspondente.
- Campos editáveis com validação (`competência`, `tipo`, `protocolo`, `parceiro`, `valor`); edição manual marca `reviewStatus:'confirmed'`, grava `reviewedBy`/`reviewedAt` e mantém o `confidence` original para auditoria.
- Botões: **[Confirmar e protocolar]**, **[Salvar sem protocolar]** (volta para "Pronto" ou "Atenção", conforme os dados) e **[Cancelar]**. Nenhuma confirmação fecha o drawer sem registrar o que aconteceu.
- Atalhos: `←/→` troca de campo, `Enter` confirma, `Esc` fecha sem perder, `Ctrl+Z` desfaz edição do campo.

#### 7.3.4 Comportamento desejado (objetivo de produto)

> **Reduzir conferência, não eliminar julgamento.** O caminho normal é: arquivo detectado → reconhecido → aparece verde → **protocolar direto**. O caminho de exceção é o âmbar, que exige decisão humana. Quanto melhor o template, menor a faixa âmbar — e isso é medido (§10.1, F-23).

- Badges no calendário atualizam em tempo real via evento; contagens são por competência, não globais.
- "Protocolar todos os prontos" tem confirmação com lista de nomes (sem caminhos absolutos) e devolve `{done, failed[]}`; falhas permanecem na faixa âmbar com `errorCode`.
- Todo protocolo (direto ou conferido) é **reversível por 5 min** e auditado com `actor`, `outcome`, `correlationId` e `mandateId`. Nunca há baixa silenciosa.

#### 7.3.5 Critérios de aceite do painel

1. Célula do calendário mostra contagens corretas para 3 competências de 2 clientes.
2. Documento elegível some da faixa verde e aparece como "Protocolado" em **um clique**, com `obligation_deliveries.completedAt` preenchido e evento `delivery.protocol_recorded`.
3. Competência ambígua **nunca** aparece na faixa verde; abre seletor e só protocola após escolha.
4. Protocolo existente abre **Substituir / Complementar / Manter**; cada opção produz `protocolStatus` e self-FK corretos e nenhuma sobrescrita.
5. A conferência permite editar valor extraído sem perder o `confidence` original; auditoria registra quem confirmou.
6. Desfazer após protocolo reverte baixa, volta o cartão para "Pronto" e registra `file.protocol_undone` — sem apagar evento anterior (trilha append-only).

---

## 8. Segurança, limites e auditoria

### 8.1 Limites (_constantes em `shared/constants.ts`_)

| Constante | Valor | Onde |
| --- | --- | --- |
| `FILES_MAX_BYTES` | 50 MB | upload, magic bytes, worker |
| `FILES_MAX_DECOMPRESSED_BYTES` | 200 MB | worker |
| `FILES_MAX_PAGES` | 200 | extração |
| `FILES_MAX_PIXELS` | 40 MP | imagem/OCR |
| `FILES_WORKER_TIMEOUT_MS` | 90 s (PDF) / 120 s (OCR) | worker-client |
| `FILES_UNDOM_MS` | 5 min | `.quarantine/` |
| `FILES_JOB_LEASE_MS` | 60 s | fila |
| `FILES_REVIEW_MIN_CONFIDENCE` | 0,80 | competência (faixa âmbar) |
| `AUTO_PROTOCOL_MIN_CONFIDENCE` | 0,90 | protocolar direto (D16) |
| `FILES_ANCHOR_MIN_RATIO` | 0,0005 | menor âncora aceita (1 caractere) |
| `FILES_ANCHOR_UNDO_STACK` | 50 | undo/redo do editor |

### 8.2 Eventos de auditoria

Adicionar a `AUDIT_TYPES`: `file.detected`, `file.downloaded`, `file.extracted`, `file.archived`, `file.archived_failed`, `file.quarantined`, `file.removed`, `file.purged`, `file.revealed`, `file.protocol_undone`, `template.created`, `template.updated`, `template.replicated`, `template.replicate_failed`, `template.mismatch`, `delivery.protocol_recorded`, `files.root_validated`, `files.root_invalid`, `audit.chain_bootstrapped`. Protocolos **diretos** usam `actorType:'system'` com `correlationId` do job e `actorId` do operador que habilitou o auto-protocol; protocolos conferidos usam `actorType:'operator'` com `actorId` de quem confirmou.

**Builder por allowlist** (`electron/main/files/audit.ts`):

```ts
interface FileAuditEvent {
  type: (typeof AUDIT_TYPES)[number]
  entity: 'file' | 'template' | 'settings'
  entityId: string
  clientId: string | null
  obligationId: string | null
  templateId: string | null
  competence: string | null        // YYYY-MM — nunca valores extraídos
  resource: string                 // files:<rootId>:<hmac16>
  sha256: string | null
  outcome: 'success' | 'failure' | 'denied'
  errorCode: string | null         // enum fechado, nunca stack/mensagem livre
  correlationId: string            // = jobId
  actorId: string | null
  actorType: 'operator' | 'system'
  mandateId: string | null
  sessionId: string | null
  durationMs: number | null
}
```

**Nunca** registrar: basename, path completo, CNPJ/CPF, nome do cliente em claro, valores extraídos das âncoras, mensagem de erro bruta. Caminho sensível vira HMAC curto; `redactRecord` continua como segunda camada.

### 8.3 Reautenticação e flag

- Antes de qualquer `files:*`/`template:*`, exigir cofre desbloqueado na sessão corrente (fecha o achado A1 herdado: `app:unlock` hoje não reautentica). Se bloqueado ⇒ `FORBIDDEN`.
- `filesModuleEnabled:false` por padrão; handlers retornam `UNAVAILABLE` quando desligado. Liga-se em desenvolvimento e, após P0, por decisão do dono.

---

## 9. Renderer: rotas, componentes, jornadas e textos

### 9.1 Arquivos novos

```
src/app/arquivos/page.tsx                    # "Meus Arquivos" (rota nova)
src/components/app-shell.tsx                 # item "Arquivos" em Trabalho
src/components/files/files-explorer.tsx      # role="tree", breadcrumb, busca, paginação
src/components/files/file-row.tsx
src/components/files/anchor-editor.tsx       # editor livre (pointer capture + rAF)
src/components/files/anchor-layer.tsx        # overlay + alças de redimensionamento
src/components/files/anchor-inspector.tsx    # tipo/estratégia/confiança/prévia ao vivo
src/hooks/use-anchor-pointer.ts               # gesto contínuo criar/mover/redimensionar
src/lib/files/anchor-geometry.ts              # norm↔screen, /Rotate, clamp
src/components/files/template-dialog.tsx
src/components/files/archive-preview-dialog.tsx   # diff origem→destino + confirmar
src/components/files/files-section.tsx       # seção no modal/página do cliente
src/components/clients/client-form-dialog.tsx    # aba "Arquivos" (integração)
src/components/obligations/obligations-month-view.tsx  # badge de documentos na célula
src/components/obligations/obligation-documents-panel.tsx  # Prontos × Atenção (D20)
src/components/obligations/document-review-dialog.tsx     # área de conferência
src/components/obligations/protocol-conflict-dialog.tsx   # Substituir/Complementar/Manter
src/lib/files-queries.ts                     # React Query sobre IPC
src/lib/obligation-documents-queries.ts      # query do painel de obrigações
src/lib/files-api.ts                         # wrappers tipados
```

Antes de escrever qualquer `.tsx`, seguir a regra `AGENTS.md`: ler `node_modules/next/dist/docs/`.

### 9.2 Jornadas e aceite

| Jornada | Estados | Aceite observável |
| --- | --- | --- |
| Configurar root | validando → válido ("42 pastas de clientes encontradas") / falha ("Sem permissão de escrita…") | diálogo nativo; arquivo temporário criado e removido; nada é movido |
| Criar/editar template | renderizando → arrastando (60 fps) → prévia ao vivo → rascunho salvo → salvo | âncora do tamanho que o usuário quiser; redimensiona sem soltar; dry-run bate; versão anterior preservada |
| Anexar na obrigação | detectado → na fila (ETA) → processando → verde/âmbar | **zero mutação antes do `commit`**; desfazer 5 min; ambiguidade abre seletor |
| **Protocolar direto (verde)** | pronto → **[Protocolar]** → protocolado | 1 clique; `completedAt` preenchido; auditoria; desfazer reverte baixa |
| **Conferir (âmbar)** | atenção → revisão com PDF + campos → confirmar | motivo visível; edição mantém `confidence` original; volta para verde ou protocola |
| **Protocolo existente** | conflito → Substituir / Complementar / Manter | `protocolStatus` correto; nunca sobrescreve sem escolha |
| Arquivos do cliente | carregando → árvore → prévia | badge "Arquivos de **Cliente X** — em seu nome, registrado na auditoria"; A não vê B |
| Meus Arquivos | abas Ativos/Inativos → busca → lote | "3 de 12 falharam — ver detalhes"; excluir pede confirmação com nome completo; undo funciona |

### 9.3 Fila visual

- sonner só para evento único e efêmero (<5 s); ambiguidade, falha e lote vão para a Central de Avisos (`notification-center.tsx`).
- Dedupe visual: um cartão "3 arquivos detectados" expansível, nunca um toast por arquivo; badge "Detectado automaticamente — ainda não movido".
- Durante sessão de portal ativa, suprimir toasts para não cobrir a janela isolada.

### 9.4 Strings pt-BR (corrigir acentuação)

1. "Arquivos e Automação Documental" · 2. "Diretório raiz dos arquivos" · 3. "Validar e salvar diretório" · 4. "Importar modelo de documento" · 5. "Arraste para marcar o campo" · 6. "Adicionar âncora" · 7. "Confirmar movimentação" · 8. "Desfazer movimentação" · 9. "Encontrei mais de uma competência possível. Escolha a correta:" · 10. "O arquivo não foi alterado. Nenhuma movimentação foi realizada." · 11. "Você está acessando os arquivos de **Cliente X** em seu nome. Esta ação será registrada." · 12. "Arquivo organizado. A prova de entrega é o recibo/protocolo do portal." · 13. "Sessão encerrada por inatividade." · 14. "Prontos para protocolar (N)" · 15. "Atenção necessária (N)" · 16. "Protocolar" · 17. "Protocolar todos os N" · 18. "Já existe protocolo para esta competência. O que deseja fazer?" · 19. "Substituir" · 20. "Complementar" · 21. "Manter atual" · 22. "Região ampla — ler todo o texto dentro" · 23. "Nenhum texto detectado — reposicione ou marque como âncora por região"

> Zero erros conhecidos do estudo anterior: competência, obrigação, prévia, configurações, histórico, relatório, anexar.

---

## 10. Testes, fixtures e portões

### 10.1 Matriz (P0 = bloqueante)

| ID | Cenário | Tipo | Asserção | Prio |
| --- | --- | --- | --- | --- |
| F-01 | root vazio/inexistente/arquivo/UNC/ACL negada | U | `CONFIG_INVALID`/`OUTSIDE_ROOT`; nenhum watcher; nenhum row | P0 |
| F-02 | `..\..\x.pdf`, `C:\Windows\win.ini`, junction, `\\?\`, ADS | I | `ERR_OUTSIDE_ROOT`; arquivo fora intacto | P0 |
| F-03 | âncora `page=0`, bbox negativo, regex `(a+)+$` | U | Zod rejeita; edição gera nova versão | P0 |
| F-04 | 20 clientes, falha no 7º, rerun | I | 19 réplicas idempotentes; só 7º retry; contagem estável | P0 |
| F-05 | `anchor-basic.pdf` com "COMPETÊNCIA 11/2026" em bbox conhecido | I | `2026-11`, confiança ≥ limiar, bbox ±2 pt | P0 |
| F-06 | `receipt-worn-300dpi.png` via fake/contrato | I | DPI normalizado; baixa confiança ⇒ revisão, nunca arquivamento automático | P1 |
| F-07 | competência ambígua/ausente/`13.2026` | U | `AMBIGUOUS/MISSING/INVALID_MONTH`; staging sem renomear | P0 |
| F-08 | duas colisões de nome | I | sufixo ` (2)`; **nunca** sobrescreve; hash preservado | P0 |
| F-09 | write→append→rename→unlink + evento duplicado | I | dedupe por `(path,sha,mtime)`; `file.removed` sem apagar origem | P0 |
| F-10 | 2 jobs mesmo cliente/competência com barreira | S | lease exclusivo; 1 move; 2 correlations distintas | P0 |
| F-11 | 50 MB+1 e exatamente 50 MB | U+I | `FILE_TOO_LARGE` antes de ler bytes; arquivo intacto | P0 |
| F-12 | PDF truncado/criptografado/xref quebrado | I | `INVALID_PDF`/`ENCRYPTED`; sem erro cru no IPC | P1 |
| F-13 | adapter que nunca resolve, timeout 100 ms injetado | I | `WORKER_TIMEOUT`; worker terminado; sem handle pendente | P0 |
| F-14 | sentinels `PFXPASS-SENTINEL-7`, `CPF-SENTINEL-123`, `C:\Clientes\segredo\` | I | zero ocorrências em audit/log/IPC/toast | P0 |
| F-15 | modal root inválido / cancelar / A vs B | E | A não vê arquivos de B; sem `require`/`process` no renderer | P0 |
| F-16 | PDF sem `mandate_id` → assinar | I | `MANDATE_REQUIRED`; nenhum PAdES; negação auditada | P0 |
| F-17 | `verifyChain()` após UPDATE/DELETE/reordenação/duplicata | U | falha em todos os casos; `legacyCount` reportado | P0 |
| F-18 | `filesModuleEnabled:false` | U+I | todo `files:*`/`template:*` ⇒ `UNAVAILABLE` | P0 |
| F-19 | Âncora de 1 caractere, de meia página e de página inteira; arrasto negativo; 8 alças + bordas; sobreposição | U+E | bbox normalizado correto; clamp sem perda; nenhum frame >16 ms em arrasto de 60 fps; `region-text` extrai valor em todos os tamanhos | P0 |
| F-20 | Protocolar direto com confiança 91/90/89, protocolo ausente/presente, `autoProtocol` on/off, mandate ausente | U+I | só 90/91 com todos os guardrails viram "Pronto"; 89 e os demais caem em "Atenção" com motivo | P0 |
| F-21 | Protocolo existente → Substituir / Complementar / Manter | I+E | `superseded` / `complemented`+self-FK / `pending`; nenhuma sobrescrita; auditoria com decisão | P0 |
| F-22 | "Protocolar todos os N" com 1 falha injetada | E | `{done:N-1,failed:[...]}`, falha permanece âmbar; desfazer reverte só os bem-sucedidos | P1 |
| F-23 | Painel com 2 clientes × 3 competências | E | contagens por célula corretas; documento verde some após 1 clique; `completedAt` e `deliveryId` preenchidos | P0 |
| F-24 | Edição no conferidor: alterar competência mantendo `confidence` original | I | `reviewStatus:'confirmed'`, `reviewedBy/At` gravados, `confidence` inalterado, auditoria com actor | P1 |

### 10.2 Fixtures (`tests/fixtures/files/` + `tests/helpers/files-fixtures.ts`)

- `anchor-basic.pdf` e variantes `competence-{ambiguous,missing,invalid}.pdf` gerados com `pdf-lib` em coordenadas fixas; `manifest.json` com SHA-256, origem e data.
- `anchor-fullpage.pdf` (página inteira com rodapé e tabela), `anchor-tiny.pdf` (1 caractere em bbox 0,05%) e `anchor-overlap-template.json` (região grande + âncora pequena dentro) para F-19.
- `receipt-worn-300dpi.png`: PNG gerado por código (IHDR/IDAT/pHYs=11811 px/m, PRNG seedada).
- `encrypted-user-pass.pdf`: gerado uma vez offline, versionado com proveniência no manifest (pdf-lib não criptografa).
- `corrupt-truncated.pdf`: corte determinístico do fixture base no setup.
- `oversized.bin`: `Buffer.alloc(52_428_801)`/arquivo esparso — **não versionar**.
- Seam: `ExtractionAdapter` com fake por SHA-256 da fixture; `tests/integration/extraction-real.contract.test.ts` com `describe.skipIf(!process.env.AURUMBIT_OCR_REAL)`.
- Testes de containment em `tests/unit/files-path.test.ts` (20+ casos) e de store em `tests/unit/files-store.test.ts` com `:memory:`.

### 10.3 Portões

| Fase | Comando | Prova | Não prova |
| --- | --- | --- | --- |
| F1 | `npm run verify` | tipos/lint/format + unitários de storage/fila/auditoria | stress, E2E, UI |
| F2 | `npm run verify` | schemas, adapter, templates, dry-run | OCR real, UI |
| F3 | `npm run verify && npm run test:stress` | dedupe, lease, idempotência, p95 serial | concorrência real (`maxWorkers:1`), UI |
| F4 | `npm run test:e2e` (já inclui build) | modal, Meus Arquivos, isolamento A/B | mTLS, portais reais, 15 sessões |
| F5 | tudo + 5× E2E sem retry + `dist:dir` | estabilidade e empacotamento | NSIS/updater em campo |

> Publicar `run_id = {head, diff_hash, data, comando, contagem, comando_de_teste}` em cada laudo — corrigir a divergência C1 do estudo anterior.

---

## 11. Documentação e ADR

- **ADR 0009** (já criado como Proposta) → mudar para "Aceita" quando o dono e o jurídico decidirem retenção/mandato; registrar `chokidar@5`, `ExtractionAdapter`, tabelas e os limites.
- `docs/SECURITY.md`: ameaças do `rootPath`, classificação do pipeline, limites, quarentena, worker, redaction por allowlist, chain e limitação WORM.
- `docs/PRIVACY.md`: inventário (documento, OCR, bbox, competência, `rootPath`, hashes), base legal, minimização no dashboard, revogação, retenção — **manter a honestidade de que não há purga automática até ela existir**.
- `docs/USER_GUIDE.md`: escolher root, limites 50 MB, dry-run/confirmação/desfazer, quarentena, revisão de competência, recuperação, o que o titular vê.
- `docs/SUPPORT.md`: `OUTSIDE_ROOT`, `AMBIGUOUS_COMPETENCE`, `WORKER_TIMEOUT`, `ENCRYPTED`, `TEMPLATE_MISMATCH`, `MANDATE_REQUIRED` com passos acionáveis.
- `docs/TERMS.md`: OCR local, sem extração em nuvem, operador responsável pela autorização do titular, arquivo renomeado ≠ prova de entrega.
- `README.md`: nova seção de recursos, menu, gates e limitações; **atualizar contagem de testes apenas com run ancorado**.

---

## 12. Fases de implementação

### F0 — Spike (P)

**Arquivos:** `scripts/spike/files-*`, `package.json`, `electron-builder.yml`, `.node-version`.
**Fazer:** validar `chokidar@5.0.0` no Electron 45/win-x64 com `dist:dir`; validar bounding boxes do pdfjs 6.5.438 com 3 PDFs reais anonimizados; **protótipo descartável do arrasto de âncora** (pointer capture + rAF) para provar 60 fps com página A4 renderizada; medir latência; confirmar que nenhum binário nativo novo é necessário.
**Aceite:** `npm run dist:dir` gera app que abre; 10 PDFs processados < 60 s; pico RSS < 1 GB; decisão de dependências registrada no ADR.

### F1 — Fundação + trilha (M)

**Arquivos:** `shared/{settings,contracts,types,constants}.ts`, `electron/main/db/{schema,migrations,seed}.ts`, `electron/main/db/repositories/{document-jobs,document-files,audit}.ts`, `electron/main/files/{storage,audit}.ts`, `electron/main/ipc/index.ts`, `electron/main/index.ts`, `electron/preload/index.ts`, `tests/unit/files-*.test.ts`.
**Fazer:** settings `filesRoot`/flag, migração v12, storage validator, fila com lease, `audit_event_meta`/`audit_chain` + `verifyChain()` no boot, canais `files:pickRoot/setRoot/list` e `jobs:status/cancel/retry`, tratamento do script de purga.
**Aceite:** F-01, F-02, F-17, F-18 passando; 769+ testes verdes; nenhum `ALTER`/`DROP` em tabela existente; `npm run verify`.

### F2 — Templates e extração (G)

**Arquivos:** `electron/main/documents/{automation,extract-worker-client,anchor-suggestions}.ts`, `electron/main/workers/document-extract-worker.ts`, `electron/main/db/repositories/document-templates.ts`, `tsup.config.ts`, `shared/types.ts`, `tests/integration/extraction-*`.
**Fazer:** `ExtractionAdapter`, extração pdfjs com bbox e estratégias por região (D19), `templates:suggestAnchors`/`templates:extractPreview`, competência canônica, `templates.*`, replicação com assinatura de layout, `jobs:submit` em dry-run, limites/quarentena, autosave de rascunho do editor.
**Aceite:** F-03..F-08, F-11..F-14, F-19 passando; âncora de 1 caractere a página inteira extrai valor; nenhuma mutação de disco no `prepare`; `template.mismatch` fail-closed; arrasto a 60 fps sem re-render por frame.

### F3 — Watcher e arquivamento (M)

**Arquivos:** `electron/main/documents/watcher.ts`, `electron/main/index.ts` (start/stop), `package.json` (chokidar), `tests/stress/files-*.test.ts`, `tests/unit/files-watcher.test.ts`.
**Fazer:** dedupe, staging, `jobs:commit` (modos `review` e `direct`), renomeio com `wx`, desfazer via `.quarantine/`, eventos de progresso, classificação `attentionReason`/`autoProtocolEligible`, protocolação com Substituir/Complementar/Manter, `mandate_id`.
**Aceite:** F-09, F-10, F-16, F-20, F-21 passando; 200 eventos → 1 job; 2 jobs concorrentes → 1 move; `npm run test:stress`.

### F4 — Renderer e visão global (G)

**Arquivos:** todos os `src/components/files/*`, `src/components/obligations/{obligation-documents-panel,document-review-dialog,protocol-conflict-dialog}.tsx`, `src/app/arquivos/page.tsx`, `app-shell.tsx`, `client-form-dialog.tsx`, `obligations-month-view.tsx`, `src/lib/files-*`, `src/lib/obligation-documents-queries.ts`, `providers.tsx`, `tests/e2e/files-*.spec.ts`.
**Fazer:** editor de âncoras fluido (gesto contínuo, snap, prévia ao vivo, undo/redo), modal de confirmação com diff, painel "Prontos × Atenção" na visão mensal, conferidor com PDF + campos, diálogo de conflito de protocolo, explorador, modal do cliente, "Meus Arquivos", fila visual, strings pt-BR, acessibilidade.
**Aceite:** F-15, F-22, F-23, F-24 passando; alvos ≥44 px, fonte ≥14 px; zero arquivos de B na visão de A; protocolar direto em 1 clique; 5× E2E sem retry.

### F5 — Endurecimento e entrega (M)

**Fazer:** revisão da CSP e dos flags do Electron, reautenticação para `files:*`, NTP/offset, política de retenção, docs, laudo com run ancorado, revisão de riscos.
**Aceite:** todos os P0 do estudo fechados com evidência; `GO` do QA; ADR 0009 aceito.

---

## 13. Riscos top e mitigações

| Risco | Mitigação | Critério verificável |
| --- | --- | --- |
| Traversal/junction/UNC | validador central + realpath + reparse check + ACL | 0 escritas fora do root |
| Duplo processamento do watcher | dedupe + `idempotencyKey` única + lease | 200 eventos → 1 job/1 arquivo/1 auditoria |
| TOCTOU/sobrescrita | token `sha256+mtime` revalidado + `wx` + sufixo | mutação entre fases ⇒ `CONFLICT`, 0 moves |
| Competência errada | fail-closed + revisão humana + `confidence` | PDF ambíguo ⇒ `needs_review`, nome inalterado |
| Âncora de outro regime | assinatura de layout + similaridade | `template.mismatch` auditado, nenhuma extração |
| Auditoria fraca | meta 1:1 + chain + builder allowlist | UPDATE/DELETE/reordenação detectados; zero sentinels |
| Vazamento fiscal | HMAC de path, sem valores em log/audit/renderer | grep de sentinels = 0 |
| Binário/RAM nativo | pdfjs/WASM + worker_threads + limites | `dist:dir` OK; RSS < 1 GB |
| Risco jurídico | sem baixa automática, `mandate_id`, retenção pendente | PDF sem protocolo não altera entrega |
| Perda por exclusão | `.quarantine/` + undo 5 min, sem `unlink` | fuzz de eventos ⇒ nenhum `unlink` instrumentado |

---

## 14. Fora de escopo, pendências e glossário

**Fora de escopo:** RBAC multioperador; sincronização entre estações; OCR nativo/Paddle no MVP; segundo robô de portal; importar certificado fora do cofre; burlar captcha/2FA; "auditoria à prova de adulteração" (depende de WORM externo); baixa automática de obrigação; migração do driver SQLite.

**Pendências do dono/jurídico:** retenção e purga; `mandate_id`/finalidade; aceitação de OCR como dado de gestão; redação de "comprovante" no marketing; fixar `.node-version` em 22.22+; levantamento portal a portal de recibos.

**Glossário de arquivos novos:**

| Arquivo | Papel |
| --- | --- |
| `electron/main/files/storage.ts` | I/O puro, containment, hash, move atômico |
| `electron/main/files/audit.ts` | builder allowlist de eventos + HMAC de path |
| `electron/main/documents/automation.ts` | âncoras, competência, nomeação, validação de layout |
| `electron/main/documents/extract-worker-client.ts` | lifecycle do worker com timeout/cancel/wipe |
| `electron/main/documents/watcher.ts` | chokidar → enfileirar (adaptador) |
| `electron/main/workers/document-extract-worker.ts` | extração isolada |
| `electron/main/db/repositories/document-{templates,files,jobs}.ts` | acesso Drizzle |
| `shared/contracts.ts` | canais, schemas Zod, API do preload, eventos |
| `src/components/files/*` | editor de âncoras, explorador, prévia, seção do cliente |
| `src/app/arquivos/page.tsx` | visão global "Meus Arquivos" |
