# Architecture: migração da Central de notas para rota raiz (`/central`)

> **Documento histórico.** Registra o plano de 6 de dezembro de 2026. A Central foi
> implementada como rota de primeiro nível em `/central-notas-fiscais` (não em
> `/central`), com escopo diferente do proposto aqui. Não descreve necessariamente o
> comportamento atual; consulte [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md)
> e [Módulo DF-e](../../knowledge/modulo-dfe.md) para o presente.

**Status:** Proposta (planejamento; sem código neste documento)
**Data:** 06/dez/2026
**Origem:** `src/app/nfse/painel/page.tsx` (aba `coletas`, linhas ~720–943 + diálogo de prévia ~1210–1254)
**Relacionados:** `design/arch/dfe-components.md`, `design/ux/nfse-central-de-notas.md`,
`design/ux/dfe-central-tabs.md`, `design/review/dfe-ux-critic.md`, ADR 0016, ADR 0018,
`docs/NFSE_PADRAO_ATUAL.md`

---

## 1. Objetivo e não-objetivos

### 1.1 Objetivo

Separar a **consulta** de documentos fiscais da **emissão NFS-e**:

- A Central passa a viver em uma rota raiz, irmã de `/obrigacoes`, `/arquivos` etc.:
  **`/central`** (detalhe: `?clientId=<id>&tipo=<nfse|nfe|nfce|cte|mdfe>`).
- O módulo NFS-e fica **isolado**: `painel`, `emitir`, `fila`, `perfis`, `tomadores`,
  configurações. A escrita de coletas (buscar no ADN, importar, remover, regenerar PDF)
  permanece dentro do módulo, em **`/nfse/coletas`**.
- A Central consome a API de coletas NFS-e em **modo somente leitura** (`list`/`get` +
  `files:explorer:read|download`) e as APIs DF-e já existentes (`src/lib/dfe-*`).
- Nenhuma branch JSX da aba `coletas` é copiada. O código é **movido uma única vez**
  para componentes extraídos e reutilizado pelos dois hosts com capacidades diferentes.

### 1.2 Não-objetivos

- Novos canais IPC, contratos ou handlers no main (tudo já existe: `nfse:coletas:list|get`,
  `files:explorer:read|download`, `dfe:*`).
- Novas funcionalidades de DF-e (manifestação, sincronização, encerramento) — apenas
  preservar o que já existe em `dfe-queries.ts` / `aba-*.tsx`.
- Alterar emissão, dashboard, perfis, tomadores, alíquotas ou o shell do emissor
  além do mínimo de redirecionamento de links.
- Resolver integralmente os achados bloqueantes de `design/review/dfe-ux-critic.md`
  (badges, permissões por role, paginação); este doc resolve apenas o **modelo de
  navegação** (achado C1) e o isolamento de módulo.

---

## 2. Estado atual (linhas de referência)

| Responsabilidade | Onde hoje |
|---|---|
| Aba `Central de notas` (TABS `id: 'coletas'`) | `painel/page.tsx:142-150`, branch `720-943` |
| Tabela inline de coletas + badges de direção/origem | `painel/page.tsx:768-919` |
| Inner tabs NFS-e / NF-e / NFC-e / CT-e / MDF-e (`dfeSubview`) | `painel/page.tsx:168-170`, `721-741`, `921-941` |
| Abas DF-e (lazy, `ssr:false`) | `painel/page.tsx:64-79`, `src/components/dfe/aba-*.tsx` |
| Hooks de escrita `useNfseColetasBuscar/Import/Remove` | `src/lib/nfse-queries.ts:285-317` |
| Leitura `useNfseColetas` + chave `['nfse','coletas',clientId]` | `src/lib/nfse-queries.ts:24`, `122-131` |
| Prévia PDF/XML + `regenerarPdf` + object URL | `painel/page.tsx:317-417`, `1210-1254` |
| APIs DF-e isoladas (`['dfe']`) | `src/lib/dfe-api.ts`, `src/lib/dfe-queries.ts`, `src/components/dfe/*` |
| Item de menu "Central de notas" (emissor) | `src/components/nfse/nfse-emitter-shell.tsx:119` |
| Nav principal (AppShell) | `src/components/app-shell.tsx:29-59`, `128-137` |
| Janela Electron do emissor | `electron/main/index.ts:559-604` (abre apenas `painel` / `emitir`) |

