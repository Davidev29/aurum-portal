# UX Spec: Central de notas fiscais como item raiz (fora do módulo NFS-e)

> **Documento histórico.** Registra a proposta de 6 de dezembro de 2026. A rota
> `/central-notas-fiscais` foi criada, mas a aba NFS-e lê o acervo NFS-e (somente leitura)
> além do Banco DF-e; o modelo de dados proposto aqui não foi adotado. Consulte
> [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Status:** Proposta de reorganização — somente design/UX, **sem código**
**Data:** 06/dez/2026
**Complementa:** `design/ux/nfse-central-de-notas.md`, `design/ux/dfe-central-tabs.md`,
`design/arch/dfe-components.md`, `design/review/dfe-isolation-critic.md`
**Escopo:** mover a "Central de notas fiscais" da aba `coletas` de
`src/app/nfse/painel/page.tsx` para uma rota de primeiro nível
(`/central-notas-fiscais`) com item próprio na navegação principal.
**Natureza:** consulta, conferência e relatórios. **Sem emissão, importação,
sincronização, manifestação ou remoção nesta tela.**

---

## 1. Contexto e decisão central

Hoje a "Central de notas" vive dentro do painel da empresa emissora NFS-e
(`?view=coletas`). Nela convivem dois mundos:

- **NFS-e coletada** — vem de `nfse_collected_notes` (Banco NFS-e), via
  `useNfseColetas`/`nfseApi().coletas.*`, com PDF auxiliar regenerado por
  `nfseApi().coletas.regenerarPdf`.
- **Demais DF-e** — NF-e/NFC-e/CT-e/MDF-e vêm de `dfe_documents` (Banco DF-e),
  via `useDfeDocuments`/`dfeApi().documents.list`, renderizados por
  `src/components/dfe/aba-*.tsx`.

Isso produz três problemas: (1) a consulta de documentos fiscais depende da flag
do módulo de emissão NFS-e; (2) a tela mistura leitura com ações de escrita
(importar, buscar no ADN, remover); (3) os critic de isolamento
(`design/review/dfe-isolation-critic.md`, veredito **FAIL**) aponta que a
integração dentro do painel altera arquivos NFS-e e acopla o ciclo de vida DF-e
ao painel.

**Decisão proposta:** a Central passa a ser um **workspace de consulta de
primeiro nível do sistema**, com **uma única fonte de dados: o Banco DF-e**
(`dfe_documents`, exposto por `dfeApi().documents.list/get`). O Banco NFS-e
(`nfse_collected_notes`, `nfse_notes`) **não é lido nem escrito** pela Central.
O módulo NFS-e continua isolado e responsável apenas por emissão/fila/perfil/
tomadores/alíquotas.

> Esta proposta **supersede** `design/ux/dfe-central-tabs.md` §2 e §5 no ponto
> em que dizem que a aba externa `coletas` "não muda" e que a aba NFS-e fica
> "intocada": a aba é descomissionada e sua UI migrada para a rota raiz.

---

## 2. Princípios de isolamento (invioláveis nesta mudança)

1. **Nenhuma leitura de Banco NFS-e pela Central.** Proibido importar/ usar
   `useNfseColetas`, `useNfseDashboard`, `useNfseNotes`, `nfseApi()` ou
   `['nfse']` query keys em `src/app/central-notas-fiscais/**` e
   `src/components/dfe/**`.
2. **Nenhuma escrita de DF-e no Banco NFS-e e vice-versa.** `dfe_documents`
   é de propriedade do módulo DF-e; `nfse_collected_notes` é de propriedade do
   módulo NFS-e. Não há dual-write, não há join entre tabelas, não há adapter
   de leitura que consulte os dois bancos na mesma requisição.
3. **Namespace de UI e cache separados.** Componentes novos somente em
   `src/components/dfe/`; hooks somente em `src/lib/dfe-queries.ts` com chaves
   `['dfe', ...]`; nenhum `invalidateNfse`.
4. **Não reutilizar componentes de NFS-e.** Em especial, `NfseStateBadge` não
   deve ser importado pela Central — criar `dfe-status-badge.tsx` em
   `src/components/dfe/`. `PageHeader`, `Button`, `Badge`, `EmptyState`,
   `ScreenSkeleton`, `Alert`, `Dialog` e `filesApi().explorer` são compartilhados
   e podem ser reutilizados.
5. **A Central é read-only.** Nenhum botão dispacha `dfe:sync:run`,
   `dfe:documents:manifestar`, `nfse:coletas:*` ou write de arquivo. A única
   exceção de leitura de arquivo é `files:explorer:read/download` para prévia
   e download, que não altera o acervo.

---

## 3. Arquitetura de informação (IA)

### 3.1 Árvore proposta (trecho da navegação principal)

```
AurumBit
├── Operação
│   ├── Acessos                 /
│   ├── Clientes                /clients
│   ├── Obrigações              /obrigacoes
│   └── Certificados            /certificates
├── Trabalho
│   ├── Central de notas fiscais   /central-notas-fiscais   ← NOVO, fixo
│   ├── Assinatura digital         /assinaturas
│   ├── Sessões                    /sessions
│   ├── Arquivos                   /arquivos                (flag files)
│   └── NFS-e                      /nfse                    (flag nfse)
└── Sistema
    ├── Auditoria               /audit
    └── Configurações           /settings
```

### 3.2 Justificativa do posicionamento

- É um **item fixo da navegação** (não condicionado a `nfseModuleEnabled`),
  porque é uma capacidade de consulta do sistema, não um subproduto do módulo
  de emissão.
- Fica no topo de **Trabalho**, antes de Assinatura/Sessões/Arquivos/NFS-e: é o
  ponto de entrada para "ver o que chegou / conferir / exportar".
- Alternativas consideradas e rejeitadas:
  - **Novo grupo "Fiscal"** (Central + NFS-e): cria um grupo com dois itens e
    empurra NFS-e para fora de Trabalho, sem ganho de descoberta.
  - **Grupo "Operação"**: o item não é configuração de acesso/obligações; é
    trabalho diário de conferência.
  - **Dentro de NFS-e como submenu**: é exatamente o acoplamento que se quer
    remover (F1/F4 do critic).
- Rótulo: **"Central de notas fiscais"**. Evita a ambiguidade do rótulo antigo
  "Central de notas" (que parecia só NFS-e). Ícone sugerido: `Files`
  (lucide-react); não usar `Receipt` (já é NFS-e) nem `FolderOpen` (Arquivos).
- Breadcrumb: `AurumBit › Central de notas fiscais`, via `AppShell` — o item
  deve ser encontrado por `isActive()` em `app-shell.tsx` para marcar
  `aria-current="page"` e atualizar o label do breadcrumb.

### 3.3 Relação com o módulo NFS-e

| Antes | Depois |
|---|---|
| `?view=coletas` no painel NFS-e | rota raiz `/central-notas-fiscais` |
| Acesso exigia `nfseModuleEnabled` | Acesso independe de `nfseModuleEnabled`; depende de `dfeModuleEnabled` |
| Abas internas NFS-e/NF-e/NFC-e/CT-e/MDF-e na Central | Mesmas abas internas na rota raiz, agora com NFS-e vinda do Banco DF-e |
| Ações de importar/buscar no ADN/remover dentro da Central | Ações removidas da Central (ver §6) |
| "Saídas (emitidas)" (NFS-e emitida pelo sistema) no painel | Permanece no painel NFS-e; **não** entra na Central |

---

## 4. Rota e parâmetros

**Rota:** `/central-notas-fiscais` (nova página em `src/app/central-notas-fiscais/page.tsx`)

| Parâmetro | Valor | Finalidade |
|---|---|---|
| `clientId` | id do cliente (`/clients`) | Escopo da consulta; mapping para `companyId` apenas no adapter `dfeApi` |
| `tipo` | `nfse \| nfe \| nfce \| cte \| mdfe` | Aba interna ativa (default `nfse`) |
| `periodo` | `AAAA-MM,AAAA-MM` (opcional) | Deep-link de filtro de competência |
| `chave` | string (opcional) | Deep-link para localizar/abrir um documento |

Regras:

- Usar `clientId` na URL para consistência com `/clients/detail?clientId=` e
  `/nfse/painel?clientId=`; o mapeamento para `companyId` acontece somente na
  chamada `dfeApi().documents.list(companyId, modelo)`.
- A aba ativa é sincronizada com `tipo` via `setSearchParams(..., 'replace')`,
  padrão já usado em `useSearchParam`/`setSearchParams`.
- O parâmetro `emitter=1` é **ignorado/removido** nesta rota: a Central sempre
  renderiza dentro de `AppShell`, nunca de `EmitterPageFrame`. Se a URL chegar
  com `emitter=1`, redirecionar para a mesma rota sem o parâmetro ou exibir
  aviso "Abra a Central na janela principal".
- Deep-links antigos (`/nfse/painel?clientId=…&view=coletas&subview=nfe`) devem
  ser redirecionados para `/central-notas-fiscais?clientId=…&tipo=nfe` por uma
  regra temporária de compatibilidade (ver §7.4).

---

## 5. Estrutura da tela

```
┌────────────────────────────────────────────────────────────────────────┐
│ Central de notas fiscais · consulta e conferência                     │
│ {Nome da empresa} · {CNPJ mascarado}        [Trocar empresa] [Exportar]│
├────────────────────────────────────────────────────────────────────────┤
│ [NFS-e] [NF-e] [NFC-e] [CT-e] [MDF-e]        ← inner tablist (tipo=)   │
├────────────────────────────────────────────────────────────────────────┤
│ Período [__]→[__]  Busca [____]  Situação [Todas ▾]  [Limpar filtros]  │
│ Resumo: N documento(s) · E entrada(s) · S saída(s)                     │
├────────────────────────────────────────────────────────────────────────┤
│ Data │ Emitente │ Chave │ Direção │ Valor │ Situação │ Ações            │
│  …   │  …       │  …    │  …      │  …    │  …       │ Ver / XML / PDF  │
├────────────────────────────────────────────────────────────────────────┤
│ Fonte: acervo DF-e (dfe_documents). Arquivos em DEPARTAMENTOS/FISCAL/.  │
└────────────────────────────────────────────────────────────────────────┘
```

### 5.1 Cabeçalho

`PageHeader` com:

- `eyebrow`: "Consulta e conferência · documentos fiscais eletrônicos".
- `title`: "Central de notas fiscais".
- `description`: empresa selecionada + CNPJ mascarado + "acervo DF-e".
- `actions`: **Trocar empresa** (link `/clients?returnTo=/central-notas-fiscais`)
  e **Exportar resultados (CSV)** (gerado no renderer a partir das linhas
  filtradas; sem novo IPC, sem escrita no acervo).
- **Não há** botões "Nova emissão", "Reemitir", "Exportar lote", "Importar",
  "Buscar no ADN", "Sincronizar" ou "Remover".

### 5.2 Abas internas

`role="tablist"`, `aria-label="Tipo de documento fiscal"`, ordem:
NFS-e, NF-e, NFC-e, CT-e, MDF-e. Default `nfse`. Estado por aba (filtros,
ordenação, página, preview) é preservado ao alternar — persistido em query
params por aba ou mantido montado com visibility CSS; **não** desmontar
descartando estado (corrige F5 do critic). Dados só são buscados na aba ativa
(`enabled: isActive && Boolean(clientId)`).

### 5.3 Filtros e colunas

- Filtros comuns: período (competência), busca livre (chave/emitente/número,
  debounce 300 ms), situação, direção (entrada/saída/todas quando aplicável),
  ordenação por data (desc default) e "Limpar filtros".
- Filtros específicos por tipo seguem `design/ux/dfe-central-tabs.md` §4
  (manifestação em NF-e, consumidor em NFC-e, remetente/destinatário em CT-e,
  placa/Qtd CT-e em MDF-e).
- Colunas seguem `design/ux/dfe-central-tabs.md` §3, com uma diferença: a aba
  NFS-e agora lê `dfe_documents` e usa as colunas comuns do DF-e
  (`Data | Emitente | Chave | Direção | Valor | Situação | Ações`). Campos
  exclusivos do registro NFS-e antigo (`numero`, `pdfOrigem`, `origem`) só
  aparecem se o adaptador DF-e os expuser no resumo; não são inventados pela UI.
- Ações por linha: **Ver** (dialog de detalhe), **XML**, **PDF** — somente
  leitura. Sem "Manifestar", "Remover", "Encerrar" ou "Reemitir".
- Resumo no cabeçalho da aba: `N documento(s) · E entrada(s) · S saída(s)`.

### 5.4 Detalhe e prévia

Dialog Radix já existente (`Dialog`/`DialogContent`, `max-w-4xl`,
`max-h-[90vh]`): prévia de PDF em `iframe` via object URL ou XML em `<pre>`,
metadados em `dl/dt/dd`, e rodapé apenas com `XML`, `PDF` e `Fechar`.
Object URLs são revogados no `onOpenChange` (padrão atual de `visualizarColeta`).
A prévia usa exclusivamente `filesApi().explorer.read` — nunca
`nfseApi().coletas.regenerarPdf`.

---

## 6. Comportamento com módulos desativados

| Situação | Menu | Comportamento da rota |
|---|---|---|
| `dfeModuleEnabled === false` | Item **visível**, com estilo desabilitado, `aria-disabled="true"` e tooltip "Módulo DF-e desativado. Ative em Configurações → Módulos." | Tela "Módulo DF-e desativado" + CTA para `/settings`. Nenhuma chamada `dfe:*`; hooks com `enabled: false`. **Nunca** cai para dados NFS-e. |
| `nfseModuleEnabled === false` | Item NFS-e some (como hoje); **Central permanece normal** | Aba NFS-e continua listando documentos presentes no Banco DF-e. Nenhuma dependência da flag NFS-e. |
| `filesModuleEnabled === false` **ou** `filesRoot === null` | Item normal | Lista/filtros/exportação CSV funcionam; **Ver/XML/PDF** desabilitados com tooltip "Módulo de arquivos indisponível. Ative em Configurações → Arquivos e retenção." Padrão idêntico à rota `/arquivos`. |
| `api.dfe` ausente no preload (web dev) | Item normal | Estado "DF-e indisponível nesta janela", sem throw during render (corrige F10 do critic). |
| Cofre bloqueado (`FORBIDDEN` do `assertEnabled`) | Item normal | Estado "Cofre bloqueado — desbloqueie para consultar o acervo", sem loop de retry. |
| Handlers `dfe:*` retornam `UNAVAILABLE` | Item normal | `Alert variant="danger"` com mensagem do erro + "Tentar novamente". |

**Nota de lacuna:** `dfeModuleEnabled` existe em `DEFAULT_SETTINGS`/schema
(`shared/settings.ts`), mas hoje **não tem controle exposto na UI** (o switch
visível em `/nfse/integracao` é `nfseModuleEnabled`). Para que o CTA da tela
desativada seja útil, é necessário expor o flag em `Configurações → Módulos`
(fora do módulo NFS-e). Isso é acompanhamento desta proposta, não parte do UX
desta tela.

---

## 7. Migração da UI a partir do painel NFS-e

### 7.1 O que sai de `src/app/nfse/painel/page.tsx`

- Entrada `{ id: 'coletas', label: 'Central de notas' }` de `TABS`.
- Bloco de renderização `tab === 'coletas'` (inner tab bar, filtros
  Todas/Entradas/Saídas, NSU, tabela de coletas e abas `AbaNFe/AbaNFCe/
  AbaCTe/AbaMDFe` com seus `ErrorBoundary`).
- Estado associado à Central: `coletaFiltro`, `dfeSubview`, `previewColeta`,
  `previewData`, `previewUrl`, `buscando`, `nsuBusca`, `buscarNaSefin`,
  `importarColeta`, `visualizarColeta`, `baixarRelativo`, `removerTomada`.
- Controles de coleta da "Visão geral" (`Buscar tomadas no ADN`,
  `Importar nota tomada (Entradas)`, campo NSU) — são ações de escrita e
  pertencem ao fluxo de ingestão DF-e, não ao painel de emissão.
- `StatCard` "Central de notas" da visão geral, substituído por um card
  de leitura "Documentos no acervo DF-e" com link para a rota raiz.

> O painel NFS-e **mantém** `overview`, `notas`, `perfis`, `tomadores`,
> `relatorios`, `configuracoes` e toda a emissão/fila/exportação NFS-e
> inalteradas. A remoção acima é a única mudança permitida em arquivo NFS-e.

### 7.2 Onde a UI migrada passa a viver

| Responsabilidade | Novo local (todos fora de `nfse/`) |
|---|---|
| Página e composição | `src/app/central-notas-fiscais/page.tsx` |
| Barra de abas por tipo | `src/components/dfe/central-tipo-tabs.tsx` |
| Filtros | `src/components/dfe/central-filters.tsx` |
| Tabela/estados de lista | `src/components/dfe/dfe-documents-table.tsx` (refatorar para suportar resumo, direção, ações read-only) |
| Badge de situação | `src/components/dfe/dfe-status-badge.tsx` (substitui `NfseStateBadge` na Central) |
| Dialog de detalhe/prévia | `src/components/dfe/central-detail-dialog.tsx` |
| Seletor de empresa / vazio | `src/components/dfe/central-empty-state.tsx` |
| Hooks | somente `src/lib/dfe-queries.ts` (`useDfeDocuments`, `useDfeDocument`) |

Abas `aba-nfe.tsx`/`aba-nfce.tsx`/`aba-cte.tsx`/`aba-mdfe.tsx` tornam-se
wrappers finos da tabela compartilhada; a aba NFS-e da Central é um wrapper
equivalente com `modelo` definido pela convenção DF-e (ver §7.3). Nenhum novo
arquivo em `src/components/nfse/**`.

### 7.3 Fronteira de dados (ponto que exige decisão de backend)

A rota raiz lê **somente** `dfe_documents`. Hoje o parser DF-e mapeia modelos
`55/65/57/58/67` (`MODELO_TIPO` em `dfe-parser.ts`) — **NFS-e ainda não tem
representação canônica no Banco DF-e**. Para que a aba NFS-e da Central mostre
algo, é necessário escolher **uma** destas opções em ADR/épico separado (fora
deste doc de UX):

- **Recomendada:** estender o módulo DF-e com um modelo `NFS-e` (chave própria,
  parser/adapter dedicado) e fazer um **backfill único, auditado e idempotente**
  de `nfse_collected_notes` → `dfe_documents` (`companyId`, `chaveAcesso`,
  `modelo='NFS-e'`), sem apagar nem alterar as linhas NFS-e de origem. Rodapé
  da migração: origem = "migração única", não dual-write.
- **Alternativa:** não migrar nada; a aba NFS-e nasce vazia e passa a ser
  alimentada apenas por `dfe:sync:run`. Nesse caso o texto do estado vazio deve
  deixar claro que documentos NFS-e antigos continuam apenas no módulo NFS-e.

**Regra comum às duas:** a UI da Central nunca consulta `nfse_collected_notes`,
e o módulo NFS-e nunca escreve em `dfe_documents`. Se a opção recomendada for
adotada, o backfill é uma ferramenta de manutenção em `electron/main/dfe/`
com log de auditoria, executada explicitamente — não um efeito colateral de
renderização.

### 7.4 Deep links e descomissionamento

- Mapa de redirecionamento temporário: `view=coletas` → rota raiz;
  `subview=nfe|nfce|cte|mdfe` → `tipo=` equivalente; `subview=nfse` → `tipo=nfse`.
- Manter o redirecionamento por uma release e depois removê-lo junto com o
  bloco `coletas` do painel.
- Atualizar `design/ux/nfse-central-de-notas.md` e
  `design/ux/dfe-central-tabs.md` com um aviso de que a tela agora está na rota
  raiz; não apagar o histórico desses documentos.

---

## 8. Permissões e segurança

O projeto **não possui modelo de papéis de usuário** hoje. O gating real é:

1. **Flag de módulo** — `dfeModuleEnabled` checado no renderer (`useSettings`)
   e no main (`assertEnabled` em `dfe-handlers.ts`, que lança `UNAVAILABLE`).
2. **Cofre desbloqueado** — `assertEnabled` lança `FORBIDDEN` quando
   `isVaultUnlocked()` é falso.
3. **Escopo por cliente** — `companyId` é sempre o cliente selecionado; os
   repositórios DF-e filtram por `company_id`. Nunca listar DF-e globalmente.
4. **Flag de arquivos** — preview/download dependem de `filesModuleEnabled` e
   `filesRoot` válido (handlers `files:*` fail-closed).

Regras para esta tela:

| Ação | Permissão efetiva hoje |
|---|---|
| Abrir rota, listar, filtrar | Qualquer usuário com acesso ao app; `dfeModuleEnabled` + cofre desbloqueado + cliente selecionado |
| Prévia e download de XML/PDF | Mesmo acima + `filesModuleEnabled` + raiz validada |
| Exportar CSV | Mesmo que listar; arquivo gerado no renderer, sem novo canal IPC |
| Sync/importar/manifestar/remover | **Fora da Central**; permanecem nos fluxos DF-e/NFS-e próprios, com suas verificações atuais |

Se um modelo de papéis for introduzido depois, a matriz desejada é:
`viewer` → consulta/prévia/download/CSV; `operator` → sync/importação (fora da
Central); `admin` → manifestação/remoção/alteração de flags. **Não implementar
papéis nesta mudança.**

Auditoria: a Central não gera eventos de escrita. Leituras seguem o padrão
atual (sem log novo); downloads via `files:explorer` preservam a auditoria
existente do módulo de arquivos.

---

## 9. Estados vazios e de erro

Padrão `EmptyState` (ícone 6x6, título, descrição, ação) com `role="status"`
quando o resultado muda após filtro.

| Estado | Título | Descrição | Ação |
|---|---|---|---|
| Sem empresa selecionada | "Selecione uma empresa" | "A Central consulta o acervo de uma empresa por vez." | "Escolher empresa" → `/clients?returnTo=/central-notas-fiscais` |
| Módulo DF-e desativado | "Módulo DF-e desativado" | "A consulta ao acervo está desligada nas configurações." | "Abrir Configurações" → `/settings` |
| Cofre bloqueado | "Cofre bloqueado" | "Desbloqueie o cofre para consultar documentos fiscais." | Botão de desbloqueio existente |
| Sem documentos do tipo | "Nenhuma {NFS-e/NF-e/NFC-e/CT-e/MDF-e} na central" | "Nenhum documento deste tipo no acervo DF-e de {empresa}. A importação/sincronização é feita fora desta tela." | "Ver empresas" / link para a área de ingestão DF-e (quando existir) |
| Documentos existem, filtro vazio | "Nenhuma {tipo} neste filtro" | "Ajuste os filtros ou limpe-os para ver todos os documentos." | "Limpar filtros" |
| Arquivos indisponíveis | "Prévia indisponível" (inline na linha/dialog) | "Módulo de arquivos desativado ou diretório não validado." | Link → Configurações → Arquivos |
| Erro de query | `Alert variant="danger"` | Mensagem do main (`errorMessage`) | "Tentar novamente" (`refetch`) |
| Carregando | `ScreenSkeleton variant="table"` | — | — |

Regras de erro por aba: cada aba tem seu próprio `ErrorBoundary` com fallback e
retry local; uma falha em NF-e não derruba a tela nem invalida o cache das
outras (F7 do critic). Invalidação de mutações DF-e, quando existirem fora da
Central, atinge apenas `['dfe','documents',companyId,modelo]` — nunca `['dfe']`
root e nunca `['nfse']` (F8).

---

## 10. Acessibilidade e responsividade

- Inner tabs: `role="tablist"`/`role="tab"`, `aria-selected`, navegação por
  ←/→ e Home/End, foco visível, alvos ≥ 44 px.
- Item do menu com `aria-label`, `title` e `aria-current="page"` quando ativo;
  estado desabilitado usa `aria-disabled` (não `disabled` em `<a>`).
- Filtros como `button` com `aria-pressed` (padrão da Central atual).
- Tabela com `caption` descritivo ("Documentos fiscais de {empresa} · {tipo}") e
  `scope="col"` nos `th`; scroll horizontal controlado em 390 px.
- Badges sempre com texto, nunca só cor; tooltips com `relativePath`.
- Object URLs revogados ao fechar o dialog; `prefers-reduced-motion` desliga
  transições de aba/chip.
- Sem `pageerror` nos viewports 1440/1024/768/390; sem skeleton novo a cada
  troca de aba (o `PageTransition` do `AppShell` já rearma a animação sem
  remontar o DOM).

---

## 11. Critérios de aceite (para a implementação futura)

- [ ] Item "Central de notas fiscais" aparece em Trabalho, fixo, antes de
      Arquivos/NFS-e, com breadcrumb e `aria-current` corretos.
- [ ] Rota `/central-notas-fiscais` acessível com `AppShell`, sem
      `EmitterPageFrame`, ignorando `emitter=1`.
- [ ] `nfseModuleEnabled = false` não afeta a Central; `dfeModuleEnabled =
      false` exibe estado desativado e não dispara chamadas `dfe:*`.
- [ ] Nenhuma importação de `src/lib/nfse-*`, `src/components/nfse/*` ou
      `['nfse']` em arquivos da Central (verificado por teste estático).
- [ ] Todos os documentos listados vêm de `dfeApi().documents.list`; cache
      `['nfse']` permanece inalterado após navegar/filtrar/exportar.
- [ ] Abas por tipo preservam filtros/paginação/preview ao alternar, e só
      buscam dados quando ativas.
- [ ] Ações de escrita ausentes: não há Importar, Buscar no ADN, Sync,
      Manifestar, Remover, Reemitir ou Nova emissão na tela.
- [ ] Estados vazios contextuais por tipo e por filtro, conforme §9.
- [ ] Prévia/download usam somente `filesApi().explorer`; desabilitados quando
      arquivos desativados.
- [ ] Deep-link antigo `view=coletas&subview=…` redireciona para a rota raiz.
- [ ] Sem `pageerror` em 1440/1024/768/390; zero novas dependências.

---

## 12. Decisões em aberto (owner / ADR separado)

1. **Representação de NFS-e no Banco DF-e** (§7.3): backfill único vs. aba NFS-e
   vazia até o sync DF-e. Recomenda-se backfill auditado.
2. **Onde vivem as ações de escrita DF-e** (sync/importação/manifestação/
   remoção): hoje não há uma tela "Operações DF-e" fora do painel NFS-e. A
   Central read-only pressupõe essa superfície; criar é épico separado.
3. **Expor `dfeModuleEnabled` em Configurações → Módulos** para tornar o CTA do
   estado desativado acionável.
4. **Exportação CSV**: gerar no renderer a partir das linhas visíveis (proposto)
   vs. endpoint `dfe:export` no main (mais auditável, porém novo canal).

---

## 13. Fora de escopo

- Implementação de handlers/IPC novos; alterações em `nfse_collected_notes`.
- Backfill de dados (mencionado como opção, decidido em ADR próprio).
- Episódios de manifestação, sincronização SEFAZ/ADN e geração de XML DF-e.
- Exposição de papéis de usuário.
- Alterações visuais/emissivas no módulo NFS-e além da remoção da aba
  `coletas` e de seus controles de coleta (§7.1).

## 14. N/A justificados

- `art-bible`, `map-systems`, `asset-spec`: projeto não é jogo.
- `design-system`: reutiliza `DESIGN.md` e tokens `pv-*`; nenhuma nova
  dependência.
- `localization`: textos pt-BR fixos, sem i18n neste módulo.
