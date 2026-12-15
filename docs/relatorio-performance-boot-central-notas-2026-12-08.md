# Relatório — Performance, boot congelado e Central de Notas Fiscais

> **Documento histórico.** Registra as medições de 8 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../knowledge/modulo-dfe.md)
> para o presente.

Data: 2026-12-08 · Escopo: avaliação completa de peso/lentidão + correção da
Central de notas fiscais (documentos contados, mas nunca exibidos) + boot que
congelava antes da janela abrir. Nenhuma funcionalidade básica foi removida.

## 1. Causa raiz da Central de Notas vazia (corrigido)

`src/components/dfe/dfe-documents-table.tsx` lia o resultado da consulta
paginada como se fosse um array:

```ts
const rawRows = Array.isArray(data) ? data : []
```

`useDfeDocumentsPage` resolve para o **envelope** do backend
(`{ items, total, baseTotal, entradaCount, ... }`, ver
`electron/main/dfe/repositories/dfe-documents.ts:listPaged`). Como o envelope
nunca é array, `rawRows` era sempre `[]`: a tabela renderizava o estado vazio
enquanto as contagens (que leem `data.baseTotal`) mostravam o acervo certo.
Era exatamente o sintoma relatado: “mostra que tem documentos, mas não exibe”.

Correção: `data?.items ?? []`. Regressão coberta por
`tests/unit/dfe-documents-table.test.tsx` (renderiza o envelope e exige a
chave do documento na tela).

## 2. Por que o app pesava e congelava ao abrir (diagnóstico)

O processo principal do Electron é **single-thread** e atende todo o IPC.
Trabalho síncrono ou contínuo nele bloqueia a abertura e cada clique login
atrás. Gargalos encontrados, em ordem de impacto:

| # | Gargalo | Evidência | Impacto |
|---|---------|-----------|---------|
| P0 | Janela só era criada **depois** de todo o boot síncrono | `electron/main/index.ts`: DB+migrações, `seedBuiltins`, `verifyChain`, dedupe, heal, cofre, diálogos — tudo antes de `createMainWindow()` com `show:false` | Usuário via nada (ou janela morta) por segundos |
| P0 | `verifyChain()` síncrono e O(trilha) no boot | `electron/main/files/audit.ts`: três `.all()` (eventos, metas, cadeia) + 1 hash SHA-256 por linha, de uma vez | Cresce para sempre com o uso; bloqueia o loop inteiro |
| P0 | Sweep DF-e de catch-up disparava **no boot, antes da janela**, no mesmo processo | `startDfeIntegrityWorker` executava `runDfeIntegritySweep` imediato: sync SEFAZ por empresa + leitura/hash/parse de **todos** os XMLs + geração de PDF inline (até 200/ronda) | Disputava CPU/IO com a 1ª pintura e com cada IPC durante minutos |
| P0 | Polling + invalidações em rajada no renderer | `refetchInterval` 30s (counts/workerStatus DF-e); `onFilesProgress`/`onNfseProgress` invalidavam queries a cada evento, sem coalesce | Refetch/re-render constantes durante qualquer lote em fundo |
| P1 | Instalador carregava sourcemaps de dev | `electron-builder.yml` incluía `dist-electron/**/*`: 15,4 MB de `.map` (main 8,4 MB + extract-worker 6,8 MB) | Peso morto no pacote |
| P1 | `listPaged` varria o acervo **duas vezes** por chamada | `queryPageCandidates` ×2 (base e principal), cada uma recarregando clients + 2 tabelas NSU inteiras | Latência da Central dobrada; piora com 20k+ docs |
| P1 | Comboboxes de contraparte consultavam o acervo inteiro na abertura | `listPartyOptions` (GROUP BY sobre todos os documentos) ×2 polos, sem digitação | Custo de abertura da Central sem benefício |
| P2 | Renderer inicial pesado | JS único da home ≈ 1,04 MB; chunks `framer-motion` (224 KB + 156 KB) entram em toda página via `MotionConfig` (providers) + `NotificationCenter` (AppShell); chunk de 425 KB (pdf-lib/bwip de relatórios) nas telas clientes/certificados/auditoria | Parse/execução na 1ª pintura; navegável, mas é o próximo passo |
| P2 | `document-extract-worker.cjs` de 3,37 MB (PDF.js embutido) | `dist-electron/` | Necessário à extração; só carrega sob demanda (worker) |

Índices de `dfe_documents` (empresa+modelo, status, emissão, `sort_ts`,
`emission_ymd`) já existem (migração v35) — não era falta de índice.

## 3. Correções aplicadas

**Boot (processo principal) — `electron/main/index.ts`, `files/audit.ts`:**

- A janela principal abre **antes** de qualquer trabalho de fundo; workers,
  agendadores, watcher, verificação de auditoria e presença de certificados
  são todos pós-janela.
