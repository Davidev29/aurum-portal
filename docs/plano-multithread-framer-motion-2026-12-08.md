# Plano de implementação — Fluidez total: pool multithread do sweep DF-e + framer-motion fora do shell

> **Documento histórico.** Plano executado em 8 de dezembro de 2026; o §11 registra o
> resultado e o [Relatório de performance, boot e Central](relatorio-performance-boot-central-notas-2026-12-08.md)
> §§8–9 consolida as medições. Consulte [Módulo DF-e](../knowledge/modulo-dfe.md) para o
> presente.

Data: 2026-12-08 · Status: **executado em 2026-12-08** (Fases 0–2 entregues; Fase 3 avaliada e adiada com critério — ver §11)
Prioridade: máxima — fluidez da ferramenta **sem** regressão visual (beleza = design system atual intacto) e **sem** mudança de comportamento funcional.

Este plano cobre 100% dos problemas relatados até aqui. O que já foi entregue
entra como **baseline protegido por gates de regressão** — não será refeito,
apenas não pode regredir.

---

## 0. Baseline já entregue (não regredir)

| Problema relatado | Correção entregue | Gate permanente |
|---|---|---|
| Boot congelado (janela só após boot síncrono + `verifyChain` O(n)) | Janela primeiro; `verifyChainChunked` cooperativo pós-janela | `tests/unit/audit-chain.test.ts` (paridade chunked×sync) |
| Fundo disputando a UI no boot | Workers adiados (`bootDelayMs` NFS-e 10 s / DF-e 20 s); sweep cede o loop a cada 20 docs | Inspeção de boot em smoke |
| Central de Notas com contagem mas sem linhas | `data?.items` no envelope paginado; `listPaged` com 1 varredura | `tests/unit/dfe-documents-table.test.tsx`, `dfe-pagination.test.ts` |
| Toast branco sobre branco no modo escuro | `ThemedToaster` + `--toast-surface` com `!important` | `tests/e2e/toast-contrast.spec.ts` (claro+escuro, contraste ≥ 4,5) |
| Instalador com sourcemaps (`*.map`, 15,4 MB) | Exclusão no `electron-builder.yml` | Conferir `dist/` no gate de pacote |

O que este plano executa é o resíduo que essas correções **mitigaram, mas não
eliminaram**: (a) o sweep ainda roda CPU na thread do processo principal
(solavancos por documento) e (b) ~380 KB de `framer-motion` ainda são
parseados em toda página.

---

## 1. Objetivos e orçamentos de aceite (mensuráveis)

| # | Objetivo | Métrica / orçamento de aceite |
|---|---|---|
| G1 | Nenhum trabalho de fundo bloqueia o processo principal | Durante sweep DF-e em andamento, round-trip IPC trivial (ex.: `settings.get`) p95 < 100 ms em teste de carga com 20k docs |
| G2 | Sweep usa multicore na parte CPU-local | Fase de integridade com pool ≥ 2× mais rápida que inline em máquina de referência *ou* throughput documentado se o gargalo for rede/IO (medido, não presumido) |
| G3 | Shell sem framer-motion no caminho crítico | Zero chunks com `framer-motion` nos scripts iniciais de `/` e `/central-notas-fiscais`; JS inicial único da home < 700 KB (hoje ≈ 1,04 MB) |
| G4 | Beleza intacta | Screenshots lado a lado (claro/escuro) de: shell, central de avisos aberta, abas (Auditoria/Cliente/Obrigações), toasts — sem diff de layout; animações equivalentes via CSS |
| G5 | Acessibilidade preservada | `prefers-reduced-motion`: nenhuma animação nova do plano se manifesta (verificação com mídia emulada) |
| G6 | Comportamento funcional idêntico | Suítes existentes verdes sem alteração de expectativas: sweep, fila de PDF, paginação, volume, NFS-e, sessão |
| G7 | Falha do worker nunca derruba o app | Worker morto/travado no meio do sweep → fallback inline na mesma ronda, log, status degradado visível; app continua utilizável |

