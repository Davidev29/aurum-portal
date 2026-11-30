# Estudo multiagente — Módulo de Arquivos e Automação Documental

**Data:** 28/nov/2026
**Objeto:** proposta de construção do módulo "Arquivos e Automação Documental" adaptada ao AurumBit Portal 0.1.x.
**Método:** sete avaliações independentes — mapeamento "very thorough" da base de código, arquitetura/concorrência, segurança/auditoria, UX de terminal controlado, QA/compliance, certificados/portais governamentais e verificação tecnológica das dependências no npm/GitHub. Leitura de ADRs, planos, código e documentação de QA; execução de `npm test`. **Nenhum arquivo de código foi alterado por este estudo.**
**Árvore examinada:** HEAD `daec442fac1716f9cc00db75e0713c317b81544f`, com modificações não commitadas (`git diff | git hash-object --stdin` = `983f12e1650b3dd601717f004cc85813042f22a0`, mais arquivos untracked). Os números de linha citados são aproximados para essa árvore; nomes de arquivo e funções são o contrato.

> Convenção: **[O]** observação verificável em arquivo/código/registry · **[H]** hipótese · **[I]** inferência. Quando a evidência não existe, isso é dito explicitamente.

---

## 1. Veredito executivo

| Dimensão | Veredito | Nota | Veredito do avaliador |
| --- | --- | --- | --- |
| Arquitetura e concorrência | **CONCERNS** | 6,0 | direção correta; falta fila persistente e tratamento de watcher como dado não confiável |
| Segurança e auditoria | **NO-GO** | 4,5 | fronteira de path, atribuição da trilha e limites de parser não especificados |
| UX de terminal controlado | **CONCERNS** | 5,5 | automação antes do *dry-run*, confirmação e desfazer |
| QA e compliance | **NO-GO** | 4,5 | trilha sem autor/adulteração; nenhum teste de IPC novo; evidência desatualizada |
| Certificados e portais gov | **CONCERNS** | 6,0 | "arquivar" confundido com "provar entrega"; mandato ausente |
| Verificação tecnológica | **REJEITAR 5 de 7 pacotes** | — | as duas bibliotecas centrais da proposta são duvidosas para Electron 45/win-x64 |

**Recomendação consolidada: GO CONDICIONAL para spike local com feature flag desligada em builds distribuíveis; NO-GO para inclusão em build distribuível enquanto os bloqueantes P0 não forem fechados com evidência ancorada a commit.**

A proposta acerta na arquitetura (mais um serviço no Main, IPC Zod, Drizzle, workers, auditoria) e na filosofia de produto (mock → robô replicável). O que derruba o veredito não é a ideia: é a **distância entre a automação prometida e os controles verificáveis** — fronteira de caminho no Windows, trilha com autoria, pipeline idempotente e honestidade sobre o valor probatório de um PDF renomeado. Há também um erro de especificação tecnológica: as duas bibliotecas "recomendadas" para PDF e OCR não são as melhores opções para este projeto, e `pdfjs-dist` já instalado resolve o caso de bounding boxes sem binário nativo novo.

---

## 2. O que a proposta acerta (base factual)

- **Encaje [O]:** o Main já concentra serviços com `Deps` injetados (`CertificateService`, `SessionManager`, `VaultService`) e o bootstrap em `electron/main/index.ts:197-368` instancia e passa tudo a `registerIpcHandlers`. Um `FileStorageService`/`DocumentAutomationService` é aditivo, não um novo servidor.
- **Fronteira [O]:** `contextIsolation`, `sandbox`, `nodeIntegration:false`, CSP, protocolo `app://`, `assertTrustedSender` + Zod em todo handler (`electron/main/ipc/index.ts:220-227,312-327`), preload tipado (`electron/preload/index.ts`, `AurumBitPortalApi` em `shared/contracts.ts:887-1094`). Renderer nunca recebe `fs`/`path`.
- **Persistência [O]:** SQLite WAL em `%APPDATA%\AurumBit Portal\aurumbit-portal.db`, Drizzle 0.45.4 + better-sqlite3 13.0.3, repositórios funcionais em `electron/main/db/repositories/`, migrações manuais em `db/migrations.ts` (próxima versão livre: **v12**).
- **Prévia/âncoras [O]:** `pdfjs-dist@6.5.438` e drag-and-drop de carimbo já existem em `src/app/assinaturas/page.tsx` — o editor de âncoras reaproveita esse vocabulário visual.
- **Workers e limites [O]:** PAdES usa `worker_threads` com timeout de 120 s, wipe de buffers, token de prévia revalidado por `mtime + sha256`, limite de 50 MB e saída com `flag:'wx'` — padrão direto para extração e movimentação (`pdf/pick.ts`, `pdf/worker-client.ts`, `ipc/index.ts:1456-1696`).
- **Auditoria e redaction [O]:** `appendAuditEvent` (`db/repositories/audit.ts:23-34`) passa metadata por `redactRecord` (`security/redaction.ts`); logger aplica o mesmo em todo evento.