**Conflito conhecido:** `dfe-components.md` §10 propõe abas DF-e no topo do painel;
`dfe-central-tabs.md` §2 propõe abas internas dentro de `coletas` (`subview`).
O review marcou isso como bloqueante (C1). A migração para `/central` **encerra o
conflito**: há uma única barra de tipos no root, com parâmetro `tipo` próprio.

---

## 3. Arquitetura-alvo e regras de dependência

```
/app/central/page.tsx  (rota raiz; AppShell; URL = clientId + tipo)
        │
        ├─ /components/central/central-workspace.tsx
        │       ├─ /components/central/central-type-tabs.tsx     (NFS-e | NF-e | NFC-e | CT-e | MDF-e)
        │       ├─ /components/central/nfse-coletas-read-panel.tsx
        │       │       └─ /components/fiscal/coletas-table.tsx + coletas-preview-dialog.tsx
        │       └─ /components/dfe/aba-{nfe,nfce,cte,mdfe}.tsx   (reuso integral, sem alteração)
        │
        └─ /lib/central/{types,route,nfse-coletas-read,queries}.ts

/app/nfse/coletas/page.tsx  (rota do módulo NFS-e; escrita)
        └─ /components/nfse/nfse-coletas-manage-panel.tsx
               └─ mesmos /components/fiscal/coletas-table.tsx + coletas-preview-dialog.tsx
```

### 3.1 Regras de fronteira (obrigatórias)

1. `src/components/central/**` e `src/lib/central/**` **não importam**
   `useNfseColetasBuscar`, `useNfseColetasImport`, `useNfseColetasRemove`,
   `coletas.regenerarPdf` nem qualquer componente de `src/app/nfse/**`.
2. A única dependência de NFS-e permitida na Central é o **adaptador de leitura**
   (`lib/central/nfse-coletas-read.ts`), que chama `nfseApi().coletas.list/get` e
   `filesApi().explorer.read|download`. Componentes presentacionais de NFS-e
   (`NfseStateBadge`) podem ser reutilizados por serem stateless.
3. `src/components/fiscal/**` é neutro: apenas props e UI, **sem hooks de dados e sem
   mutations**. É o único lugar onde a tabela/diálogo de coletas existe.
4. O módulo NFS-e pode importar `components/fiscal/**`, mas a Central **não** importa
   `components/nfse/nfse-coletas-manage-panel.tsx`.
5. Caches: leitura NFS-e reutiliza `['nfse','coletas',clientId]` (sem chave nova);
   DF-e permanece em `['dfe', ...]`. Nenhuma mutation DF-e invalida `['nfse']`,
   e nenhuma mutation NFS-e invalida `['dfe']`.

> Verificação sugerida: teste de fronteira varrendo `src/components/central/**` e
> `src/lib/central/**` com regex proibida, ou regra `no-restricted-imports` no ESLint.

---

## 4. Rotas e contrato de URL

| Rota | Dono | Parâmetros | Papel |
|---|---|---|---|
| `/central` | root/central | `clientId`, `tipo` | Consulta unificada; NFS-e read-only + DF-e |
| `/nfse/coletas` | módulo NFS-e | `clientId`, `emitter?`, `view=coletas` | Busca/importação/remoção/regeneração de coletas NFS-e |
| `/nfse/painel` | módulo NFS-e | `clientId`, `view`, `emitter` | Permanece; sem aba `coletas` (redireciona legado) |
| `/nfse` | módulo NFS-e | — | Lista de empresas emissoras (inalterada) |

### 4.1 Parâmetros canônicos da Central

| Nome | Valores | Default | Regra |
|---|---|---|---|
| `clientId` | id de cliente | — | Obrigatório; sem ele, renderiza seletor de empresa |
| `tipo` | `nfse`, `nfe`, `nfce`, `cte`, `mdfe` | `nfse` | Validar contra lista; inválido → fallback `nfse` |

- `tipo` substitui `subview` na Central. `subview` continua reservado ao módulo NFS-e
  (`nota-detalhe`, `exportar`, `reemitir`) — evita a colisão apontada em
  `dfe-ux-critic.md` C4.
