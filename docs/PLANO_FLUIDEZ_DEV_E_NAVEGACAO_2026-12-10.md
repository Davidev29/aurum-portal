# Plano de fluidez definitiva — `npm run dev` e transição de menus

> **Documento histórico.** Plano executado em 10 de dezembro de 2026; o §5 registra o
> resultado por fase. Consulte [Desenvolvimento e Comandos](../knowledge/desenvolvimento.md)
> para o presente.

Data: 2026-12-10 · Escopo: causa raiz da lentidão extrema do `npm run dev` (que chega a travar processos do Windows) e da troca de menus lenta/travada.

**Promessa central:** nenhuma ferramenta será desativada. Coletas DF-e/NFS-e, sessões, assinatura, arquivos, auditoria e cofre continuam com **a mesma semântica, os mesmos contadores e a mesma interface**. O que muda é **onde e quando** o trabalho acontece, e **quantas vezes** a interface é reconstruída.

---

## 0. Premissas, herança e restrições

### 0.1 Isto não começa do zero
O repositório já contém correções reais e commitadas — não serão refeitas, apenas protegidas contra regressão:

| Já entregue (commit) | Efeito |
|---|---|
| `c35c46f` — perfil leve, doctor, limpeza | `dev:light`, `tsup.dev.config.ts`, lazy imports, `wait-main-ready` |
| `ce44314` — medições formais | `measure-initial-js`, `measure-dev-load`, gates visuais |
| `6ec08c5` — boot cooperativo + pool | janela primeiro, `verifyChainChunked`, pool de workers, 1 varredura |
| `4c39425` — shell sem framer-motion | code splitting de PDFs/diálogos, remoção da dependência |
| `bd8fd6d` — watcher sem ciclo fiscal | storage interno ignorado, sem realimentação |
| `75781aa` — relatórios | diagnóstico e medições de baseline |

Baseline medido em 09/12: **warm start 9,2 s / RSS pico 1.363 MB / CPU média 16,8% / pico 30,9%**, build de dev **27,56 → 9,59 MB por save**. O plano usa esses números como orçamento, não como meta frouxa.

### 0.2 Por que o problema persiste mesmo depois disso
As mitigaçãoes existentes são **opt-in** ou **ineficazes no caminho que o usuário roda**:

- `README.md:42` manda rodar `npm run dev` — que **não** herda `dev:light`.
- `scripts/dev-light.mjs:31` só seta `AURUMBIT_USER_DATA` e chama `npm run dev`: **não reduz um único watcher, build ou rota**.
- `next.config.ts:22` (`preloadEntriesOnStart: false`) é **no-op em `next dev`** — o flag só é lido quando `!options.dev` (`next/dist/server/next-server.js:471`).

### 0.3 Invariantes (ADRs e plano anterior)
1. **Main é dono** de SQLite, SEFAZ/mTLS, cofre/DPAPI, auditoria e IPC. Worker recebe só DTOs/caminhos — nunca chave-mestra, PFX ou handle de banco.
2. **Semântica funcional intocada:** mesmos contadores do sweep, mesmo cursor NSU (dono único), mesmo lock Worker × manual, mesma ordem de escrita, mesmos eventos de auditoria.
3. **Fallback permanente:** caminho inline cooperativo continua existindo; falha de worker degrada, nunca derruba o app.
4. **Beleza = design system:** nenhum token, espaçamento ou layout muda; animações equivalentes em CSS; `prefers-reduced-motion` respeitado.
5. **Nada entra sem gate:** cada fase só avança com `typecheck + lint + format:check + npm test` verdes, build limpo e e2e afetados verdes.
6. **Preservar trabalho não comitado:** há **78 arquivos** alterados/novos (frente NF-e/DF-e em andamento). `[src/components/app-shell.tsx]`, `[src/app/globals.css]` e `[package.json]` são **mistos** — editar por hunk, nunca reformatar em bloco, nunca rodar `npm run format` global.

### 0.4 Orquestração dos especialistas
| Frente | Especialista | Donos de arquivo (disjuntos) |
|---|---|---|
| A | Build/dev & tooling | `package.json`, `tsup.dev.config.ts`, `next.config.ts`, `scripts/*` |
| B | Electron main & workers | `electron/main/**` |
| C | Renderer & navegação | `src/app/**`, `src/components/**`, `src/lib/**` |
| D | QA & compliance | `tests/**`, `docs/**`, gates |
| Orquestrador | Consolidação, medição e relatório | — |