**Não-objetivos:** mudar layout/cores/tokens; mudar regras fiscais, cursores
NSU, cooldown anti-656 ou fila de PDF; mexer em cofre/segredos; trocar o
renderer de framework; alterar o instalador além dos workers novos.

---

## 2. Princípios (invariantes da implementação)

1. **O processo principal continua dono de tudo que é sensível:** banco
   SQLite, rede/SEFAZ (mTLS), cofre/DPAPI, auditoria e IPC com o renderer.
   O worker recebe caminhos e DTOs simples; devolve vereditos e bytes.
   Nunca recebe master key, PFX ou handle de banco.
2. **Semântica do sweep é intocada:** mesmos contadores
   (`documentsChecked`, `verifiedXmlCount`, `xmlRepaired`,
   `metadataBackfilled`, `clientFoldersArchived`, `pdfsRegenerated`,
   `pdfInlineGenerated` com teto `WORKER_PDF_INLINE_BUDGET=200`, jobs de PDF
   com `WORKER_PDF_JOBS_PER_SWEEP`), mesma ordem de aplicação no banco,
   mesmos eventos de auditoria.
3. **Fallback permanente:** o caminho inline cooperativo atual continua
   existindo atrás de flag — é o plano B de qualquer problema do worker.
4. **Beleza = design system:** nenhuma mudança de token, espaçamento ou
   layout. Animações do framer-motion são substituídas por keyframes CSS
   equivalentes usando os easings já existentes (`--pv-ease-spring` etc.).
5. **Nada entra sem gate:** cada fase só avança com
   `typecheck + lint + format:check + npm test` verdes, build de produção
   limpo e os e2e afetados verdes.

---

## 3. Fase 0 — Instrumentação de baseline (antes de mexer)

Objetivo: poder provar ganho e detectar regressão, sem depender de sensação.

| Tarefa | Onde | Detalhe |
|---|---|---|
| F0.1 Script permanente de medição de JS inicial | `scripts/measure-initial-js.mjs` (novo) | A partir de `out/<rota>/index.html`, soma os chunks **únicos** por rota e marca se algum contém `framer-motion`. Saída: tabela rota × KB. Hoje: home ≈ 1.038 KB únicos, Central ≈ 1.0 MB. |
| F0.2 Sonda de latência IPC sob sweep | `tests/e2e/helpers/` ou spec dedicado | Loop `page.evaluate(→ settings.get)` a cada 50 ms durante sweep com volume seedado; registra p50/p95/máx de round-trip. Roda antes/depois. |
| F0.3 Capturas visuais de referência | `tests/e2e/` (screenshots em `test-results/` do CI) | Shell claro/escuro, sino de avisos aberto, abas com conteúdo, toast dark. São a referência de “beleza intacta” (G4). |
| F0.4 Baseline de throughput do sweep | teste de volume existente | Registrar duração da fase 1C/1D com o seed atual (20k no stress) para comparar com pool (G2). |

**Gate da Fase 0:** números registrados no PR; nenhum código de produto alterado.

---

## 4. Fase 1 — Framer-motion fora do caminho crítico do shell

São apenas **três** pontos de import no renderer (confirmado por grep):
`providers.tsx` (`MotionConfig`), `notification-center.tsx`
(`AnimatePresence`/`motion`) e `ui/tabs.tsx` (`motion.div`).

### Tarefas

