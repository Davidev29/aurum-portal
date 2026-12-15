# Relatório — Dev leve e estável: causas do travamento do `npm run dev` e correções definitivas

> **Documento histórico.** Registra as medições de 9 de dezembro de 2026. Não descreve
> necessariamente o ambiente atual; consulte
> [Desenvolvimento e Comandos](../knowledge/desenvolvimento.md) para o presente.

Data: 2026-12-09 · Escopo: peso e estabilidade do ambiente de desenvolvimento
(Next 16 + Turbopack + Electron 45 + tsup watch), fluidez de navegação e
proteção contra regressão. Nenhum fluxo funcional (coleta de documentos
fiscais, NFS-e, arquivos, sessões) foi removido ou limitado.

---

## 1. Resumo executivo

Não existe um único bug de "loop infinito". O travamento é a **soma de quatro
camadas de carga** rodando ao mesmo tempo numa máquina de 4 núcleos:

1. **Ambiente:** workspace de 3,13 GB / 55.889 arquivos numa máquina de 4
   núcleos com Defender em tempo real. O Turbopack grava ~400 MB de cache por
   sessão e o `tsup --watch` reescrevia 27,6 MB por salvamento.
2. **Perfil de dev = perfil de produção:** o Electron em dev abre o **banco
   real** do usuário, com certificados, 99 documentos e a raiz de arquivos
   apontando para a pasta de trabalho. Todos os workers fiscais rodam: sweep DF-e a cada ~5,5 min
   varrendo 9.144 arquivos, saída DF-e abrindo portais a cada 15 min, status
   NFS-e a cada 45 s, purga e sweep canônico.
3. **Grafo de compilação inflado no renderer:** `src/app/nfse/layout.tsx`
   importava estaticamente **todas** as 11 telas NFS-e para as 14 rotas
   `/nfse`; catálogos fiscais (~1 MB de JSON) entram no grafo cliente;
   `qrcode` era estático em 2 rotas; 24 de 26 páginas são `'use client'`.
4. **Pipeline de ferramentas sem freio:** `wait-main-ready` spawnava um
   processo Node a cada 750 ms; o watcher de documentos realimentava o storage
   fiscal (DFe grava → watcher hasheia → job/auditoria → mais escrita).

**Correções aplicadas:** build de dev do Electron de **27,56 MB → 9,59 MB por
salvamento (−65%)**; perfil de dev isolado (`dev:light`); watcher sem ciclo
com o storage fiscal; compilação preguiçosa de imports dinâmicos no
Turbopack; layout NFS-e sob demanda; `qrcode` carregado no clique; navegação
sem reflow síncrono e sem queries de abas inativas; gates permanentes de
medição (`measure-dev-load`, `dev:doctor`, `measure-initial-js`).

---

## 2. Método (orquestração multiagente)

Frentes paralelas com **donos de arquivo disjuntos**, precedidas por três
exploradores somente-leitura (renderer, Electron/ambiente, navegação):

| Frente | Entrega |
|---|---|
| A | Next/Turbopack lazy + layout NFS-e sob demanda + `qrcode` dinâmico |
| B | Tooling de dev: `tsup.dev.config.ts`, `wait-main-ready`, `dev:doctor`, `dev:clean` |
| B2 | Perfil de dev isolado (`dev:light`) |
| C | Fluidez de navegação (reflow, abas, settings, fila NFS-e, lazy dialogs) |
| D | Watcher ignora storage interno, preservando a semântica antiga de quarentena |
| Orquestrador | Diagnóstico por medição, gate `measure-dev-load`, relatório final |

Cada frente entregou com `tsc`, ESLint, Prettier e testes direcionados
verdes antes de devolver.

---

## 3. Causas raiz com evidência

### 3.1 Ambiente (medido)

- i7-1065G7 (4 núcleos/8 threads), 19,8 GB RAM, SSD SATA Kingston A400,
  Windows com Defender em tempo real **ligado**.
- `node_modules` 47.001 arquivos/1,19 GB · `.next` 0,78–0,80 GB (dev 630 MB;
  cache Turbopack 398–404 MB) · `dist` 564 MB · `media` 373 MB · repo 3,13 GB.
- Stack de dev ocioso: **~1,7 GB RSS**. CPU acumulada em processos passivos:
  main do Electron 193 s, tsup watch 149 s, renderer 123 s, GPU 118 s.