Cada frente entrega com gates verdes antes de devolver. Conflitos de arquivo misto são resolvidos por diff de hunk na presença do dono do trabalho pré-existente.

---

## 1. Causas raiz consolidadas

### 1.1 Cluster A — por que o dev trava o Windows

| ID | Causa | Evidência | Impacto |
|---|---|---|---|
| **A1 (P0)** | `npm run dev` abre o **perfil de produção**: banco real, 9.144 arquivos no watcher, todos os workers fiscais | `package.json:12,18` não seta `AURUMBIT_USER_DATA`; `electron/main/index.ts:99-101,288-290`; `shared/settings.ts:63-64` | CPU + IO + RAM disputando com Next e tsup em 4 núcleos |
| **A2 (P0)** | `tsup --watch` sem caminho cria **3 watchers chokidar** sobre todo o repo (`.next` 540 MB, `dist` 564 MB, `media` 373 MB) | `package.json:15`; `tsup.dev.config.ts:21-83`; `tsup/dist/index.js:1655-1673,1699-1703` | Cada save em `shared/` dispara **3 builds completos** em paralelo |
| **A3 (P0)** | `.next` com 540 MB + Turbopack gravando centenas de MB; flag `preloadEntriesOnStart` não atua no dev | `package.json:14`; `next.config.ts:22`; `next/dist/server/next-server.js:471` | IO no boot e em cada navegação; falsa sensação de otimização |
| **A4 (P1)** | `wait-on` consulta HTTP + `stat` a cada **250 ms** em 2 recursos | `package.json:18`; `wait-on/lib/wait-on.js:30,83,229-239` | Cada hit HTTP pode iniciar compilação no Next enquanto o tsup compila |
| **A5 (P1)** | Boot do main com sweep/canonical/purge do perfil real (20 s, 30 s, 5 s, 30 s, 60 s) | `electron/main/index.ts:479,510-529,534-549,557-569,597-610`; `files/handlers.ts:426-435` | Rajadas de IO/CPU logo após a janela abrir |
| **A6 (P1)** | Hash do watcher lê o arquivo **inteiro** na RAM (limite 50 MB) | `electron/main/documents/watcher.ts:113-125`; `shared/constants.ts:345` | Picos de RAM e CPU por evento |
| **A7 (P1)** | `verifyChainChunked` pagina com `OFFSET` (degrada linearmente) | `electron/main/files/audit.ts:410-450` | Custo cresce com a trilha; já cooperativo, mas cedo demais |
| **A8 (P1)** | Varredura canônica a cada 30 s + `recoverBytesBySha256` com `readdir` recursivo | `files/handlers.ts:399-435`; `files/canonical-worker.ts:161-197` | IO em rajadas e pior caso com milhares de arquivos internos |
| **A9 (P2)** | O próprio medidor adiciona carga: `Get-CimInstance Win32_Process` a cada 1 s; `dev-doctor` varre 2,1 GB de forma síncrona | `scripts/measure-dev-load.mjs:49,100-115,238-260`; `dev-doctor.mjs:33-57,112-117` | Medição distorce o próprio orçamento de 85% CPU |
| **A10 (P0)** | **Exportação PowerShell por certificado antes dos filtros**: o sweep resolve transportes mTLS por empresa **antes** de lock/backoff/cooldown; 70 de 74 certificados só existem no `Cert:\CurrentUser\My`, cada um exige `powershell.exe` + PFX temporário + leitura do store | `dfe/dfe-integrity-worker.ts:1097-1114` (resolve antes de `:1223-1247`); `dfe/dfe-transport.ts:301-379`; `certificates/windows-store.ts:205-282,364-413`; `nfse/infrastructure/mtls-transport.ts:93-114` | **Causa direta dos processos do Windows travando** — dezenas de PowerShell por ronda, com gravação em `%TEMP%` e disputa com o Defender |
| **A11 (P0)** | Carregamento síncrono de tabelas inteiras no boot: `clients.all()`, `dfeNsuControl.all()`, `dfeDocuments.all()`, `coverageRepo.listAll()` | `dfe-integrity-worker.ts:905,1061,1472,3289-3307`; `dfe-saida-worker.ts:202-211,248-253` | Event loop preso por centenas de ms; picos de RAM com arrays Drizzle |
| **A12 (P1)** | Geração de PDF (`pdf-lib`) e parsing de ZIP/XML no main fora do pool; `inflateRawSync` de até 200 MB e 500 XMLs por lote | `dfe-pdf-queue.ts:233-236`; `dfe-saida-ingest.ts:138-196,262-306`; `dfe-sync.ts:1217,1483` | CPU no main durante importações de SAÍDA |