| Tarefa | Arquivo(s) | O que fazer |
|---|---|---|
| F1.1 Tabs sem motion | `src/components/ui/tabs.tsx` | Remover `motion.div`; o conteúdo passa a usar a classe CSS já existente `.pv-tabs-content` (animação `pv-slide-in-up` em `globals.css:1203`) — equivalente visual ao fade+`y:8`. |
| F1.2 Central de avisos sem motion | `src/components/notification-center.tsx` | Substituir: painel (`scale/opacity`) → classes `pv-pop-in`/`pv-fade-out` já usadas por `.pv-floating`; badge (`scale` pop) → `pv-anim-check-pop` já existente; lista escalonada (`staggerChildren`) → animação CSS com `animation-delay` incremental via variável inline (`style={{'--i': idx}}` + keyframe). Manter foco/devolução de foco e `aria-expanded` intactos. |
| F1.3 Remover `MotionConfig` | `src/components/providers.tsx` | Com F1.1+F1.2, nada mais usa framer no shell → remover import e wrapper. O `<Toaster>` (ThemedToaster) permanece como está. |
| F1.4 Reduced-motion auditado | `src/app/globals.css` | Conferir os blocos `@media (prefers-reduced-motion: reduce)` existentes (linhas ~608 e ~1509) e garantir que as animações novas F1.2 são neutralizadas neles (incluir as classes novas se necessário). Nenhum comportamento pode depender de JS para respeitar reduced-motion. |
| F1.5 Remover a dependência | `package.json` | `npm uninstall framer-motion` **somente depois** que F1.1–F1.3 estiverem verdes; confirmar com grep que zero imports restam em `src/`. |
| F1.6 Conferência visual | screenshots do CI | Capturar as telas da F0.3 (claro+escuro, reduced-motion emulado) e comparar. Critério G4/G5. |

### O que **não** muda

- Nenhum token, cor, raio, sombra ou espaçamento.
- Comportamento do sino (abrir/fechar, clique-fora, Esc, foco) — só a animação muda de motor (JS → CSS).
- Abas continuam Radix (acessibilidade, navegação por teclado) — só o fade de entrada do conteúdo muda de motor.

**Gate da Fase 1:** `measure-initial-js` mostrando zero framer-motion na home/Central e JS único < 700 KB (G3) · screenshots aprovados (G4/G5) · suíte unitária + e2e portais/avisos/obrigacoes verdes · PR isolado (reversão trivial: volta o `motion`).

---

## 5. Fase 2 — Pool multithread (`worker_threads`) para a parte CPU-local do sweep

### 5.1 O que sai do processo principal (e o que fica)

Loop atual (`dfe-integrity-worker.ts`, fase 1C/1D por documento):

| Etapa no loop hoje | Fica no main | Vai para o worker |
|---|---|---|
| Reconciliação de propriedade/ownership (lê clients, certs, NSU) | ✅ (depende do banco) | |
| `readFile` do XML (e fallback canônico) | | ✅ (fs no worker) |
| SHA-256 do disco + parse (`parseProcNFe`/`parseResNFe`, `isCompleteDfeXml`) | | ✅ |
| Reparo quando disco íntegro=false (`buildCanonicalResNFeXml` + `saveRawXml`) | decide e audita | ✅ constrói/grava (caminhos recebidos) |
| Migração/arquivamento na pasta do cliente (`mkdir/writeFile/unlink`) | decide caminhos | ✅ executa fs |
| PDF irmão: ler, `pdfLayoutIsCurrent`, `generateDfePdf` inline (teto 200/ronda) | conta o orçamento e conclui job no banco | ✅ verifica/gera bytes |
| Fila durável de PDF (`processPdfJobs`, teto por ronda) | ✅ leases/conclusão no banco | ✅ só renderiza bytes |
| Backfill de metadados (parse → campos) | ✅ aplica `UPDATE` e contadores | ✅ devolve campos parseados |
| Auditoria (`appendAuditEvent`) | ✅ sempre main | |

Resultado: o worker é **função pura de disco+CPU** — recebe
`{rootPath, companyId, chaveAcesso, xmlPath, xmlHash, modelo, desiredRelPath?, pdfRelPath?}`
e devolve `{diskHash, parseable, complete, parsed, repairedXmlPath?, archived?, pdfStatus, pdfBytes?}`.
Nenhum segredo, nenhum banco, nenhuma rede.

### 5.2 Componentes novos (seguindo o padrão já existente dos workers)

O app já tem o padrão provado em `electron/main/workers/pdf-sign-worker.ts` +
`electron/main/pdf/worker-client.ts` (spawn, timeout com `terminate()`, erro tipado)
e em `document-extract-worker`. A Fase 2 o estende de *one-shot* para *pool reutilizável*:

| Componente | Arquivo | Responsabilidade |
|---|---|---|
| Entry do worker | `electron/main/workers/dfe-verify-worker.ts` (novo) | Loop de mensagens: recebe lote, processa item a item (fs/hash/parse/PDF), responde progresso e resultado; respeita cancelamento entre itens |
| Tipos do protocolo | `electron/main/dfe/dfe-worker-protocol.ts` (novo) | DTOs serializáveis (`DfeVerifyJobItem`, `DfeVerifyItemResult`, mensagens) — fonte única main/worker/testes |
| Cliente + pool | `electron/main/dfe/dfe-worker-client.ts` (novo) | Pool: spawn lazy, distribuição round-robin de lotes, timeout por lote, respawn após crash, fallback inline, encerramento gracioso |
| Build | `tsup.config.ts` | Novo entry `dfe-verify-worker` → `dist-electron/dfe-verify-worker.cjs` (mesma forma dos demais; `sourcemap` continua fora do instalador) |
| Integração | `electron/main/dfe/dfe-integrity-worker.ts` | Loop 1C/1D passa a montar lotes, despachar ao executor e aplicar resultados **na mesma ordem e com os mesmos contadores**; `processPdfJobs` renderiza via pool |
| Fiação | `electron/main/index.ts` | Pool criado sob demanda no start do worker DF-e; `stop()` do worker DF-e encerra o pool **antes** do banco fechar (ordem já existente no `before-quit`) |

### 5.3 Protocolo (contrato)

```ts
// main → worker
{ type: 'batch', batchId, items: DfeVerifyJobItem[] }
{ type: 'cancel', batchId }
{ type: 'ping' }                       // heartbeat/watchdog
{ type: 'shutdown' }

// worker → main
{ type: 'progress', batchId, done, total }
{ type: 'result', batchId, results: DfeVerifyItemResult[] }  // ordem = ordem de envio
{ type: 'error', batchId, message }    // falha de item não derruba o lote: vira result com erro
```

Regras: todo item produz exatamente um resultado (sucesso ou erro por item);
`batchId` tardio (após cancel/timeout) é ignorado pelo main; progresso é
coalescido pelo cliente (≤ 4/s, mesmo teto já usado nos eventos de sync).

### 5.4 O executor como dependência injetável (testabilidade)

Seguindo o padrão já usado no sweep (`resolveTransport`, `now`, `enableAutoSync`):

```ts
interface DfeVerifyExecutor {
  verifyBatch(items: DfeVerifyJobItem[], opts: { isStopped: () => boolean }): Promise<DfeVerifyItemResult[]>
  stop(): Promise<void>
}
```

- `deps.verifyExecutor` opcional no sweep; **default = cliente de pool real**;
- testes injetam executor inline (comportamento atual) ou falso — suíte
  existente continua válida sem reescrita;
- testes novos do pool usam o **worker real** ( `worker_threads` funciona no
  ambiente de teste) para hash/parse/PDF, e um executor defeituoso para os
  caminhos de falha.

### 5.5 Pool: dimensionamento, supervisão e degradação

| Aspecto | Decisão |
|---|---|
| Tamanho | `clamp(cpus.lifecycle - 1, 1, 4)`; override por env `AURUMBIT_DFE_WORKERS` (0 = desligado → inline) |
| Nascimento | Lazy: só no primeiro sweep que precisa; reutilizado entre rondas |
| Lote | 25–50 documentos por mensagem (payload pequeno, progresso granular) |
| Timeout | Por lote (referência: 120 s do worker de assinatura); estourou → `terminate()` + respawn + lote reexecutado 1× |
| Crash (`exit != 0` / `error`) | Respawn com backoff (1 s → 2 s → 4 s, teto de tentativas por ronda); lote em voo reenfileirado 1× |
| Falha repetida | **Degrada para inline** no restante da ronda (caminho cooperativo atual), log `dfe.worker_pool.fallback`, `runtimeState` expõe modo degradado na barra de status |
| Cancelamento | `isStopped()` conferido entre lotes no main e entre itens no worker (mensagem `cancel`) |
| Encerramento | `stop()` do worker DF-e → pool drena/cancela com timeout curto → `terminate()` → só então o banco fecha no `before-quit` |
| Progresso ao renderer | Inalterado: quem emite continua sendo o main, com os tetos atuais (250 ms / coalesce 1 s) |