- `emitter=1` **não é aceito** em `/central`: se presente, remover via
  `setSearchParams({ emitter: null })`. Central sempre usa `AppShell`; nunca
  `EmitterPageFrame` nem `EmitterShellContext`.
- Deep-link legado: `/nfse/painel?clientId=X&view=coletas&subview=nfe` →
  `/central?clientId=X&tipo=nfe` (ver §8.2).

---

## 5. Novos arquivos

### 5.1 Rota raiz

| Arquivo | Responsabilidade |
|---|---|
| `src/app/central/page.tsx` | Entrada `'use client'`: lê/valida `clientId` e `tipo`, aplica redirects legados, garante `AppShell`, renderiza seletor de empresa ou `CentralWorkspace` |
| `src/app/central/loading.tsx` *(opcional)* | `ScreenSkeleton variant="table"` durante hidratação/export estático |

### 5.2 Componentes da Central (root-owned)

| Arquivo | Responsabilidade |
|---|---|
| `src/components/central/central-workspace.tsx` | Orquestra cabeçalho da empresa, barra de tipos e o painel ativo; não busca dados diretamente |
| `src/components/central/central-type-tabs.tsx` | `role="tablist"` com `aria-controls`, roving `tabIndex`, ←/→/Home/End, `tipo` na URL |
| `src/components/central/central-client-picker.tsx` | Estado sem `clientId`: lista clientes ativos (`useClients`) e link para cada `/central?clientId=…` |
| `src/components/central/nfse-coletas-read-panel.tsx` | Host **read-only** da aba NFS-e: chama o adaptador de leitura, filtros Todas/Entradas/Saídas, monta `ColetasTable` + `ColetasPreviewDialog`; sem botões de escrita |
| `src/components/central/central-empty-state.tsx` *(opcional)* | Estados vazios contextuais (sem notas × filtro vazio), conforme UX spec |

### 5.3 Componentes compartilhados (neutros)

| Arquivo | Responsabilidade |
|---|---|
| `src/components/fiscal/coletas-table.tsx` | Tabela apresentacional extraída de `painel/page.tsx:815-918` (colunas, badges, ações via callbacks) |
| `src/components/fiscal/coletas-preview-dialog.tsx` | Diálogo de prévia PDF/XML extraído de `painel/page.tsx:1210-1254` (object URL + cleanup) |
| `src/components/fiscal/coletas-filters.tsx` | Chips Todas/Entradas/Saídas com contagens + estado local do filtro |

### 5.4 Host de escrita do módulo NFS-e

| Arquivo | Responsabilidade |
|---|---|
| `src/app/nfse/coletas/page.tsx` | Rota NFS-e: decide `AppShell` × `EmitterPageFrame`, lê `clientId`, renderiza `NfseColetasManagePanel` |
| `src/components/nfse/nfse-coletas-manage-panel.tsx` | Host **manage**: usa `useNfseColetas` + `useNfseColetasBuscar/Import/Remove` + `regenerarPdf`; reutiliza os componentes de `components/fiscal/**` |

### 5.5 Bibliotecas

| Arquivo | Responsabilidade |
|---|---|
| `src/lib/central/types.ts` | `CentralDocType`, `ColetaRow` (movida de `painel/page.tsx:92-107`), `CentralNfseListResult` |
| `src/lib/central/route.ts` | `buildCentralHref`, `parseCentralTipo`, `legacyCentralTarget` (mapeia `view=coletas&subview=*`) |
| `src/lib/central/nfse-coletas-read.ts` | Adaptador somente leitura: `list(clientId)` e `get(id)` via `nfseApi()`; `readRelative`/`downloadRelative` via `filesApi().explorer` — **sem** `import/buscar/remove/regenerarPdf` |
| `src/lib/central/queries.ts` | `useCentralNfseColetas(clientId)` (mesmo query key `['nfse','coletas',clientId]`, `enabled: Boolean(clientId)`) e reexport dos hooks `dfe-queries` já existentes |

> Nenhum arquivo em `electron/`, `shared/contracts.ts`, `src/lib/nfse-api.ts`,
> `src/lib/dfe-api.ts` ou `src/lib/dfe-queries.ts` é modificado nesta migração.

---

## 6. O que muda em `src/app/nfse/painel/page.tsx`

### 6.1 Remover