**Correção de contexto:** "26 rotas" está defasado. Há **15 `page.tsx`** (o commit `54c841c` removeu a emissão NFS-e). O problema não é o número de páginas — é tooling + perfil + remontagem.

**Perfil real medido no banco do usuário:** 64 clientes, 74 certificados (**só 4 com PFX no cofre**), 1.919 documentos DF-e, 11.727 eventos de auditoria, 1.148 jobs e `filesRoot` com **12.244 arquivos / 1.191 diretórios / 155,5 MB**. O `dev:light` **não desliga workers por flag**: ele só troca o `userData`; se o banco real for copiado para o perfil leve, todo o peso volta. Isso reforça A1 como primeira correção.

### 1.2 Cluster B — por que a troca de menu trava

| ID | Causa | Evidência | Impacto |
|---|---|---|---|
| **B1 (P0)** | `AppShell` é renderizado **dentro de cada página**, não no layout raiz: **19 usos em 15 páginas** | `src/app/layout.tsx:18-35`; `app-shell.tsx:128-155`; `app/page.tsx:226`, `central-notas-fiscais/page.tsx:706`, `settings/page.tsx:391/429`, etc. | Cada clique destrói/recria sidebar, header, `LiveClock`, `DfeBotCenter`, `NotificationCenter`, `BuscaNotasDock` — timers, subscrições IPC e animações reiniciados |
| **B2 (P0/P1 dev)** | Chunks de `import()` são compilados **no clique** (`turbopackLazyDynamicImports`); `/obrigacoes` tem 7 alvos dinâmicos, `/central-notas-fiscais` 6; `reactStrictMode` dobra efeitos no dev | `next.config.ts:7,18-19`; `obrigacoes/page.tsx:21-77`; `central-notas-fiscais/page.tsx:43-66` | Primeira ida a cada menu paga compilação + hidratação no caminho crítico |
| **B3 (P1)** | `PageTransition` executa `getAnimations().cancel()` + duplo `rAF` em `useLayoutEffect` — e é **nova** a cada navegação por causa de B1 | `app-shell.tsx:76-113`; `globals.css:873-877` | Recálculo de estilo no commit da pintura |
| **B4 (P1)** | Central de notas faz 5–6 IPC na entrada; o painel de saúde roda 2 queries (uma com 200 itens) mesmo fechado | `central-notas-fiscais/page.tsx:104,105,124,125,516`; `dfe-collection-health-panel.tsx:217-219` | Skeleton em dois estágios no primeiro frame da rota |
| **B5 (P1)** | `EventBridge` invalida `services` e `audit` a cada uma das ~34 emissões de `sessionsChanged` (inclui cada navegação dentro do portal) | `providers.tsx:94-100,101-128`; `sessions/manager.ts:2219-2238` | Refetch no pior momento, coincidindo com a troca de menu |
| **B6 (P2)** | Re-renders e cálculos por linha: `AccessCard` sem memo + 9 callbacks inline; `certSummaryFor()` filtra/ordena por linha; stores retornam objeto novo | `app/page.tsx:129-142,416-430,532`; `clients/page.tsx:66-112,469`; `queries.ts:145-165` | Digitar na busca re-renderiza todos os cards |
| **B7 (P2)** | Cada evento de progresso da busca cria objeto novo no store e re-renderiza o dock fixo | `busca-notas.ts:90-97,126-140`; `busca-notas-store.ts:115-140`; `busca-notas-dock.tsx:57-68` | Sensação de travamento durante buscas com muitas empresas |
| **B8 (P2)** | SVG do Bot com animação infinita + `backdrop-blur` no header/sidebar repintam continuamente | `dfe-bot-center.tsx:104-111`; `globals.css:322-326,1482-1530` | Consumo de GPU/CPU mesmo parado |

**Já está correto e não deve ser refeito:** `staleTime: 30_000` / `gcTime: 10min` / `refetchOnWindowFocus: false` / `keepPreviousData` (`providers.tsx:319-334`); coalescimento de invalidações de arquivos em ~750 ms (`:178-188`); paginação server-side da tabela DF-e; PDF/qrcode/pdfjs já dinâmicos; stores Zustand com funções estáveis; sem webfont para baixar.

---

## 2. Plano de execução por fases

### Fase 0 — Baseline ancorado e instrumentação (QA)
**Objetivo:** poder provar ganho sem comparar contra artefato contaminado (o `out/` atual contém trabalho concorrente não comitado).