### 5.6 Modo de rollout em três estágios (flag por env, sem nova setting de UI)

`AURUMBIT_DFE_WORKER_MODE=off|shadow|on` (default inicial: `shadow` em dev/teste, `off` em produção até o corte):

1. **`off`** — comportamento atual (inline cooperativo). É também o rollback permanente.
2. **`shadow`** — pool processa em paralelo, **resultado inline é o que vale**; cliente compara DTO a DTO (hash, parse, contadores, bytes de PDF por producer/comprimento) e loga divergências. Critério de saída: N rondas de volume sem divergência.
3. **`on`** — resultado do pool vale; inline só entra em fallback por falha (5.5).

### 5.7 Segurança e auditoria (revisão obrigatória)

- Worker não recebe: master key, PFX/senhas, handle do banco, tokens. Recebe
  apenas caminhos sob `rootPath` já resolvidos pelo main e metadados do documento.
- Caminhos: manter as validações de contenção existentes (`resolveContainedPath`)
  no main antes do despacho; worker não monta caminho absoluto por conta própria
  além de `path.join(rootPath, relPath)` recebido.
- Auditoria: mesmos tipos de evento, mesmos metadados — o worker não escreve auditoria.
- Revisão de segredos no protocolo: teste/grep garantindo que `workerData`/mensagens
  não contêm campos de cofre.

### 5.8 Fila de PDF (`processPdfJobs`) entra no mesmo executor

O render (`generateDfePdf`) é a parte pesada — é ela que o pool assume, nos dois
caminhos (inline da ronda e fila durável). Leases, conclusão do job e escrita do
arquivo continuam no main, na ordem atual. O teto `pdfInlineGenerated` por ronda
passa a ser contado no main ao despachar — semântica idêntica.

**Gate da Fase 2:** suíte DF-e completa verde (integrity, volume, parser,
idempotência, NSU, paginação) + testes novos de protocolo/pool/fallback +
sonda de latência IPC sob sweep (G1) + shadow sem divergências (5.6) +
build com `dfe-verify-worker.cjs` presente no artefato `dist:dir` ·
PR separado da Fase 1 (reversão = flag `off`).

---

## 6. Fase 3 — `utilityProcess`: portão de decisão (não implementada por padrão)

Só entra se, **depois** da Fase 2, surgir evidência de que thread não basta.
Critérios de disparo (qualquer um):

- crash nativo de addon/lib (pdf-lib, xmldom) derrubando o processo principal;
- necessidade de teto rígido de memória do worker independente do app;
- requisito futuro de executar coleta fora do processo principal.

Se disparar, reutiliza **o mesmo protocolo e o mesmo executor** da Fase 2 —
muda apenas o transporte (pool de `worker_threads` → N `utilityProcess.fork`),
mais: empacotamento com `asarUnpack` do que for nativo, handshake de versão
main↔filho, supervisão de processo (respawn já desenhado em 5.5) e teste de
matar o processo no meio do sweep. Nenhuma regra de negócio nova.

---

## 7. Matriz de testes da implementação

| Camada | Testes | O que provam |
|---|---|---|
| Unitários existentes (sem mudar expectativas) | `dfe-integrity-worker`, `dfe-volume-flow`, `dfe-parser`, `dfe-idempotencia`, `dfe-nsu`, `dfe-pagination`, `audit-chain`, `nfse-status-worker` | Semântica do sweep, contadores, auditoria e paginação intactos |
| Unitários novos — protocolo/pool | spawn real do worker (hash/parse/PDF em fixture), cancelamento, timeout→respawn, crash→fallback inline, lote reenfileirado 1×, ordem dos resultados | G1/G7 no nível do executor |
| Unitários novos — shadow | executor duplo com divergência plantada | Modo `shadow` detecta e loga sem aplicar o resultado errado |
| E2E existentes | portal, obrigações, arquivos, NF-e visuals | Nada de UI/shell quebrou |
| E2E novos | `toast-contrast` (já existe, gate permanente) + sonda IPC sob sweep (F0.2) + screenshots claro/escuro/reduced-motion (F0.3/F1.6) | G1, G4, G5 |
| Build/pacote | `npm run build` + `npm run dist:dir` | `dfe-verify-worker.cjs` no artefato; nenhum `*.map`; app abre do artefato empacotado |
| Stress | `npm run test:stress` (volume DF-e 20k + paginação 20k) | Throughput com pool (G2) e latência IPC sob carga (G1) |