- Log do Next: **primeira página em ~46 s** e a seguinte em ~39 s.
- Cache do Turbopack gravado às 06:04 (7 min após o start das 05:57):
  centenas de MB reescritos em disco.
- **Correção de registro:** o caminho do repositório contém `OneDrive`, mas
  **não há sincronização ativa** — nenhum processo/cliente OneDrive rodando e
  nenhum `SyncRootManager` registrado (confirmado pelo usuário em
  2026-12-09). A pasta apenas herdou o nome; é disco local comum.

### 3.2 Perfil de dev usando produção

- `AURUMBIT_USER_DATA` existe, mas o script de dev não usa: banco real em
  `%APPDATA%\aurumbit-portal` (23 MB, certificados reais, 166 starts).
- Sweep DF-e: boot +20 s e depois a cada ~5,5 min, com
  `db.select().from(dfeDocuments).all()` e fila de PDF.
- Watcher chokidar sobre 9.144 arquivos/83,9 MB na raiz de arquivos
  configurada.

### 3.3 Renderer/Next

- `src/app/nfse/layout.tsx` (era client) importava 11 telas: chunk de dev de
  **1.134 KB com 11 módulos de página** pago por todas as rotas `/nfse`.
- `shared/nfse-catalogo.ts` importa 7 JSONs (~1 MB) usados por 6 comboboxes,
  diálogo de perfil e a tela de emitir.
- `qrcode` estático em `assinaturas` e `nfse/emitir`; `pdfjs-dist`, `bwip-js`
  e `pdf-lib` dinâmicos, porém compilados ansiosamente pelo Turbopack.

### 3.4 Ferramentas e navegação

- `tsup --watch`: 3 builds paralelos com `minify` + `sourcemap` (main.cjs.map
  8,8 MB; document-extract-worker 6,8 MB).
- `wait-main-ready`: `node --check` num processo novo a cada 750 ms.
- `PageTransition`: `void el.offsetWidth` (layout síncrono) a cada navegação;
  `.pv-page-transition` com `fill-mode: both` retinha o `transform`.
- Queries de todas as abas no mount (cliente detalhe, auditoria, painel NFS-e);
  seções de Configurações montadas fechadas; fila NFS-e fazia reload completo.

---

## 4. Correções entregues

### 4.1 Renderer/Next (Frente A)

- `next.config.ts`: `turbopackLazyDynamicImports`, `turbopackLazyDynamicImportsSSR`
  e `preloadEntriesOnStart: false` (mantido `agentUpgrade: 'security'`).
- `src/app/nfse/layout.tsx`: só repassa `children` fora do modo emissor; o
  host é `next/dynamic({ ssr: false })`.
- `src/app/nfse/nfse-emitter-host.tsx` (novo): mesma `resolveEmitterState`
  (condições e ordem idênticas), shell estático e cada tela em `React.lazy`
  dentro de um único `Suspense` com `ScreenSkeleton`.
- `qrcode` agora é `await import('qrcode')` no ponto de uso em
  `src/app/assinaturas/page.tsx` e `src/app/nfse/emitir/page.tsx`.

### 4.2 Tooling de dev (Frentes B/B2)

- `tsup.dev.config.ts` (novo): mesmas entries/externals/defines, **sem minify
  e sem sourcemap**. Produção intacta em `tsup.config.ts`.
- `scripts/wait-main-ready.mjs`: observa tamanho+mtime, exige 2 ciclos
  estáveis e roda `node --check` uma vez por estabilização.
- `scripts/dev-doctor.mjs` (novo): PASS/WARN/FAIL para sincronização ativa,
  artefatos, disco, RAM, porta, Node, `node_modules` e banco real.
- `scripts/dev-light.mjs` (novo) + `npm run dev:light`: sobe o dev com
  `AURUMBIT_USER_DATA` em `%LOCALAPPDATA%\aurumbit-portal-dev` (fora da pasta
  do projeto; banco novo; `filesRoot` nulo → sem watcher e sem storage DF-e).
- `dev:clean` para apagar `.next`/`dist-electron` com guarda de caminho.

### 4.3 Watcher sem ciclo fiscal (Frente D)

- `electron/main/files/system-folders.ts`: `isInternalStoragePath` ignora
  `staging`, `.quarantine`, `.robot-templates`, `dfe-inbox` e `dfe` no
  primeiro segmento, e mantém a regra antiga de `.quarantine`/
  `.robot-templates` em qualquer nível.