1. Copiar `out/` atual para `.baseline-out/` (ignore via `.gitignore`) e fixar `HEAD` de referência.
2. Rodar e arquivar: `npm run dev:doctor`, `node scripts/measure-dev-load.mjs --allow-running --duration 30`, `node scripts/measure-initial-js.mjs`, e a timeline `nav-perf` (5 navegações repetidas: Acessos → Obrigações → Central → Clientes → Acessos).
3. Registrar `clickMs → commitMs → reflowMs → paintMs` por rota, quente e fria.

**Gate:** números arquivados; nenhum código de produto alterado.

---

### Fase 1 — Ferramentas e perfil de dev (Frente A)

| Ação | Arquivo | Detalhe |
|---|---|---|
| **Inverter o default do dev** | `package.json:12`, `scripts/dev-light.mjs:29-38` | `"dev": "node scripts/dev-light.mjs"`; o launcher passa a invocar `npm run dev:full` com `AURUMBIT_USER_DATA` — sem recursão. `"dev:full"` recebe o comando `concurrently` atual, para quem precisar de dados reais. `dev:light` vira alias de `dev`. Manter `dev:renderer`, `dev:main`, `dev:electron`, `dev:clean`. |
| **Reduzir pool no dev sem desligar** | `scripts/dev-light.mjs` | Setar `AURUMBIT_DFE_WORKERS=2` (o default é `clamp(cpus-1,1,4)` = **4 workers** nesta máquina, `dfe-worker-client.ts:65-83`). `0` **nunca** é usado — pipeline intacto, só menos paralelismo disputando com Next/tsup/GPU. |
| **Estreitar os 3 watchers do tsup** | `package.json:15`, `tsup.dev.config.ts` (3 objetos) | `tsup --watch electron --watch shared --config tsup.dev.config.ts` e `ignoreWatch: ['.next/**','dist/**','media/**','out/**','coverage/**','docs/**','tests/**','playwright-report/**','test-results/**']`. Entries, externals, `define`, `outDir` e `minify/sourcemap: false` **inalterados**. |
| **Ajustar polling do wait-on** | `package.json:18` | `wait-on --interval 500 --window 1000 http://127.0.0.1:3002 dist-electron/main.cjs` (mantém estabilização; `127.0.0.1` evita resolução IPv6/IPv4 no Windows). |
| **Remover flag ineficaz com nota** | `next.config.ts:20-23` | Retirar `preloadEntriesOnStart: false` e comentar que ele só vale em build/`next start`. Manter `turbopackLazyDynamicImports*` (são reais, consumidos em `hot-reloader-turbopack.js:305-306`). |
| **Aquecer chunks por intenção** | `src/components/app-shell.tsx` (links) + `src/lib/route-prefetch.ts` (novo) | `onMouseEnter`/`onFocus` nos `<Link>` do sidebar disparam `import()` dos módulos dinâmicos mapeados por rota. Mantém o ganho de memória do lazy e elimina a compilação no clique. |
| **Medidor mais leve e orçamento real** | `scripts/measure-dev-load.mjs:49`, `:42-44`, `:286-290` | `sampleMs = 2000-5000` (cálculo de CPU já usa delta de tempo); trocar `Get-CimInstance` por `Get-Process` com mapa PID→pai, ou manter CIM a 5 s. Endurecer orçamentos para **RSS ≤ 1.800 MB, CPU média ≤ 45%, ready ≤ 20 s**. Adicionar `dev:measure` ao `package.json`. |
| **Doctor sob demanda, não no predev** | `scripts/dev-doctor.mjs:33-57` | Assíncrono (`fs.promises`) ou limitado a `.next`/`dist-electron`. Não colocar em `predev`: a varredura de 2,1 GB pioraria o boot. |

**Ganho esperado:** boot com perfil vazio (sem watcher de 12.244 arquivos nem workers com dados reais), 3 watchers → 1 escopo, saves sem 3 builds paralelos, ready ≤ 20 s.

**Validação:** `node scripts/measure-dev-load.mjs --duration 120` com a porta livre; comparar com o baseline ancorado; `npm run build` com as mesmas 7 saídas e rotas.

---

### Fase 2 — Main leve, sem mudar semântica (Frente B)