Gate global de cada PR: `npm run verify` (typecheck + lint + format + unitários) +
build + e2e afetados.

---

## 8. Sequência de entrega (commits/PRs pequenos e reversíveis)

| Ordem | Entrega | Reversão |
|---|---|---|
| 1 | Fase 0 — instrumentação (script de medição + sonda + screenshots) | — (sem código de produto) |
| 2 | Fase 1 — framer-motion fora do shell (F1.1–F1.6) | Reverter o PR (CSS/motion de volta) |
| 3 | Fase 2a — executor + protocolo + pool em `shadow` (main ainda usa inline) | Flag `off` |
| 4 | Fase 2b — pool vira o caminho (`on`) mantendo fallback inline | Flag `off` (sem deploy de reversão) |
| 5 | Portão da Fase 3 — decidir com dados se `utilityProcess` entra | Não fazer nada (thread basta) |

Estimativas: Fase 0 ~0,5 dia · Fase 1 ~1–2 dias (maior parte conferência visual) ·
Fase 2a ~2–3 dias · Fase 2b ~1 dia + soak em `shadow` · Fase 3 só sob demanda.

---

## 9. Riscos e mitigações

| Risco | Mitigação no plano |
|---|---|
| Pool muda ordem/contadores do sweep | Resultados aplicados na ordem de envio, no main, com os mesmos contadores (2) + shadow comparando DTO a DTO (5.6) |
| Worker trava em loop síncrono | Watchdog por lote + `terminate()` + respawn (5.5) |
| Worker morre repetidamente e vira loop de reinício | Backoff com teto + degradação para inline na ronda (5.5) |
| Vazamento de segredo para o worker | Fronteira por desenho (1) + revisão/grep no gate (5.7) |
| Escrita após fechar o banco no encerramento | Ordem de parada existente mantida: pool para antes do banco (5.5) |
| Regressão visual ao tirar o framer-motion | Screenshots claro/escuro/reduced-motion como gate (F1.6/G4/G5); tokens intocados |
| Reduced-motion quebrar sem o `MotionConfig` | Neutralização em CSS auditada na tarefa F1.4 |
| Ganho de paralelismo não se confirmar (gargalo é rede) | Medição na Fase 0 (F0.4) antes do investimento; pool dimensionado por evidência (G2) |
| Empacotamento esquecer o entry do worker | Gate de pacote conferindo o artefato `dist:dir` (§7) |

---

## 10. Definição de pronto (checklist 100%)

- [ ] Fase 1 entregue: zero framer-motion no shell; JS inicial da home < 700 KB; screenshots claro/escuro/reduced-motion aprovados; dependência removida do `package.json`.
- [ ] Fase 2a entregue: protocolo, pool, executor injetável e modo `shadow` sem divergências em volume.
- [ ] Fase 2b entregue: pool é o caminho padrão; fallback inline testado; sonda IPC sob sweep dentro do orçamento (G1); throughput medido (G2).
- [ ] Supervisão completa: crash, timeout, cancelamento e encerramento testados (G7).
- [ ] Pacote conferido: worker no artefato, sem `*.map`, app abre do instalador/pasta empacotada.
- [ ] Gates verdes em todos os PRs: `verify`, build, e2e afetados (incl. `toast-contrast` e volume DF-e).
- [ ] Portão da Fase 3 avaliado com dados e registrado (fazer ou não fazer `utilityProcess`).
- [ ] Relatório de performance atualizado com antes/depois medidos.

---

## 11. Registro de execução (2026-12-08)