- `verifyChain` síncrono saiu do boot. Novo `verifyChainChunked`: mesma
  verificação (paridade coberta por teste), paginada por `seq` (250/lote)
  cedendo o event loop entre lotes. Falha continua virando
  `audit.chain_invalid` em auditoria, sem bloquear a abertura.
- Diálogo de gravação interrompida: `showMessageBoxSync` (bloqueante,
  pré-janela) → assíncrono, pós-janela.
- `refreshPresence` de certificados (PowerShell + escrita em banco) adiado
  em 5 s após a abertura.
- Workers com `bootDelayMs`: NFS-e 10 s, DF-e 20 s (novo parâmetro opcional;
  default 0 preserva testes/comportamento).

**Fundo sem congelar a UI — `dfe/dfe-integrity-worker.ts`:**

- Sweep de integridade cede o event loop a cada 20 documentos
  (`setImmediate`), intercalando parse/hash/PDF com o atendimento de IPC.
  A coleta SEFAZ já era assíncrona por natureza (rede).
- Drain, anti-656, prazos e toda a semântica do sweep estão intactos —
  só mudaram o instante de disparo e a cooperatividade.

**Renderer — `src/components/providers.tsx`, `src/lib/dfe-queries.ts`,
`dfe-documents-table.tsx`:**

- Invalidações de progresso (Arquivos e NFS-e) coalescidas em ~750 ms
  (mesmo padrão já usado pelo bridge DF-e).
- Removidos os `refetchInterval` de 30 s de contagens/status DF-e: a tela
  atualiza pelos eventos `dfeChanged`/`dfeProgress` do backend e refaz a
  contagem ao montar quando está stale.
- Opções de contraparte dos comboboxes só são buscadas do servidor com
  digitação ou seleção ativa; sem isso, os clientes locais alimentam o
  combobox (comportamento visível equivalente).

**Central/Banco — `dfe-documents.ts`:**

- Bug da tabela corrigido (item 1) + busca de contrapartes lazy (acima).
- `listPaged` com **uma** varredura de candidatos: o escopo base resolve
  contadores/total; busca e período filtram em memória sobre as colunas
  leves já selecionadas (`searchBlob`/`emissionYmd`, mesma semântica do
  SQL, incluindo `NULL`). Metade das idas ao banco por troca de página,
  metade dos contextos de direção recarregados.

**Peso do pacote — `electron-builder.yml`:**

- `!**/*.map`: 15,4 MB de sourcemaps fora do instalador (seguem gerados
  localmente para debug). Runtime do `dist-electron` instalável: ~6,2 MB.

## 4. O que foi preservado (sem perda funcional)

Coleta/sync DF-e e NFS-e, ciência automática, fila de PDF, auditoria completa
(incluindo a verificação da cadeia — agora cooperativa), cofre, sessões,
assinatura, extração de documentos e todas as telas. Nenhum recurso foi
desligado, limitado em escopo ou removido; apenas ordem de execução,
coalescência de invalidações e custo por chamada mudaram.

## 5. Medições

- Build de produção (`npm run build`): **sucesso**; `main.cjs` 2,70 MB.
- Smoke de boot (perfil limpo temporário, `npm start`): janela
  “AurumBit Portal” viva e `Responding=True`, sem erros em log; cofre
  inicializado em ~0,2 s após o logger — com os workers adiados por
  construção (DF-e só roda aos 20 s; nenhum sweep disputou a abertura).
- Suíte unitária completa: **136 arquivos / 1.263 testes verdes**
  (inclui 2 testes novos: envelope da tabela e paridade do verify chunkado).
- `typecheck`, `eslint` e `prettier` nos arquivos tocados: limpos.

## 6. Roadmap recomendado (não feito aqui, por risco/retorno)

1. **Mover o sweep DF-e para `utilityProcess`/worker thread** (hoje é
   “worker” só no nome): hashing de XML e geração de PDF fora do processo
   principal eliminam de vez os picos residuais de CPU por documento.
   O padrão já existe no app (`pdf-sign-worker`, `document-extract-worker`).
2. **Tirar `framer-motion` do caminho crítico do shell**: substituir as
   animações de `NotificationCenter`/`MotionConfig` por CSS (≈380 KB a
   menos de parse na 1ª pintura), mantendo preferência de reduced-motion.
3. **Code-split dos relatórios PDF** (pdf-lib+bwip, chunk de 425 KB):
   carregar só ao gerar relatório, não ao abrir Clientes/Certificados.
4. Lazy-load do `pdfjs-dist` já é dinâmico — ok. Se o acervo DF-e passar
   de ~50k documentos, paginar também `clients.list`/`certificates.list`
   na tela inicial.

## 7. Errata — toast ilegível no modo escuro (correção complementar)

Sintoma: no tema escuro, os toasts ficavam brancos com o texto quase branco
— título e descrição invisíveis sobre o fundo.