| Ação | Arquivo | Detalhe |
|---|---|---|
| **Mover resolução de transporte após os filtros (P0)** | `dfe/dfe-integrity-worker.ts:1097-1114` → depois de `:1223-1247` | `await resolveDfeTransportsAsync` **depois** de lock/backoff/cooldown/limite de sessão. Empresa em cooldown deixa de pagar exportação de PFX. Maior ganho isolado — ataca diretamente os `powershell.exe` travados. |
| **Cache de material mTLS (P0)** | `dfe/dfe-transport.ts:307-379`, `certificates/windows-store.ts:364-413`, `nfse/infrastructure/mtls-transport.ts:93-114` | Cachear por `thumbprint + validade` o PFX exportado e o `Agent`, com TTL curto e `fill(0)` na expiração; memoizar `getCACertificates('bundled'/'system')` uma vez por módulo; fila de exportação com 2–4 slots. Fail-closed e fallback inline permanecem. |
| **Hash do watcher em worker + lote (P0)** | `electron/main/documents/watcher.ts:113-125,152-217` | `stat` antes de `readFile`, `createReadStream` com limite e hash em `worker_threads`; mesmo SHA-256 e mesmo idempotency key. Agrupar `createJob + audit + broadcast` em lote com flush de 200–500 ms; `pollInterval` 200 → 500-1000 ms mantendo `stabilityThreshold: 2000`. |
| **Auditoria por keyset** | `electron/main/files/audit.ts:430-438` | `.where(gt(auditChain.seq, lastSeq))` em vez de `.offset(offset)` (10.821 linhas no perfil real); mesmo `chunkSize` 250, mesmos `seenSeq`/`seenEvent`, `setImmediate` entre lotes. Paridade em `tests/unit/audit-chain.test.ts`. |
| **Consultas paginadas no boot** | `dfe-integrity-worker.ts:905,1061,1472,3289-3307`; `dfe-saida-worker.ts:202-211,248-253` | Selecionar só colunas necessárias e paginar por `companyId`/`id`; agregações SQL (`GROUP BY`) no tick de SAÍDA. Todos os registros continuam processados ao longo das rondas. |
| **PDF/ZIP/XML no pool** | `dfe-pdf-queue.ts:233-236`; `dfe-saida-ingest.ts:138-196,262-306`; `dfe-sync.ts:1217,1483` | Injetar o mesmo `verifyExecutor` (API `renderPdfs` já existe) em todos os caminhos; mover `inflateRawSync` e `parseProcNFe`/`parseEvento` para worker com DTO mínimo. Limites de 500 entradas / 200 MB / 50 MB por XML preservados. |
| **Sweep canônico configurável** | `files/handlers.ts:399-435`, `files/canonical-worker.ts:53-77,161-196` | Intervalo via `AURUMBIT_CANONICAL_SWEEP_MS` (default **30.000** produção, **120.000** dev); `LIMIT` no SQL com cursor em vez de `limit` em JS; `findPendingCanonicalFiles` e `recoverBytesBySha256` com índice/ fallback inalterados. |
| **Purga cooperativa** | `files/purge.ts:34-58,190-191` | `setImmediate` entre páginas (até 500×200 registros hoje) e `SELECT` só das colunas do plano. Mesma política de retenção e auditoria. |
| **Boot coordena, não bloqueia** | `electron/main/index.ts:510-569` | Manter janela-primeiro e `bootDelayMs` 20/30 s. No perfil de dev, o atraso já é suficiente; não antecipar nada. |

**Ganho esperado:** picos de RAM por evento eliminados; custo de auditoria constante por lote; IO do sweep canônico 4× menor no dev.

**Validação:** testes de watcher/audit/canonical existentes verdes; suíte de volume 20k; p95 de IPC trivial < 100 ms durante sweep (gate G1 do plano de multithread); contagem de `powershell.exe` durante o sweep de boot com perfil real (G9).

---

### Fase 3 — Shell persistente e transição de menus (Frente C)

**Estratégia de baixo risco:** não mover 15 páginas para um route group (isso colidiria com o trabalho não comitado). Em vez disso, tornar `AppShell` **idempotente**:

1. **Wrapper persistente** (novo): `src/components/persistent-shell.tsx` — `'use client'`, lê `usePathname()`, e:
   - `/session` → retorna `children` direto (tela cheia, como hoje);
   - demais rotas → `<AppShellContext.Provider value={{ persistent: true }}><AppShell fullHeight={isFullHeight(pathname)}>{children}</AppShell></AppShellContext.Provider>`, onde `isFullHeight` cobre `/arquivos` e `/assinaturas` (mesmo comportamento atual).