---

## 3. Correções obrigatórias à proposta (consenso dos avaliadores)

| ID | Correção | Evidência / razão |
| --- | --- | --- |
| **C1** | **Rejeitar `@llamaindex/liteparse` e `@repeato/ocr` da proposta.** Usar `pdfjs-dist` para texto + bounding boxes; adiar OCR para `tesseract.js@7.0.0` com `por.traineddata` local (Fase 2); adotar no máximo `chokidar@5.0.0`. | [O] LiteParse traz binário nativo `win32-x64-msvc` de 26,5 MB, modelos 60–75 MB baixados em runtime, PDFium serial e Electron main não declarado; `@repeato/ocr` tem 55 downloads/semana, 0 stars, última publicação em mai/2026 e dois binários nativos. [O] `pdfjs-dist@6.5.438` expõe `TextItem.transform` + `Util.transform` oficialmente; **zero** nova dependência nativa para PDF. |
| **C2** | `rootPath` vai na tabela `settings` (KV existente), **não** em tabela nova. A 4ª tabela deve ser a **fila de jobs**. | [O] `shared/settings.ts` + `db/seed.ts` já têm `getSettings`/`saveSettings` e `coerceSettings`; [I] sem fila persistente o watcher duplica trabalho e não há retry. |
| **C3** | Fila persistente com `leaseUntil`, `attempts` e `idempotencyKey` único. **Não** replicar o booleano `pdfSigning` do IPC de assinatura. | [O] `ipc/index.ts:1453-1460` devolve `CONFLICT` imediato; [I] watcher + 2 arquivos do mesmo cliente exigem serialização com observabilidade. |
| **C4** | Watcher é **adaptador que só enfileira**: arquivo detectado vai para `staging/`, é hasheado e deduplicado; nada é movido antes da validação e confirmação. | [I] `add` + `change` do chokidar disparam juntos; `unlink` durante processamento não pode apagar origem. |
| **C5** | **Arquivar ≠ entregar, mas protocolar direto é permitido com guardrails.** Pipeline: `file.downloaded → file.extracted → file.archived → delivery.protocol_recorded`. A baixa sem conferência exige confiança ≥0,90 + protocolo oficial + sem conflito + `mandate_id` + opt-in; qualquer falta ⇒ "Atenção necessária" na visão mensal. **Nunca** por mera presença de arquivo. | [O] `obligation_deliveries.dueDate` (vencimento) e `completedAt` (baixa) já são distintos (`schema.ts:303-328`); [O] estudo anterior registrou ausência de `mandate_id`; decisão do dono em 28/nov/2026 permite o caminho direto para reduzir conferência. |
| **C6** | Extração **fail-closed**: 0 ou ≥2 competências divergentes → `needs_review`, arquivo em staging, nome definitivo não aplicado. Nunca adivinhar. | [I] competência ≠ emissão ≠ apuração ≠ vencimento; "10.2026" em PGDAS-D é competência, não vencimento. |
| **C7** | Template = **somente geometria + texto âncora + assinatura de layout**. Replicação copia o registro e cria o vínculo cliente↔template, mas exige `(serviceId, regime, assinatura)` e todas as âncoras presentes/únicas antes de aplicar. | [I] âncora de cliente A (Simples Normal) aplicada a B (outro regime) gera extração errada silenciosa; princípio existente: o robô aprende o *como*, nunca o *de quem*. |
| **C8** | Toda mutação de disco passa por **dry-run → diff → confirmação → desfazer por 5 min**. "Excluir" = mover para `.quarantine/`, nunca `unlink` no fluxo normal. | [I] operador de escritório lida com dezenas de clientes/dia; renomeio automático sem revisão é erro caro e irreversível. |
| **C9** | Auditoria do módulo **herda o bloqueante P0-3 do estudo anterior**: `actor_id`, `outcome`, `correlation_id`, `mandate_id`, hash canônico encadeado e verificação no boot antes de escrever `file.archived`. Implementação **aditiva**: tabelas `audit_event_meta` (1:1) e `audit_chain`, sem `ALTER` em `audit_events`. | [O] `audit_events` tem só `id,type,entity,entity_id,metadata_json,created_at` (`schema.ts:375-390`); triggers `RAISE(ABORT)` existem mas são `DROP TRIGGER`-áveis sem rastro; [I] tabelas 1:1 preservam os triggers e a compatibilidade com o export CSV/JSON existente. |
| **C10** | **Manter** a nomenclatura `PGDAS DEC -> 10.2026.pdf` e a estrutura `<root>/<Cliente>/<Obrigação>/`, por decisão do dono do produto; mitigar colisão com sufixo ` (2)` (padrão ADR 0008) e guardar `tipoDocumento` no metadado. | Decisão explícita do dono na proposta; risco reconhecido: tipo do documento não aparece no nome. |