| Item | Ocorrências atuais | Destino |
|---|---|---|
| `TABS` entry `coletas` | 145 | Removido da barra; substituído por link na visão geral |
| Import `Import` (lucide) | 12, 545, 761 | Não usado em lugar nenhum após remoção |
| Imports `filesApi`, `useNfseColetas`, `useNfseColetasBuscar`, `useNfseColetasImport`, `useNfseColetasRemove` | 20, 22-25, 33 | `nfse-coletas-read.ts` (leitura) / `nfse-coletas-manage-panel.tsx` (escrita) |
| Imports `dynamic` + `AbaNFe/NFCe/CTe/MDFe` + `ErrorBoundary` | 63-79 | Permanecem na Central (`central-workspace.tsx`) |
| Interface `ColetaRow` | 92-107 | `lib/central/types.ts` |
| Campo `DashboardData.coletas` | 139 | Removido do tipo local (hook continua retornando; painel não lê) |
| States `buscando`, `nsuBusca`, `coletaFiltro`, `dfeSubview`, `previewColeta`, `previewData` | 165-177 | Panel read/manage |
| Derivados `todasColetas`, `coletaRows`, `coletasEntrada`, `coletasSaida` | 204-211 | Central / manage |
| Handlers `importarColeta`, `buscarNaSefin`, `baixarRelativo`, `visualizarColeta`, `removerTomada` | 264-444 | Manage (escrita) / read panel + adaptador (leitura) |
| `previewUrl` memo + effect de revoke | 407-417 | `coletas-preview-dialog.tsx` |
| Barra NSU/Importar da visão geral | 523-560 | Central / manage |
| `StatCard` "Central de notas" | 572-576 | Substituído por card de atalho sem fetch |
| Branch `{tab === 'coletas' ? …}` inteira | 720-943 | Extraída uma vez (§7) |
| Diálogo de prévia no fim do `content` | 1210-1254 | `coletas-preview-dialog.tsx` |

### 6.2 Manter (inalterado)

- `useNfseDashboard`, `useNfseNotes`, `useNfseProfiles`, `useNfseTomadores`,
  `useNfseProfileDelete`, `useClient`, `useIsEmitter`, `useSearchParam`, `setSearchParams`.
- Tabs `overview`, `notas`, `perfis`, `tomadores`, `relatorios`, `configuracoes`
  (inclui `baixarNotaEmitida`, links de reemissão/detalhe, dialogs de tomador/perfil,
  versões, exclusão e `NfseTaxSettingsPanel`).
- `selectTab`, parsing de `view`, `PageHeader`, `EmitterPageFrame`/`AppShell`,
  `NfseStateBadge`, `EmptyState`, `ScreenSkeleton`, tokens `pv-*`.
- `nfseApi()` — ainda necessário para `profiles.versions` e `notes.documents`.
- `RefreshCw` — ainda usado pelo botão Reemitir; `FileText` — ainda usado no empty de perfis.

### 6.3 Adicionar (mínimo)

1. No overview, um card de atalho "Central de notas" com `Link href="/central?clientId=…"`
   e outro "Gerenciar coletas NFS-e" com `Link href="/nfse/coletas?clientId=…"` — sem
   chamar hooks de coletas no painel.
2. Efeito de redirect legado quando `!emitter && view === 'coletas'` (§8.2).

> Resultado esperado: `painel/page.tsx` perde ~300 linhas e deixa de conter qualquer
> referência a `useNfseColetas*` ou `components/dfe/*`.

---

## 7. Estratégia de extração (sem copiar a branch)

1. **Mover, não duplicar.** Em um único commit, recortar o HTML da tabela
   (`painel/page.tsx:815-918`) para `components/fiscal/coletas-table.tsx`, o diálogo
   (`1210-1254`) para `coletas-preview-dialog.tsx` e os chips de filtro
   (`774-791`) para `coletas-filters.tsx`. O original é apagado no mesmo commit.
2. **Componentes presentacionais recebem callbacks**, não hooks:
   `onPreview`, `onDownloadXml`, `onDownloadPdf`, `onRemove?`, `onFilterChange`.
   Assim o mesmo JSX serve aos dois hosts sem ramificação de código.