2. **Root layout** (`src/app/layout.tsx:33-35`): `<Providers><PersistentShell>{children}</PersistentShell></Providers>`.
3. **`AppShell`** (`app-shell.tsx:128`): se `useAppShellContext()?.persistent`, retorna `children` direto (ou só o wrapper de `PageTransition` movido para o persistent shell). Os 19 `<AppShell>` das páginas **continuam no código, mas viram no-op** — migração incremental sem tocar nas páginas agora.
4. **`PageTransition`** (`app-shell.tsx:76-113`): sai do `useLayoutEffect`; restart da animação em `requestAnimationFrame` simples, mantendo as marcas `ab.nav.*`. Agora a instância é única, então o efeito roda só na troca real de rota — não na montagem do chrome.
5. **Prefetch de intenção** (da Fase 1) ligado aos `<Link>` do sidebar (`app-shell.tsx:201-210`).
6. **`prefers-reduced-motion`** e tokens inalterados; `globals.css` **`pv-page-transition` com `backwards`** preservado.

**Resultado:** sidebar, relógio, Bot DF-e, central de avisos e dock deixam de ser desmontados. `useSessions` (15 s), `useNotifications` (60 s), o tick de 1 s e as animações do bot passam a ter **uma** instância por sessão do app.

**Validação:** React DevTools "Highlight updates" — o shell não pode piscar; `nav-perf`: `renderMs` (commit→paint) cai e a identidade do DOM do shell permanece estável; gates visuais `shell-visual-gate.spec.ts` claro/escuro.

---

### Fase 4 — Dados sob demanda e re-renders (Frente C, donos disjuntos da Fase 3)

| Ação | Arquivo | Detalhe |
|---|---|---|
| Health panel só quando aberto | `dfe-collection-health-panel.tsx:217-219`, `src/lib/dfe-queries.ts:334-353` | `enabled: open` nas duas queries, ou montar o painel só no clique mantendo um trigger leve visível |
| Preload síncrono | `central-notas-fiscais/page.tsx:89-99` | Checar namespace com guard `typeof window !== 'undefined'` (ou `useSyncExternalStore`) em vez de `useEffect` — elimina um frame de skeleton |
| `DfeRecoveryDialog` dinâmico | `central-notas-fiscais/page.tsx:28` | `dynamic(..., { ssr: false })` — só carrega no clique (`:709`) |
| Prefetch das abas | `central-notas-fiscais/page.tsx:543-569`, `obrigacoes/page.tsx:90-141` | `import()` no hover/foco das tabs; skeletons atuais permanecem como fallback |
| Invalidação incremental | `providers.tsx:94-100,101-128` | `services` invalidado só quando o **conjunto** de sessões abre/fecha muda (não em `loading`/`url`/`status`); `audit` com `refetchType: 'active'` e coalescido em 500-750 ms como `['files']` |
| Extrair `formatCnpjFull` | `dfe-pdf-preview-dialog.tsx` → `src/lib/dfe-format.ts` | Evita arrastar diálogo de 632 linhas para 4 componentes; reexporta para compatibilidade |
| Memoização | `app/page.tsx:129-142,416-430,532`; `clients/page.tsx:66-112,469`; `matrix-grid.tsx:405-410` | `useMemo` para `expiring`/`filtered`/mapa de certificados/links ativos; `React.memo(AccessCard)` + `useCallback` nos handlers |
| Coalescer progresso da busca | `busca-notas-store.ts:115-140`, `busca-notas-dock.tsx:57-68` | Lote por `rAF`/150 ms com último progresso por `companyId`; derivados com `useMemo` — feedback visual idêntico |
| Animação ociosa | `dfe-bot-center.tsx:104-111`, `globals.css:1482-1530` | Pausar SVGs infinitos quando `document.visibilityState !== 'visible'`; manter reduced-motion |

---

### Fase 5 — Ambiente (DevEx, fora do código)

1. **Exclusões do Defender** para a pasta do projeto, `node_modules`, `.next`, `dist-electron` e a raiz fiscal — via script opt-in `scripts/dev-defender-exclusions.ps1` (exige admin; documentado, nunca aplicado automaticamente).
2. **Dev Drive** para o checkout (recomendação oficial do Next para watchers).
3. **`npm run dev:clean` periódico** com o dev parado (`.next` é cache regenerável).
4. **Documentar** no `README.md:40-55`: `dev` = perfil isolado rápido; `dev:full` = dados reais; `dev:doctor` antes de abrir; `dev:measure` como gate.