- Testes: caminhos internos (inclusive aninhados e variações de caixa) não
  geram job/auditoria/evento; `dfe-relatorio.xml` na raiz continua sendo
  processado (filtro por segmento, não substring).

### 4.4 Navegação (Frente C)

- `src/components/app-shell.tsx`: reinício da animação via
  `getAnimations().cancel()` + reaplicação da classe, **sem** `offsetWidth`.
  Marcas `ab.nav.*` preservadas.
- `src/app/globals.css`: `fill-mode: backwards` (sem containing block
  permanente) e `animation-delay: 0ms` nos staggers sob reduced-motion.
- Queries só na aba ativa: `clients/detail`, `audit`, `nfse/painel`.
- `settings/page.tsx`: seções montam na primeira abertura.
- `nfse/fila/page.tsx`: `router.push` em vez de reload.
- Lazy + montagem condicional: `DiskExplorer` (`/arquivos`) e `LaunchDialog`
  (`/clients/detail`).
- `docs/motion-system.md` sincronizado com o mecanismo real.

---

## 5. Medições

### 5.1 Antes (observado no início do trabalho)

| Métrica | Valor |
|---|---|
| Workspace (código + artefatos) | 3,13 GB / 55.889 arquivos |
| `node_modules` | 47.001 arquivos / 1,19 GB |
| `.next` | ~0,80 GB (dev 630 MB; cache Turbopack ~400 MB) |
| RSS do stack de dev (ocioso) | ~1,7 GB |
| Primeira página no dev (log) | ~46 s |
| Reescrita por save do tsup | 27,56 MB |
| JS inicial `/nfse/emitir` | 1.818,9 KB |

### 5.2 Depois (medido nesta sessão)

| Métrica | Valor |
|---|---|
| Build de dev do Electron | **9,59 MB** (−65% por salvamento) |
| Warm start do stack completo | **pronto em 9,2 s**, RSS pico **1.363 MB** (janela de 20 s), CPU média 16,8% / pico 30,9% |
| Cache quente do Turbopack | servidor em 1,29 s; `GET /` em 645 ms |
| Build de produção | **sucesso**, 28 rotas estáticas |
| Testes unitários | **146 arquivos / 1.345 testes verdes** (110 s) |
| Typecheck / ESLint (arquivos tocados) / Prettier (arquivos tocados) | verdes |
| JS inicial `/nfse/emitir` | **1.758,9 KB** (−60 KB) |

**Honestidade sobre o baseline de JS por rota:** o `out/` usado como baseline
era de um build anterior ao trabalho não commitado do usuário (bot DF-e no
header, central de notas). Por isso as rotas comuns aparecem hoje em
877–1.092 KB: a comparação por rota está contaminada pelo trabalho
concorrente, não pelas otimizações. O ganho atribuível e limpo é o de
`/nfse/emitir` (−60 KB, `qrcode` sob demanda). Os ganhos de dev (compilação
preguiçosa, tsup, watcher, perfil) não aparecem no bundle de produção por
design.

---

## 6. O que ainda depende do ambiente (maior ganho restante)

O código não consegue impedir que o Defender dispute I/O. Para o ambiente
definitivo:

1. **Excluir do Defender** a pasta do projeto e a raiz de arquivos fiscal
   (Preferências de vírus e ameaças → Exclusões).
2. Considerar **Dev Drive** para o checkout (recomendação do próprio Next).
3. Usar `npm run dev:light` no dia a dia e `npm run dev` só quando precisar de
   dados reais; `npm run dev:doctor` antes de abrir.
4. Apagar `.next` periodicamente (`npm run dev:clean` com o dev parado):
   é cache regenerável.

---

## 7. Gates permanentes (como reproduzir)

```powershell
npm run dev:doctor        # ambiente: sincronização ativa, artefatos, RAM, porta, banco real
npm run typecheck         # tsc renderer + electron
npm run lint              # eslint
npm run format:check      # prettier
npm test                  # vitest (146 arquivos / 1.345 testes)
npm run build             # next build + tsup (pare o dev antes)
node scripts/measure-initial-js.mjs   # KB únicos por rota a partir de out/

# Com o dev PARADO (a porta deve estar livre):
node scripts/measure-dev-load.mjs --duration 120
# Com o dev JÁ rodando (amostra o stack existente, sem matá-lo):
node scripts/measure-dev-load.mjs --allow-running --duration 30
```