3. **Capacidades por props, não por branch copiada:** `actions?: 'none' | 'manage'`.
   - Central passa `actions: 'none'` → não há botões Buscar/Importar/Remover/
     Regenerar; preview usa apenas `explorer.read` e exibe orientação para a rota
     NFS-e quando o PDF auxiliar está ausente.
   - NFS-e manage passa `actions: 'manage'` e injeta os handlers já existentes.
4. **Dados fora da UI:** `nfse-coletas-read-panel.tsx` e
   `nfse-coletas-manage-panel.tsx` são os únicos lugares que chamam hooks/API;
   `components/fiscal/**` permanece puro e testável.
5. **Abas DF-e não são extraídas:** `aba-nfe.tsx`, `aba-nfce.tsx`, `aba-cte.tsx` e
   `aba-mdfe.tsx` são importados diretamente pela Central. O `DfeDocumentsTable`
   continua com o botão "Ver" sem handler (gap conhecido, fora de escopo).
6. **Ordem de segurança:** primeiro criar os componentes e trocar o painel para usá-los
   (comportamento idêntico), só então criar `/central`. Nunca implementar a rota nova
   copiando o JSX antigo e deixando o original no painel.

---

## 8. Estado: compartilhado vs. isolado

| Estado | Dono | Compartilhado? | Regra |
|---|---|---|---|
| `clientId`, `tipo` | URL (`useSearchParam` + `setSearchParams`) | Sim, entre hosts via links | Fonte da verdade; `replace`; back/forward funciona |
| Lista de coletas NFS-e | React Query `['nfse','coletas',clientId]` | Sim (somente leitura na Central) | Mesma chave evita fetch duplo; invalidação NFS-e atualiza a Central |
| Filtro Todas/Entradas/Saídas | `coletas-filters.tsx` | Não | Local; reset ao trocar de cliente/tipo |
| NSU + flag `buscando` | `nfse-coletas-manage-panel.tsx` | Não | Permanece no módulo NFS-e |
| `previewColeta`, `previewData`, object URL | `coletas-preview-dialog.tsx` | Não | Limpos no `onOpenChange(false)`; nunca em cache global |
| `dfeSubview` → `tipo` | URL (`tipo`) | Sim (deep-link) | Substitui state local; validado com fallback `nfse` |
| Filtros/paginação das abas DF-e | Cada `aba-*.tsx` / `DfeDocumentsTable` | Não | Conforme `dfe-components.md` §4.2; `enabled` = aba ativa |
| Cache DF-e | `['dfe','documents',companyId,modelo]` | Isolado | `staleTime: 60s`, `keepPreviousData` (já implementado) |
| `EmitterShellContext` | `src/components/nfse/nfse-emitter-shell.tsx` | Não | Escopo exclusivo do emissor; Central não consome |
| Mutations NFS-e (`importar/buscar/remover`) | `nfse-coletas-manage-panel.tsx` | Não | Central não importa esses hooks |
| Mutations DF-e (`manifestar/sync`) | `dfe-queries.ts` | Isolado | Não chamadas por esta migração; se usadas, invalidam só `['dfe']` |

**Regra de ouro:** nenhum estado é levantado para `painel/page.tsx`. A Central e o
módulo NFS-e compartilham apenas (a) a URL, (b) a chave de cache de leitura e
(c) os componentes presentacionais neutros.

---

## 9. Wiring de rotas e navegação

### 9.1 `src/components/app-shell.tsx`

- Adicionar item na seção **Trabalho**:
  `{ href: '/central', label: 'Central de notas', icon: Inbox }`.
- Exibição: `nfseModuleEnabled === true` (o mesmo gate do item NFS-e); quando uma flag
  DF-e própria existir, trocar por `nfseEnabled || dfeEnabled`.
- `isActive()` já usa `startsWith`, então `/central` fica ativo em qualquer `?tipo=`.
- Nenhuma alteração em `PageTransition` ou nos marks de performance.

### 9.2 `src/components/nfse/nfse-emitter-shell.tsx`

- Renomear o item `view: 'coletas'` de "Central de notas" para **"Coletas NFS-e"** e
  fazer `hrefFor('coletas')` apontar para `/nfse/coletas?clientId=…&emitter=1&view=coletas`.
- Manter `coletas` em `ALL_EMITTER_VIEWS` como alias de compatibilidade; remover em
  release posterior, após os deep-links antigos rarefeitos.