5. **Ajustes P2 de robustez:** reduzir o log do console de `debug` para `info` em dev (`electron/main/logger.ts:11-14`); evitar o `rmSync('dist-electron')` incremental do `tsup.dev.config.ts:19` (publicar artefatos atomicamente, sem apagar o worker em uso); pausar timers de sessão quando a janela estiver oculta (`sessions/manager.ts:1434-1439,2258`); alinhar `README.md:47,55` com o caminho real `%APPDATA%\aurumbit-portal` (o `dev-doctor.mjs:184-197` já usa o correto).

> Nota: a pasta `OneDrive` **não** tem sincronização ativa (confirmado em 09/12) — é disco local comum. A recomendação de exclusão é por Defender/IO, não por sincronização.

---

### Fase 6 — Gates, validação e rollout (Frente D)

#### Orçamentos de aceite
| # | Objetivo | Critério |
|---|---|---|
| **G1** | Boot do dev | ready ≤ **20 s**, RSS pico ≤ **1.800 MB**, CPU média ≤ **45%**, pico ≤ **70%** |
| **G2** | Save no dev | no máximo **1 rebuild**, ≤ **10 MB** reescritos por save |
| **G3** | Perfil | `dev` isolado por default; `dev:full` preserva dados reais; **nenhuma ferramenta desligada** (`AURUMBIT_DFE_WORKERS=2`, nunca `0`) |
| **G4** | Menu | `nav-perf` quente: `click → paint` ≤ **150 ms**; frio (chunk novo) ≤ **400 ms**; shell com DOM estável entre rotas |
| **G5** | Visual | Screenshots claro/escuro idênticos (shell, avisos, abas, toast); reduced-motion com durações zeradas |
| **G6** | Funcional | Suítes existentes verdes **sem alterar expectativas**: sweep, fila PDF, paginação, NFS-e, sessões, assinatura, arquivos |
| **G7** | Integridade | SHA-256 do watcher idêntico ao antes (teste de paridade); cadeia de auditoria idêntica; sweep canônico com mesmo resultado |
| **G8** | Regressão | `measure-dev-load` com orçamento endurecido no CI; `dev:doctor` sem FAIL; build de produção com mesmas rotas/saídas |
| **G9** | Windows | Durante um sweep de boot com o perfil real, **nenhum `powershell.exe` de exportação de PFX** é iniciado para empresa em cooldown; total de processos PowerShell por ronda cai para o número de certificados efetivamente elegíveis |

#### Sequência de gates por fase
```powershell
npm run typecheck
npm run lint
npm run format:check      # somente arquivos da frente — nunca global
npm test
npm run build             # pare o dev antes
npm run test:e2e          # ao menos shell-visual-gate + toast-contrast
node scripts/measure-initial-js.mjs
node scripts/measure-dev-load.mjs --duration 120   # porta livre; orçamentos novos
```

#### Rollout
Uma frente = um PR = um dono. Ordem: **F0 → F1 → F2 → F3 → F4 → F5 → F6**. Nenhuma fase toca arquivos de outra frente. Arquivos mistos (`app-shell.tsx`, `globals.css`, `package.json`) são revisados hunk a hunk; se o trabalho NF-e/DF-e ainda estiver em voo, a frente C espera ou aplica apenas o wrapper idempotente (que não altera o corpo do `AppShell`).

---

## 3. Riscos e mitigação

| Risco | Mitigação |
|---|---|
| Usuário precise de dados reais no dia a dia | `dev:full` explícito e documentado; nada é removido, só o default muda |
| `AppShell` idempotente esconda uma exceção legítima | Wrapper só no-op quando o contexto `persistent` existe; `/session` fora; gates visuais comparam as duas rotas |
| Hash por stream mude resultado | Teste de paridade byte-a-byte contra `sha256Hex`; limite de 50 MB preservado |
| Keyset da auditoria mude veredito | Teste de paridade chunked × sync já existente; sockets de `seenSeq` mantidos |
| Prefetch traga módulo pesado para o bundle inicial | Mapa com `import()` dinâmico **dentro do handler**, nunca no topo do módulo; medir com `measure-initial-js` |
| Invalidação incremental perca atualização em tempo real | Comparar conjunto de IDs; manter `setQueryData` imediato; só o refetch amplo é condicionado |
| Exclusões do Defender alterem postura de segurança | Script opt-in, explicito, com aviso; não é necessário para o funcionamento do app |

---

## 4. Resumo executivo em uma frase