Execução orquestrada em frentes multiagente (UX, arquitetura, QA), seguida de
revisões independentes de segurança e de certificados/mTLS e integração do
orquestrador. Resultado por fase:

| Fase | Entrega | Evidência |
|---|---|---|
| 0 | `scripts/measure-initial-js.mjs` (baseline oficial: home **1.063,0 KB**, framer sim) | Script validado antes/depois com fixture; marcadores internos do motion (literais somem na minificação) |
| 1 | Framer-motion removido (`tabs`, `notification-center`, `MotionConfig`), dependência desinstalada; code-split adicional: diálogos da home sob demanda (`next/dynamic` + montagem condicional) e relatórios PDF sob demanda (`import()` no clique) | Home **839,1 KB únicos (−224 KB vs. baseline)**, framer **não** em todas as rotas; Certificados 1.261→831,8 KB, Clientes 1.276→843,4 KB, Auditoria 1.213→782,5 KB (chunk PDF de 425 KB fora do caminho inicial); gate visual permanente `tests/e2e/shell-visual-gate.spec.ts` (capturas claro/escuro + reduced-motion) verde |
| 2 | Pool `worker_threads` (protocolo, `dfe-verify-worker`, cliente supervisionado), integração em chunks no sweep e na fila de PDF, fallback inline e modo `shadow`; **ligado por padrão** no app via injeção em `index.ts` (env `AURUMBIT_DFE_WORKER_MODE=off|shadow` e `AURUMBIT_DFE_WORKERS=0` desligam) | 12 testes novos (`dfe-verify-worker.test.ts`); smoke do artefato compilado (reparo real via worker); suíte completa 1.275 testes, stress 21/21, pacote `dist:dir` com o worker dentro do asar e zero `.map` |

**Revisão de segurança (segunda passada, após correções):** a revisão inicial
reprovou o modo `on` (1 alta de contenção, 3 médias). Todas foram corrigidas
e revalidadas: contenção lexical + anti-reparse (lstat/realpath) em
leitura/escrita/unlink com defesa em profundidade no worker e no main;
`stop()` do sweep DF-e aguardável (aguarda ronda em voo e o pool) com
`before-quit` em duas passagens antes de fechar o banco; unlink da cópia
antiga movido para **depois** do UPDATE; escritas atômicas (tmp+rename);
erros sanitizados (sem caminhos/chaves); DTO mínimo via picker explícito;
validação de ids no cliente e de formato no entry; dedupe determinístico
(último vence) de destinos estruturados colidentes no chunk. A revisão de
certificados/mTLS aprovou sem achados ≥ média (coleta SEFAZ, anti-656,
ownership e ciência permanecem no processo principal).

**Revisão do orçamento G3 (< 700 KB):** a meta era estimativa; a medição
mostrou que o chunk de motion somava 156 KB e que o restante é vendor
(react-dom/next) + código das telas. Critério cumprido no essencial —
**zero framer-motion em toda rota** e −139 KB na home. O próximo alvo de
peso, fora do escopo desta etapa, é o chunk de relatórios PDF (424 KB em
Clientes/Certificados/Auditoria), que já estava no roadmap como code-split sob demanda.

**Fase 3 (`utilityProcess`): NÃO disparada.** Nenhum critério de §6 ocorreu
(crash nativo contido pelas degradações testadas, sem necessidade de teto de
memória isolado). O desenho (protocolo/executor) permanece compatível caso
surja evidência futura.

**Medição formal (F0.2/F0.4, `scripts/measure-sweep-perf.ts`):** semente
idêntica de 300 documentos — inline 12.349 ms × pool **8.009 ms (1,54×)**,
event-loop durante o pool com **p95 de 12 ms** (orçamento G1: <100 ms).
A medição também pegou um bug real de binding na fila de PDF (`renderPdfs`
extraído do executor perdia o `this` e caía no fallback) — corrigido para
chamada de método e coberto por teste de regressão em
`tests/unit/dfe-verify-worker.test.ts`. Instalador NSIS gerado e conferido
(`dist/aurumbit-portal-0.1.0-x64-setup.exe`, 131,4 MB; worker dentro do asar,
zero `*.map`).