`measure-dev-load` falha (exit 1) se RSS pico > 4.500 MB, CPU média > 85%
ou renderer não responder em 60 s. Orçamentos ajustáveis por flags.

---

## 8. Riscos residuais e próximos passos

- **Shell remonta por navegação** (cada página embrulha o próprio
  `AppShell`). O emissor NFS-e já é o padrão correto (shell persistente).
  Migrar a janela principal para um layout compartilhado é a próxima
  refatoração estrutural de fluidez; exige repor o reset de scroll e rodar os
  gates visuais. Não foi feita aqui por tocar todas as páginas.
- **Catálogos NFS-e (~1 MB)** ainda entram no grafo cliente. Dividir por
  domínio e carregar no foco do combobox é o próximo ganho do renderer.
- **`@shared/contracts` + zod** em 4 componentes client: extrair os schemas de
  âncora para um módulo pequeno reduziria o grafo.
- **Janela do emissor**: o host agora é client-only; há um frame de spinner
  antes do shell na primeira montagem.
- **Queries em abas** re-disparam ao reabrir a aba (staleTime padrão) e o
  primeiro frame pode mostrar skeleton.
- **`.pv-bot-scrim`**: citado durante uma edição concorrente do
  `globals.css`, não existe em nenhum artefato compilado (`.next`, `out`,
  `.preview`) e nada o referencia. Sem impacto detectado; se era um trabalho
  local do usuário ainda não compilado, precisa ser reaplicado por ele.
- **Lint/formatação pré-existentes**: 51 warnings de ESLint e 14 arquivos fora
  do Prettier pertencem ao trabalho em andamento do usuário (DFe/NFS-e).
  Não foram reformatados para não misturar com as mudanças dele.
- **`next-env.d.ts`** é regenerado por dev/build; foi restaurado ao HEAD.

---

## 9. Mapa de propriedade dos arquivos

**Alterados por esta iniciativa (revisar/commitar em conjunto):**

- Configuração: `next.config.ts`, `package.json` (só scripts), `tsup.dev.config.ts` (novo)
- Scripts: `scripts/wait-main-ready.mjs`, `scripts/dev-doctor.mjs` (novo),
  `scripts/dev-light.mjs` (novo), `scripts/measure-dev-load.mjs` (novo)
- Renderer: `src/app/nfse/layout.tsx`, `src/app/nfse/nfse-emitter-host.tsx` (novo),
  `src/app/assinaturas/page.tsx`, `src/app/nfse/emitir/page.tsx`,
  `src/app/arquivos/page.tsx`, `src/app/audit/page.tsx`,
  `src/app/clients/detail/page.tsx`, `src/app/nfse/fila/page.tsx`,
  `src/app/nfse/painel/page.tsx`, `src/app/settings/page.tsx`,
  `src/components/app-shell.tsx`, `src/app/globals.css`, `docs/motion-system.md`
- Electron: `electron/main/files/system-folders.ts`
- Testes: `tests/unit/files-watcher.test.ts`
- Docs: `README.md`, este relatório

**Arquivos MISTOS (contêm trabalho do usuário e desta iniciativa):**
`src/components/app-shell.tsx` (bot DF-e do usuário + `PageTransition`),
`src/app/globals.css` (CSS do bot + transição/reduced-motion) e
`package.json` (scripts novos sobre a base existente). Revisar o diff por
hunk nesses três.

**Trabalho pré-existente do usuário (NÃO faz parte desta iniciativa):**
`DESIGN.md`, `electron/main/index.ts`, `electron/main/db/*`,
`electron/main/dfe/*` (incluindo os novos `dfe-saida-*`),
`electron/main/ipc/index.ts`, `electron/main/sessions/manager.ts`,
`electron/preload/index.ts`, `shared/contracts.ts`, `shared/dfe-direcao.ts`,
`shared/settings.ts`, `shared/types.ts`,
`src/app/central-notas-fiscais/page.tsx`, `src/components/dfe/*`,
`src/lib/dfe-api.ts`, testes `dfe-*`, `docs/relatorio-triagem-agentica-dfe-656-2026-12-08.md`,
`scripts/design-capture.ts`.