Causa: o `Toaster` usava `theme={undefined}`; o Sonner assume `'light'` e
injeta `--normal-bg:#fff` sob `[data-theme='light']`, vencendo (por
especificidade/ordem) as variáveis do app. O fundo resolvia para branco
enquanto título/descrição usam `--pv-text`/`--pv-muted` do tema escuro.

Correção em três camadas:

- `src/components/providers.tsx`: `ThemedToaster` passa o tema resolvido do
  app (claro/escuro/sistema) ao Sonner.
- `src/app/globals.css`: superfícies `--normal-bg`/`--success-bg`/… com
  `!important` a partir dos tokens `--pv-panel`/`--pv-panel-2`, e o
  `.pv-toast` usa a variável própria `--toast-surface` (painel do tema
  ativo) em vez do `--normal-bg` do Sonner.

Verificação: `tests/e2e/toast-contrast.spec.ts` reproduz o cenário (tema
claro e escuro via SO) e exige contraste WCAG ≥ 4,5 entre título e fundo;
reproduzido antes (fundo `rgb(255,255,255)` × texto `rgb(242,242,246)`) e
verde depois da correção.

## 8. Adendo — multithread do sweep DF-e e shell sem framer-motion (executado)

Implementado conforme `docs/plano-multithread-framer-motion-2026-12-08.md`
Fases 0–2, com revisões independentes de segurança e de certificados/mTLS:

- **Pool `worker_threads` do sweep DF-e** (`dfe-worker-protocol.ts`,
  `dfe-worker-client.ts`, `workers/dfe-verify-worker.ts`): leitura/hash/parse,
  reparo, arquivamento e render de PDF fora do processo principal, em lotes
  com supervisão (timeout/respawn/fallback inline permanente). Banco, rede
  SEFAZ/mTLS, cofre e auditoria continuam só no main. Ligado por padrão no
  app (`createDfeVerifyPool()` injetado em `index.ts`); env
  `AURUMBIT_DFE_WORKER_MODE=off|shadow` desliga/degrada.
- **Correções da revisão de segurança:** contenção de caminhos sob a raiz +
  anti-reparse em todos os sinks do worker e da fila de PDF, escrita atômica
  (tmp+rename), unlink da cópia antiga só após o UPDATE, `stop()` aguardável
  com `before-quit` em duas passagens (banco fecha depois do pool), erros
  sanitizados, DTO mínimo (picker explícito, sem `searchBlob`).
- **Shell sem framer-motion:** removidos `MotionConfig`, `AnimatePresence` e
  `motion` de tabs/central de avisos (substituídos por keyframes CSS já
  existentes + reduced-motion em CSS); dependência desinstalada.

Medições e gates finais: home 1.063,0 KB → **923,7 KB** únicos, framer
**não** em todas as rotas (`scripts/measure-initial-js.mjs`); suíte
unitária **137 arquivos / 1.275 testes**, stress **21/21**, e2e portal +
toast (claro/escuro) verdes; `dist:dir` com `dfe-verify-worker.cjs` dentro
do asar e zero `*.map`; typecheck/lint/format limpos. A Fase 3
(`utilityProcess`) foi avaliada e **não disparada** — nenhum critério de
isolamento adicional ocorreu (ver plano §11).

## 9. Adendo final — medição formal, code-split e instalador

- **Code-split sob demanda:** diálogos da home (lançamento/serviço/receita)
  via `next/dynamic` com montagem condicional e geração de relatórios PDF
  via `import()` no clique (6 pontos). Medição final
  (`scripts/measure-initial-js.mjs`): home **839,1 KB**, Certificados
  **831,8 KB**, Clientes **843,4 KB**, Auditoria **782,5 KB** — o chunk de
  425 KB de pdf-lib saiu do caminho inicial dessas rotas.
- **Performance do sweep medida** (`scripts/measure-sweep-perf.ts`, 300
  documentos, semente idêntica): inline 12.349 ms × pool **8.009 ms
  (1,54×)**; responsividade do event loop durante o pool com **p95 de
  12 ms** (orçamento < 100 ms). A medição expôs e corrigiu um bug de
  binding (`this` perdido) no render da fila de PDF — hoje coberto por
  teste de regressão.
- **Gate visual permanente** (`tests/e2e/shell-visual-gate.spec.ts`):
  capturas claro/escuro do shell e da central de avisos + animações
  verificadamente desligadas sob `prefers-reduced-motion` (painel e abas) —
  pegou e corrigiu um resíduo real (`.pv-tabs-content` animava reduzido).
- **Instalador:** `npm run dist` gerou
  `dist/aurumbit-portal-0.1.0-x64-setup.exe` (131,4 MB); suíte final
  **137 arquivos / 1.276 testes**, lint/format/typecheck limpos.