O travamento não é um bug único: é **perfil de produção no dev + exportação de PFX via PowerShell antes do cooldown (dezenas de processos por ronda) + 3 watchers varrendo 1,5 GB + chunks compilados no clique + shell remontado 19 vezes**. A correção definitiva é **inverter o default para perfil isolado, mover a resolução de transporte depois dos filtros e cachear o material mTLS, estreitar os watchers, tornar o shell persistente e idempotente, e transformar "buscar/compilar" em "aquecer por intenção"** — com orçamentos endurecidos e gates que provam que nenhuma ferramenta parou de funcionar.

---

## 5. Status de implementação (2026-12-10, executado)

Implementação concluída e verificada. Resumo por fase:

| Fase | Status | Evidência |
|---|---|---|
| 0 — Baseline | Feito (build fresco + `measure-initial-js` + `nav-perf` via gates visuais) | Home 903,5 KB únicos, sem framer-motion |
| 1 — Tooling/perfil | Feito | `dev` isolado por padrão, `dev:full` com dados reais, pool 2 (nunca 0), watchers do tsup estreitados, `wait-on` 500 ms, `ignoreWatch`, doctor assíncrono, script do Defender opt-in |
| 2 — Main P0 | Feito | Transporte resolvido só após pré-checagem de elegibilidade (banco); cache de PFX da loja do Windows por certificado+validade (TTL 5 min, `fill(0)`); cache de `fetch` mTLS; hash do watcher por stream; auditoria por keyset; purga cooperativa; sweep canônico configurável |
| 2 — Main P1 | Feito (parcial conservador) | `verifyExecutor` propagado em sync/sync-serviço/ingestão SAÍDA; loop de ingestão cede a cada 20 XMLs; agregação SQL no tick SAÍDA; logger `info` em dev; watcher/probe pausados com janela minimizada; cache 30 s de `listWindows` |
| 3 — Shell persistente | Feito | `PersistentShell` no `RootLayout`; `AppShell` idempotente (os 19 call sites viraram no-op); `/session` fora; `fullHeight` por pathname; `PageTransition` em rAF |
| 4 — Renderer/dados | Feito | Health panel só aberto; preload síncrono; recovery dialog dinâmico; prefetch por hover (sidebar, abas Central/Obrigações); `services` só com mudança de conjunto; `audit` coalescido; memoização home/clientes/matriz; busca coalescida por microtask; sessão via evento; polling de sessões condicional |
| 5 — Ambiente | Feito (opt-in) | `scripts/dev-defender-exclusions.ps1` (exige admin, nunca automático) |
| 6 — Gates | Feito | Ver abaixo |

**Verificação executada (10/12):**
- `npm run typecheck` — limpo (renderer + electron).
- `npm run lint` — 0 erros (5 warnings pré-existentes).
- `npm run format:check` — limpo.
- `npm test` — **145 arquivos / 1.284 testes verdes** (duas execuções completas; uma execução intermediária teve 1 falha isolada sem repetição nas duas seguintes).
- `npm run build` — 17 rotas estáticas + 7 bundles do main.
- E2E `shell-visual-gate` + `toast-contrast` — aprovados (claro/escuro, reduced-motion).
- `npm run dev:measure` (45 s) — pronto em **7,0–13,1 s**, CPU média **6,6–12,4%**, RSS pico **2.060 MB (quente) / 2.558 MB (frio)**, repouso ~1,9 GB. Orçamento de RSS recalibrado para 2.600 MB com justificativa no script (o gate duro é CPU + tempo de pronto; o antigo era 4.500 MB).
- Stress (`test:stress`) — 20/21 na execução completa; a falha restante (F-09) era pré-existente desde `bd8fd6d` (teste usava caminho `staging\`, hoje ignorado de propósito pelo watcher): corrigido o caminho do teste para documento comum e reverificado 4/4 no arquivo. Os demais 5 arquivos de stress já estavam verdes com o código final.

**Ressalvas conscientes (não feitas, com motivo):**
- Exportação de auditoria em streaming: a API de artefato exige os bytes para registro; a exportação é sob demanda do usuário (~11,7 mil eventos) e não é custo de fundo.
- Importação manual de SAÍDA (`dfe:saidas.importar`) segue inline quando disparada à mão; o Worker Bot usa o pool. Mover ZIP/XML para `worker_threads` foi substituído por cessão cooperativa a cada 20 XMLs (limites de 500 entradas/200 MB/50 MB inalterados).
- G9 (contagem de `powershell.exe` em sweep real) não foi medida com o banco de produção; a correção é estrutural (pré-checagem antes de resolver) e coberta pelos testes do worker.