---

## 4. Achados por dimensão

### 4.1 Arquitetura e concorrência — CONCERNS (6,0)

- **[O] Correção de localização:** o catálogo de canais não está em `shared/ipc.ts` (que só tem `IpcResponse`), mas em `shared/contracts.ts:64-229`. Tipos em `shared/types.ts`.
- **[I] Divisão recomendada:** `electron/main/files/storage.ts` (puro: containment, realpath, copy/move/hash — sem Zod/IPC), `electron/main/documents/automation.ts` (âncoras, competência, nomeação) e `electron/main/documents/watcher.ts` (chokidar → apenas enfileira). Instanciar no bootstrap após `db`/`vault`, passando `broadcast` e `appendAuditEvent`; parar o watcher antes de `database.close()` no `before-quit`.
- **[O/I] Canais novos:** `files.*` (pickRoot, list, listByClient, rename, move, delete, reveal), `templates.*` (create/list/get/update/delete/replicate/preview), `jobs.*` (submit/status/cancel/retry) e eventos `files:changed`, `files:progress`, `templates:changed`. `handle()` já cobre `assertTrustedSender` + entrada Zod, **mas não valida saída** — handlers que devolvem caminhos precisam de `schema.parse` explícito e nunca devolver `absolutePath`.
- **[I] Concorrência:** `BEGIN IMMEDIATE` + `UPDATE ... WHERE status='queued' ORDER BY createdAt LIMIT 1 RETURNING` com lease de 60 s, `attempts<3`, backoff 1/4/16 s; dedupe do watcher por `(path.toLowerCase(), size, mtimeMs, sha256)` em janela de 2 s; TOCTOU resolvido por token `sha256+mtime` revalidado antes de extrair e mover; destino com `flag:'wx'`.
- **[I] Fases:** F0 spike de dependências (P) → F1 storage/settings/fila (M) → F2 templates/editor/extração (M) → F3 watcher/renomeio/modal (G) → F4 auditoria/docs/endurecimento (M).
- **Top riscos:** traversal/junction/UNC, duplo processamento, TOCTOU/sobrescrita, auditoria fraca, binário nativo/RAM.

### 4.2 Segurança e auditoria — NO-GO (4,5)