- Na tela de manage, incluir botão "Abrir Central de notas" com
  `Link href="/central?clientId=…" target="_blank"` — a Central **não** herda o
  shell isolado do emissor.

### 9.3 `src/app/nfse/layout.tsx`

- `resolveEmitterState`: manter `view === 'coletas'` e acrescentar
  `path === '/nfse/coletas'` → `{ screen: 'coletas', navView: 'coletas' }`.
- Branch de render: `screen === 'coletas'` → `<NfseColetasPage />`
  (em vez de `<NfseEmpresaDashboardPage />`).
- Nenhuma mudança nas demais resoluções (`exportar`, `reemitir`, `nota-detalhe`).

### 9.4 Redirect legado (em `painel/page.tsx`)

- Quando `!emitter && view === 'coletas'`: montar destino com
  `buildCentralHref({ clientId, tipo: parseCentralTipo(subview) })` e
  `router.replace(destino)`; renderizar apenas `ScreenSkeleton` enquanto troca.
- `subview` fora do conjunto permitido (`nfse|nfe|nfce|cte|mdfe`) → `tipo: 'nfse'`.
- `subview` usado por `nota-detalhe|exportar|reemitir` **não** é redirecionado.
- Em modo emissor (`emitter=1`) não redirecionar: o layout entrega a rota de manage.

### 9.5 Electron / build

- `electron/main/index.ts::openNfseWindow` continua abrindo só `painel` e `emitir`;
  nenhuma alteração no preload, IPC ou `shared/contracts.ts`.
- `next.config.ts` usa `output: 'export'` + `trailingSlash`: a nova pasta
  `src/app/central/` gera `/central/index.html` automaticamente; usar `Link`/`router.replace`
  em vez de navegação nativa do main.
- Ao implementar, seguir `AGENTS.md`: consultar `node_modules/next/dist/docs/` antes
  de escrever qualquer código de rota nesta versão do Next.js.

---

## 10. Fases de migração segura

| Fase | Ação | Risco | Verificação |
|---|---|---|---|
| 0 | Aprovar este doc; atualizar `design/arch/dfe-components.md` §10 e `design/ux/dfe-central-tabs.md` §2 para o modelo `/central?tipo=` | Baixo | Review sem C1 aberto |
| 1 | Extrair `components/fiscal/**` e trocar `painel` para usá-los, **sem mudar comportamento** | Médio | E2E atual de coletas continua verde |
| 2 | Criar `lib/central/**` + `/central` read-only; nav do AppShell | Médio | `/central?clientId=…&tipo=nfse` lista; sem botões de escrita |
| 3 | Criar `/nfse/coletas` + `nfse-coletas-manage-panel`; ligar shell do emissor | Médio | Buscar/Importar/Remover/Regenerar funcionam como hoje |
| 4 | Remover aba `coletas` do painel; ativar redirect legado; trocar links | Alto | Deep-link antigo redireciona; emitter navega entre 9 menus |
| 5 | Atualizar docs, testes e limpar imports/estados mortos | Baixo | Lint, typecheck, build, E2E |

> A Fase 1 é intencionalmente "invisível": se ela falhar, ainda há uma única branch no
> painel e nada foi movido para a rota nova. A Fase 4 só começa após a Fase 3 verde.

---

## 11. Critérios de aceite

### 11.1 Funcionais

- [ ] `/central?clientId=cli-demo` abre a aba NFS-e com as mesmas colunas, filtros e badges de hoje.
- [ ] `/central?tipo=nfe|nfce|cte|mdfe` renderiza a aba DF-e correspondente e **não** dispara `nfse:coletas:buscar|import|remove|regenerarPdf`.
- [ ] Central não possui botões "Buscar no ADN", "Importar", "Remover" nem "Regenerar PDF"; prévia usa somente leitura.
- [ ] `/nfse/coletas?clientId=…` mantém Buscar/Importar/Remover/Regenerar e atualiza a lista da Central pelo cache compartilhado.
- [ ] `/nfse/painel?clientId=…&view=coletas&subview=nfe` redireciona para `/central?clientId=…&tipo=nfe`.
- [ ] Sem `clientId`, a Central mostra seletor de empresa; com `clientId` inválido, estado vazio com volta.
- [ ] `emitter=1` em `/central` é removido da URL; Central nunca renderiza sem `AppShell`.
- [ ] Nenhuma requisição DF-e ocorre com aba inativa (`enabled` = `tipo` ativo).

### 11.2 Isolamento e qualidade

- [ ] `grep` por `useNfseColetasImport|useNfseColetasBuscar|useNfseColetasRemove|regenerarPdf` em `src/components/central/**` e `src/lib/central/**` retorna vazio.
- [ ] Operações DF-e não invalidam `['nfse']`; operações NFS-e não invalidam `['dfe']`.
- [ ] Nenhuma branch `tab === 'coletas'` permanece em `painel/page.tsx`; nenhuma cópia da tabela fora de `components/fiscal/**`.
- [ ] Sem `pageerror` nos viewports 1440/1024/768/390 (mesmo padrão dos specs de UX).
- [ ] Barra de tipos com `role="tablist"`, `aria-controls`, roving `tabIndex` e ←/→/Home/End (corrige A1/A2 do review).
- [ ] Build estático (`output: export`) gera `/central/index.html` sem fallback de runtime.

### 11.3 Testes a atualizar/criar

- `tests/e2e/nfse-emissor-visual.spec.ts`: sequência do emissor troca "Central de notas" por "Coletas NFS-e" e valida link para `/central` (abre em nova aba).
- Novo `tests/e2e/central-de-notas.spec.ts`: default NFS-e, deep-link `tipo`, somente leitura, redirect legado, seletor de cliente, cache isolation.
- Unit de fronteira (regex/ESLint) conforme §11.2.
- Documentação: `docs/NFSE_PADRAO_ATUAL.md` §5 e tabela de arquivos; `design/ux/nfse-empresas-dashboard.md` §rotas internas.

---

## 12. Riscos e mitigações

| Risco | Mitigação |
|---|---|
| Duplicação acidental da branch de coletas | Fase 1 move e apaga no mesmo commit; §11.2 verifica grep |
| Emissor perde acesso às coletas | Rota `/nfse/coletas` pronta na Fase 3 antes de remover a aba na Fase 4 |
| Deep-links/bookmarks antigos quebram | Redirect legado em `painel` + manter `coletas` em `ALL_EMITTER_VIEWS` por uma release |
| Prévia sem PDF oficial tentaria regenerar (escrita) na Central | Central usa só `explorer.read`; quando ausente, orienta abrir o manage NFS-e |
| `emitter=1` vazando para `/central` e escondendo `AppShell` | Normalização explícita na entrada da rota + teste E2E |
| Duas navegações concorrentes (AppShell vs. emitter shell) | Central nunca consome `EmitterShellContext`; link do emissor abre nova aba |
| Flag NFS-e desligada esconde a Central | Gate explícito em `app-shell.tsx`; decisão registrada em §13 |

---

## 13. Decisões assumidas / em aberto

1. **Nome da rota:** `/central` (curto, neutro, não diz "NFS-e"). Alternativa
   `/central-de-notas` foi descartada por ser longa e vincular rótulo antigo.
2. **Destino da escrita:** `/nfse/coletas` dentro do módulo, para manter "NFS-e isolado".
   Se o produto decidir que busca/importação devem sumir da UI, apenas a Fase 3 é
   removida; a Central permanece idêntica.
3. **Gate do menu:** `nfseModuleEnabled` inicialmente (não existe flag `dfeModuleEnabled`).
   Revisar quando DF-e ganhar flag própria.
4. **`pageSize`/`staleTime`:** manter o já implementado (`staleTime: 60s` em
   `dfe-queries.ts`); a divergência 25/50/100 × 10/25/50 do review fica para o épico
   de paginação, não para esta migração estrutural.
5. **Role/permissões:** não há hook de role no codebase; `dfe-ux-critic.md` P1 continua
   aberto. Esta migração não inventa gating de role — apenas preserva o existente.

---

## 14. N/A justificados

- `art-bible`, `map-systems`, `asset-spec`: projeto não é jogo.
- `design-system`: DESIGN.md e tokens `pv-*` existentes são reaproveitados; nenhuma nova dependência.
- `localization`: textos pt-BR fixos, sem i18n neste módulo.
- `security-audit`: nenhum novo canal IPC, superfície de escrita ou dado sensível é introduzido na Central; a auditoria existente (`nfse.tomadas_buscadas`) permanece no módulo NFS-e.