- **[O] Contestação direta:** a frase "por serem arquivos do próprio usuário, o risco é menor" está errada. São documentos de **terceiros** (clientes/contribuintes) com CNPJ/CPF e valores fiscais, armazenados na mesma estação que contém o cofre. Single-user (ADR 0001) ≠ single-tenant.
- **[O] `redactRecord` cobre chaves** `pass|senha|secret|token|pfx|cookie|…`, mas **não** `fileName`, `path`, `clientName`, `competencia`. Construir eventos por **allowlist**, nunca redigir objeto cru; caminho → HMAC curto com chave protegida por DPAPI.
- **[O/I] Containment Windows:** `path.resolve` sozinho não basta. É preciso `assertSafeRelativePath` (rejeitar `..`, absoluto, UNC, `C:foo`, `\\?\`, ADS `:`, nomes reservados CON/PRN/AUX/NUL/COM1-9/LPT1-9, ponto/espaço no fim), `path.relative` para checar containment (não `startsWith`), `lstat` de cada componente (junction/reparse point) e `realpath(cand)` dentro de `realpath(root)`. Operar por filehandle e revalidar antes de `rename`.
- **[I] Ameaças com sev. CRÍT/ALTO:** traversal, symlink+TOCTOU, parser malicioso, zip-bomb (limites 50 MB / 200 MB descomprimido / 200 páginas / 40 MP / timeout), exposição fiscal em log, vazamento cross-cliente por template, sobrescrita por race, `rootPath` em UNC, ACL ampla, exclusão acidental, conteúdo ativo no preview, desbloqueio sem reautenticação (A1 herdado).
- **[O] Achado adicional:** `scripts/spike/purge-new-builtins-full.ts:16-52` apaga `audit_events`; a afirmação "append-only" é falsa na prática. É preciso proteger/remover esse script e documentar que a trilha só detecta adulteração (hash chain), não impede (WORM/object lock externo).
- **[I] Eventos de falha são obrigatórios** (`file.archive_failed`, `file.extract_failed`, `template.replicate_failed`): sem `outcome=falha`, arquivo desaparecido é indistinguível de sucesso.

### 4.3 UX de terminal controlado — CONCERNS (5,5)

- **[O] Reaproveitamento:** sonner, Central de Avisos (`notification-center.tsx`), Radix, Tailwind 4 e o drag de `pdfjs-dist` em `assinaturas/page.tsx` reduzem risco de implementação.
- **[I] Salvaguardas P0:** *dry-run* com diff origem→destino e botão "Confirmar movimentação"; desfazer por 5 min; seletor quando houver duas competências; badge "Você está acessando os arquivos de **Cliente X** em seu nome"; confirmação explícita para mover/excluir; validação do `rootPath` com teste de escrita.
- **[I] Editor de âncoras:** canvas `pdfjs-dist` + overlay com bbox normalizado `{page,x,y,w,h∈0..1}`, alças com área de toque ≥44 px, zoom 50–200% sem alterar coordenadas, miniaturas, destaque do texto sob o cursor, badge âmbar para região sem texto, `aria-label`/`aria-live`, navegação por teclado, fonte ≥14 px. Isso corrige os problemas 10–11 px e 28–32 px apontados no estudo anterior.
- **[I] Explorador:** recomenda-se **componente próprio** sobre `ui/*` + React Query sobre IPC. Os pacotes citados exigem adapter HTTP/backend de nuvem, incompatível com export estático + local-only.
- **[I] Fila visual:** detectado → na fila (ETA) → processando → **aguardando confirmação** → concluído/falha; sonner só para evento efêmero, ambiguidade/falha/lote na Central de Avisos; dedupe visual "3 arquivos detectados".
- **[I] Refinamento do dono (28/nov/2026):** o editor de âncoras deve permitir **tamanho totalmente livre** (1 caractere → página inteira) com gesto contínuo e 60 fps; e a visão mensal de obrigações ganha um painel com **"Prontos para protocolar" × "Atenção necessária"**, onde o operador confere ou protocola direto. Isso desloca o foco de UX de "confirmar tudo" para "intervir só no que é ambíguo" — detalhado no plano (§§7.1 e 7.3).

### 4.4 QA e compliance — NO-GO (4,5)

- **[O] `npm test` executado em 28/nov/2026: 769/769 testes, 66 arquivos, 71,01 s.** README (618), laudo de stress (497) e estudos anteriores (379→389→656) estão defasados — **C1 do estudo anterior continua, mas agora há run ancorado** a HEAD + hash do diff.
- **[O] `audit_events` sem actor/outcome/correlation/NTP/hash**; `appendAuditEvent` usa `new Date().toISOString()`. `vitest.stress.config.ts` com `maxWorkers:1` não prova concorrência real; Playwright `workers:1, retries:1` pode mascarar regressão.
- **[I] Matriz P0:** F-01 rootPath inválido; F-02 traversal/junction; F-03 schemas de âncora e regex catastófica; F-04 replicação idempotente; F-05 extração com bbox conhecido; F-07 competência ambígua/ausente/inválida; F-08 colisão sem sobrescrita; F-09 dedupe do watcher; F-10 concorrência 2 arquivos; F-11 limite 50 MB; F-13 timeout de worker; F-14 sentinels em log/audit/IPC/toast; F-15 isolamento A vs B no renderer; F-16 assinatura negada sem mandato.
- **[I] Seam de teste:** `ExtractionAdapter { extract(input): Promise<AnchorHit[]> }` com fake determinístico por SHA-256 da fixture; teste real em `describe.skipIf(!process.env.AURUMBIT_OCR_REAL)` e resultado **NOT ASSESSED** quando não executado.
- **[I] DoD:** zero sentinels; `verifyChain()` detecta UPDATE/DELETE/reordenação/duplicata; p95 publicado com commit e diff hash; retenção aprovada por jurídico.

### 4.5 Certificados e portais governamentais — CONCERNS (6,0)

- **[O/I] Ambiguidade central:** a proposta parece usar "arquivamento" como sinônimo de "entrega". O repositório já diferencia vencimento de baixa; arquivo renomeado **não é prova de entrega** — o recibo/protocolo emitido pelo portal é.
- **[I] Contrato de extração:** competência canônica `YYYY-MM` derivada do **período declarado**, com `confidence` por campo, `metodo` (texto|ocr|âncora), `reviewStatus` (pending|confirmed|rejected); prioridade de fonte: metadados/protocolo do portal > texto selecionável > OCR. Rejeitar `13.2026` e datas futuras.
- **[I] Replicação segura:** geometria/âncoras por `(serviço, regime, modelo de recibo)`; nunca valores, CNPJ, competência ou protocolo. Validação: assinatura do layout, score de similaridade ≥ limiar, âncoras presentes e únicas → senão `template.mismatch` + fail-closed.
- **[O] Mandato:** a trilha local não substitui procuração; `mandate_id`/finalidade precisam entrar no modelo antes de atos em nome do cliente.
- **[H] Portais:** download de recibo é provável em e-CAC, Simples Nacional/PGDAS-D, FGTS Digital e eSocial, mas **não foi verificado um a um** — levantar antes de prometer. O módulo deve ser consumidor da sessão autenticada existente (mesma partição/receita), nunca segundo robô nem certificado fora do cofre.

### 4.6 Verificação tecnológica (sem veredito, mas bloqueante de especificação)

| Pacote | Resultado verificado | Decisão |
| --- | --- | --- |
| `@llamaindex/liteparse@2.21.4` | Existe; 35,3 MB + binário win32-x64 de 26,5 MB; modelos OCR 60–75 MB via download em runtime; Electron não declarado | **Rejeitar** |
| `@repeato/ocr@1.5.21` | Existe; 60,4 MB; 55 downloads/sem; 0 stars; estagnado desde mai/2026; `onnxruntime-node` antigo + `sharp` | **Rejeitar** |
| `@doubleshot/nest-electron@0.2.16` | Existe; exige NestJS, que o Main não usa | **Rejeitar** |
| `chokidar@6.0.0` | Existe; **`node>=22.22`**; `.node-version` do projeto é apenas `22` | **Adotar watcher, mas pinar `5.0.0`** (`node>=20.19`) até o Node ser fixado |
| `@nextdj/file-explorer@1.0.16` | Existe; 27 downloads/sem; sem LICENSE; traz Uppy/tus (HTTP) | **Rejeitar** |
| `@vryzel/file-next-ui@0.6.3` | Existe; arquitetura S3/R2 + server actions | **Rejeitar** |
| `pdfjs-dist@6.5.438` | Já instalado; `getTextContent()` com `TextItem.transform`, `Util.transform` e `Util.applyTransform` dão bounding boxes | **Manter — zero dep nativa para PDF** |
| `tesseract.js@7.0.0` (`por.traineddata`) | WASM puro, idioma pt-BR disponível, worker thread Node | **Opcional na Fase 2**, após benchmark com recibos reais |

**Correção de API [O]:** `PageViewport.convertToViewportRectangle` **não existe** no pdfjs 6.5.438. A forma oficial é combinar `viewport.transform` com `item.transform` via `Util.transform` e projetar os cantos com `Util.applyTransform`.

---

## 5. Contradições entre avaliadores e resoluções

| # | Contradição | Resolução adotada |
| --- | --- | --- |
| 1 | `worker_threads` (QA/explore) × `utilityProcess` (segurança/arquitetura) | **MVP com `worker_threads`**, idêntico ao PAdES: com `pdfjs-dist` + `tesseract.js` não há addon nativo. `utilityProcess` passa a ser obrigatório **se** OCR nativo for introduzido depois (ADR registra a condição). |
| 2 | `rootPath` como tabela (proposta) × `settings` (arquitetura) | **`settings`**, via `getSettings`/`saveSettings` existentes. A 4ª tabela é a fila de jobs. |
| 3 | "nenhum ALTER" (arquitetura) × campos novos de auditoria (segurança/QA) | **Tabelas aditivas** `audit_event_meta` (1:1 com `audit_events`) e `audit_chain` (hash_prev/hash) na migração v12. Nenhum `ALTER`, triggers e export CSV/JSON existentes intactos. |
| 4 | "risco menor por serem arquivos do usuário" (proposta) × dados de terceiros (segurança) | **Risco maior**; adotar a posição de segurança. |
| 5 | PaddleOCR/@repeato superiores em recibos × ausência de evidência | **Não afirmar superioridade**; benchmark com recibos reais anonimizados antes de qualquer OCR nativo. |
| 6 | "excluir com desfazer" (UX) × "nenhum `unlink`" (segurança) | **Mover para `.quarantine/`** com restauração por 5 min; `unlink` só em rotina de retenção explícita e auditada. |
| 7 | 618 / 497 / 769 testes | **769/769 ancorado** a HEAD + hash do diff; números antigos são históricos, não evidência atual. |
| 8 | Nomenclatura com tipo (domínio) × nomenclatura mantida (dono) | **Manter `PGDAS DEC -> 10.2026.pdf`**; sufixo ` (2)` em colisão e `tipoDocumento` no metadado. |

---

## 6. Decisões pendentes do dono do produto / jurídico

1. **Retenção:** prazo para originais/OCR (sugestão: 90 dias) e para metadados/trilha (sugestão: prazo fiscal definido pelo jurídico). Hoje não há purga automática — não anunciar que há.
2. **Protocolar direto:** decisão do dono em 28/nov/2026 — permitir **sem conferência** quando os cinco guardrails de C5 estiverem satisfeitos; juridicamente, confirmar se a baixa em `obligation_deliveries` pode ser feita por `actorType:'system'` com `mandate_id` válido. Recomendação de segurança mantida: nunca por presença de arquivo ou competência duvidosa.
3. **Mandato:** onde fica o `mandate_id`/finalidade e quem o preenche.
4. **OCR como dado de gestão:** aceitar competência extraída por OCR sem confirmação humana? Recomendação: **nunca**.
5. **Marketing:** evitar "auditoria à prova de adulteração", "compliance" e "arquivamento = entrega" até P0-3 e P0-MAND fechados.
6. **Node:** fixar `.node-version` em `22.22+` para permitir `chokidar@6` no futuro; até lá, `chokidar@5.0.0`.
7. **Portais:** confirmar, um a um, quais emitem recibo PDF e como (prioritários: e-CAC, Simples Nacional, FGTS Digital, eSocial, SEFAZ-CE).

---

## 7. Plano de ação priorizado

### P0 — bloqueantes (antes de qualquer build distribuível)

| ID | Ação | Critério de aceite |
| --- | --- | --- |
| P0-1 | `assertSafeRelativePath` + `resolveContainedPath` + rejeição de reparse points/UNC/ACL ampla, em `electron/main/files/storage.ts` | ≥20 casos (inclui junction, ADS, `C:foo`, `\\?\`, TOCTOU) sem nenhuma escrita fora do root |
| P0-2 | Fila persistente `document_jobs` com lease/dedupe/idempotência; watcher só enfileira | 200 eventos do watcher → 1 job, 1 arquivo, 1 evento de auditoria; 2 jobs concorrentes → 1 move |
| P0-3 | Auditoria estendida: `actor_id`, `actor_type`, `outcome`, `correlation_id`, `mandate_id`, `hash_prev`, `hash`, builder por allowlist e `verifyChain()` no boot | UPDATE/DELETE/reordenação/duplicata detectados; zero sentinels em log/audit/IPC/toast |
| P0-4 | Extração fail-closed + competência canônica `YYYY-MM` + revisão humana obrigatória quando ambígua | `AMBIGUOUS_COMPETENCE`/`MISSING_COMPETENCE`/`INVALID_MONTH` → staging, sem renomeio |
| P0-5 | Template = geometria + assinatura de layout; replicação validada por `(serviço, regime, âncoras)` | `template.mismatch` em layout divergente; nenhum valor de cliente A no banco de B |
| P0-6 | Dry-run + confirmação + desfazer/limite 50 MB/timeouts/worker + quarentena | Nenhuma mutação antes do confirma; PDF 1 MB→2 GB e PNG 50 000×50 000 → `extract_failed`, Main vivo |
| P0-7 | Semântica arquivar≠entregar, `mandate_id` no modelo, protocolação direta só com os 5 guardrails; ligação à sessão existente | PDF sem protocolo válido/confiança <90/mandate ausente não altera `obligation_deliveries`; com guardrails, 1 clique protocola e desfazer reverte |
| P0-8 | Corrigir C1 do estudo anterior: run ancorado a commit + publicar 769/769 com comando e hash do diff | Laudo com `run_id = {head, diff_hash, data, comando, contagem}` |
| P0-9 | Endurecer/remover `scripts/spike/purge-new-builtins-full.ts` e documentar "append-only parcial" | Nenhum script no repo apaga `audit_events` sem registro |

### P1 — antes de operação profissional

- Editor de âncoras com acessibilidade e versionamento; explorador próprio com paginação/breadcrumb/undo; separação ativos/inativos; fila visual com ETA e Central de Avisos.
- OCR `tesseract.js@7` com benchmark em recibos reais e `por.traineddata` versionado; contrato real atrás de `AURUMBIT_OCR_REAL`.
- Hash chain completo + assinatura de lotes, NTP, reautenticação para `files:*`/`template:*`, CSP sem `unsafe-inline`, testes de IPC.
- Levantamento portal a portal de recibos oficiais e `serviceId` correlacionado à sessão.

### P2 — endurecimento

- Política de retenção/purga com `file.purged`, export controlado, métricas de qualidade de OCR, atalhos de teclado, ações em lote, WORM/object lock externo, `chokidar@6` após fixar Node.

---

## 8. Limitações deste estudo

- Não houve implementação, spike de empacotamento com novas dependências nem validação com PDFs/recibos reais de clientes.
- Compatibilidade de LiteParse/@repeato/ocr com Electron 45 foi avaliada por metadados e documentação, não por execução — e ambos foram rejeitados por isso.
- Comportamento de download de recibo nos 13 portais não foi verificado; marcado como **[H]** e listing no P1.
- A avaliação de segurança é estática; não houve teste de penetração nem análise de ACL real da máquina.
- Itens jurídicos (LGPD, sigilo fiscal, mandato, retenção, valor probatório) exigem parecer e não foram decididos aqui.

---

## Anexo — agentes participantes

| Agente | Escopo | Veredito |
| --- | --- | --- |
| `explore` | mapeamento "very thorough" da base de código | mapa arquitetural + pontos de toque |
| `arquitetura-terminal` | encaje, IPC, dados, concorrência, workers, fases | CONCERNS 6,0 |
| `seguranca-auditoria` | ameaças, containment Windows, auditoria, limites | NO-GO 4,5 |
| `ux-terminal-controlado` | jornadas, editor de âncoras, explorador, estados | CONCERNS 5,5 |
| `qa-compliance` | matriz de testes, fixtures, gates, LGPD, evidência | NO-GO 4,5 |
| `certificados-portais-gov` | domínio fiscal, competência, valor probatório, replicação | CONCERNS 6,0 |
| `general` | verificação no npm/GitHub das dependências propostas | 5 rejeições, 2 adaptações |

O plano detalhado de execução está em [`arquivos/PLANO_IMPLEMENTACAO.md`](arquivos/PLANO_IMPLEMENTACAO.md); a decisão estruturante em [`adr/0009-arquivos-automacao-documental.md`](adr/0009-arquivos-automacao-documental.md).
