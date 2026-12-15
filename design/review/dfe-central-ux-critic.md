# UX Critic Review — mover "Central de notas" para o menu raiz

> **Documento histórico.** Registra a revisão de 6 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md)
> e [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Revisor:** UX Critic (subagente)
**Data:** 06/dez/2026
**Tipo:** revisão de design/UX — **sem código**
**Veredito:** **NEEDS REVISION** (bloqueante para implementação)

**Documentos revisados (baseline):**
- `design/ux/nfse-central-de-notas.md` (spec atual da Central)
- `design/ux/dfe-central-tabs.md` (extensão DF-e dentro da Central)
- `design/arch/dfe-components.md` (integração no painel)
- `design/review/dfe-ux-critic.md`, `design/review/dfe-isolation-critic.md` (críticas anteriores)
- `docs/NFSE_PADRAO_ATUAL.md` §5, `docs/comunicacao/UX_PROPOSTA.md` §1–2 (padrão de flag/nav)
- `design/accessibility-requirements.md`

**Referências de código consultadas:**
- `src/components/app-shell.tsx` (nav raiz, breadcrumb, flags, bypass `emitter`)
- `src/components/nfse/nfse-emitter-shell.tsx` (nav do emissor)
- `src/app/nfse/painel/page.tsx` (aba `coletas`, inner tabs, empty states)
- `src/lib/hooks.ts` (`setSearchParams`, `useIsEmitter`, `useSearchParam`)
- `tests/e2e/nfse-emissor-visual.spec.ts`

---

## 0. Escopo e premissas da revisão

Não existe spec escrito para a mudança "Central de notas → menu raiz". Esta crítica
avalia a **intenção** de promover a Central a item de primeiro nível do `AppShell`
(com rota própria), preservando as superfícies atuais até decisão em contrário.
Premissas explícitas (se alguma for falsa, os achados abaixo mudam):

1. "Menu raiz" = item em `navigation` de `src/components/app-shell.tsx`, ao lado de
   NFS-e / Arquivos, com rota própria (ex.: `/central`), renderizado dentro de
   `<AppShell>`.
2. As superfícies atuais — aba `coletas` em `/nfse/painel?view=coletas` e item
   `coletas` na janela isolada do emissor (`?emitter=1`) — **continuam existindo**
   até que se decida qual é a canônica.
3. A Central passa a abrigar também as abas DF-e (NF-e/NFC-e/CT-e/MDF-e) descritas
   em `design/ux/dfe-central-tabs.md`.

**Nota:** a crítica não avalia a implementação de DF-e já presente no working tree;
avalia apenas os riscos de UX da **movimentação** da Central para a raiz.

---

## 1. Resumo

A promoção é desejável — hoje a Central exige três passos (entrar em NFS-e → escolher
empresa → abrir a aba `coletas`) e é invisível na janela principal até o usuário
conhecer o módulo. Porém, **a mudança não pode ser apenas "adicionar um item de
menu"**: a Central é intrinsicamente **escopada por `clientId`**, e o `AppShell`
não tem mecanismo de seleção de empresa. Sem um contrato de contexto, o novo item
leva ao estado "Empresa não informada" (`page.tsx:446-467`), cujos CTAs
(`Buscar no ADN` / `Importar`) dependem justamente do `clientId` que não existe.
Somam-se a isso duplicidade de três superfícies com o mesmo rótulo, sobrecarga do
query param `subview`, ausência de fonte real de permissão e regras de flag ainda
não decididas para DF-e.

---

## 2. Achados — Descoberta (discoverability)

| # | Achado | Severidade | Onde |
|---|---|---|---|
| D1 | **Perda de contexto do cliente.** A Central é hoje por empresa (`clientId`); a rota raiz não herda esse parâmetro. Sem seletor de empresa, o destino é o empty state "Empresa não informada" — não os documentos. Definir se a rota raiz é (a) por empresa com picker obrigatório ou (b) acervo global com agrupamento por empresa. | **Bloqueante** | `page.tsx:446-467`, `app-shell.tsx:29-56` |
| D2 | **Três superfícies com o mesmo rótulo** sem hierarquia: aba `coletas` no painel, item `coletas` no emissor isolado e novo item raiz. Usuário não sabe qual é canônica; o breadcrumb do AppShell mostrará "Central de notas" em duas delas. Decidir canônica e transformar as outras em links explícitos ("Abrir na janela principal" / "Abrir no emissor"). | **Bloqueante** | `page.tsx:145`, `nfse-emitter-shell.tsx:119` |
| D3 | **StatCard "Central de notas" da Visão geral não é link** (`div` com valor/hint). Hoje já é um beco sem saída; com menu raiz, deve virar link para a rota canônica com `clientId`,否则 a descoberta a partir do dashboard permanece quebrada. | Alta | `page.tsx:572-576` |
| D4 | **Posição e ícone no rail.** Não foi decidida a seção (`Trabalho` ao lado de NFS-e? `Operação`?) nem o ícone. `Inbox` (Central) vs `Receipt` (NFS-e) vs `FolderOpen` (Arquivos) precisam ser distinguíveis em 76 px, com `aria-label`/`title`. | Média | `app-shell.tsx:29-59,193-230` |
| D5 | **Janela do emissor não pode ver o menu raiz**: `AppShell` devolve `children` quando `?emitter=1` (`app-shell.tsx:142-146`). Promover a Central à raiz não a torna disponível no emissor; a paridade (item local + ação "abrir na janela principal") precisa ser especificada. | Alta | `app-shell.tsx:142-146`, `nfse-emitter-shell.tsx:164-166` |

**Required changes (descoberta):**
- Escrever seção "Superfície canônica" no spec: uma rota raiz, com `.from=painel|emissor` apenas como origem do link; aba/emissor viram atalhos rotulados.
- Definir o contrato de contexto: se picker obrigatório, especificar o componente, o estado vazio "Nenhuma empresa com documentos" e o `clientId` na URL; se escopo global, especificar agrupamento e paginação por empresa. **Nunca** renderizar a tela de "Empresa não informada" como destino do item do menu.
- Transformar o StatCard da Visão geral em link para a rota canônica com `clientId`.
- Especificar seção/ícone/`aria-label` do item e a paridade no emissor (link que abre a janela principal via IPC, com fallback web).

---

## 3. Achados — Deep links

| # | Achado | Severidade | Onde |
|---|---|---|---|
| L1 | **Contrato antigo quebrado.** Bookmarks/fluxos existentes usam `/nfse/painel?clientId=…&view=coletas` (e `subview=nota-detalhe|exportar|reemitir`). A rota raiz precisa de redirecionamento cliente-side que **preserve** `clientId`, `subview`, `nsu` e filtros — ou esses links passam a abrir a Visão geral (fallback de `viewParam` em `page.tsx:181-186`). | **Bloqueante** | `page.tsx:180-189`, `nfse-emitter-shell.tsx:89-102` |
| L2 | **`subview` já é sobrecarregado.** Hoje vale `nota-detalhe`, `exportar`, `reemitir`; `dfe-central-tabs.md` §2 propõe `subview=nfe|nfce|cte|mdfe`. Sem namespace e validação, um link antigo `subview=exportar` pode abrir aba inválida (ou vice-versa). Usar `?tipo=` (ou `?view=`) na rota raiz, validar contra conjunto permitido com fallback `nfse`. | **Bloqueante** | `dfe-ux-critic.md` C4, `dfe-central-tabs.md` §2 |
| L3 | **Deep link sem `clientId` → dead end** (ver D1). Definir explicitamente: link inválido/ausente abre picker; link com cliente inexistente abre empty state legível ("Empresa não encontrada") com volta para lista. | Alta | `page.tsx:446-467` |
| L4 | **Subtelas (`nota-detalhe`, `reemitir`, `exportar`) ficam em rotas `/nfse/*`** e carregam `emitterQuery`. A partir da rota raiz elas precisam de `returnTo=/central?...` para voltar ao tipo/filtro/cliente de origem; caso contrário o "Voltar" leva ao painel NFS-e genérico. | Alta | `page.tsx:696,703,547`, `nfse-emitter-shell.tsx:274-288` |
| L5 | **Histórico inconsistente.** `setSearchParams` usa `replace` por padrão (`hooks.ts:74-102`) e `selectTab`/`selectEmitterView` também; `next/link` da rota raiz usa `push`. Definir: troca de aba/filtro = `replace` (sem ruído no Back); troca de superfície/rota = `push`. | Média | `hooks.ts:74-102`, `page.tsx:187-189` |

**Required changes (deep links):**
- Publicar a tabela de contrato de URL: `/central?clientId=…&tipo=nfse|nfe|nfce|cte|mdfe&nsu=…`, parâmetros de filtro/paginação, `returnTo` para subtelas e regra de fallback.
- Adicionar redirecionamento dos links antigos `?view=coletas` para a rota canônica, sem perder `clientId`/`subview` (mapear `subview` legado para `tipo` ou `returnTo`).
- Validar `tipo` e `clientId` na entrada; nunca confiar no query param para autorização (ver P3).

---

## 4. Achados — Navegação de volta (back navigation)

| # | Achado | Severidade | Onde |
|---|---|---|---|
| N1 | **Breadcrumb do AppShell deriva da nav** (`current = allItems.find(isActive(pathname, href))`). Se a rota raiz não for adicionada a `navigation`, o breadcrumb cai em "Painel" e nenhum item fica com `aria-current="page"` — perda de orientação. | Alta | `app-shell.tsx:139-142,244-255` |
| N2 | **Estado não sobrevive à ida e volta.** `dfeSubview` é estado local inicializado em `'nfse'` (`page.tsx:168-170`) e não sincronizado com a URL; filtros/página também são locais. Sair pela nova rota e voltar reabre a aba default. Precisa de URL/persistência por aba (ver `dfe-isolation-critic.md` F5). | Alta | `page.tsx:168-170`, `dfe-isolation-critic.md:96-109` |
| N3 | **Botão "Voltar" das subtelas** (`Empresas`, `nota-detalhe`, `reemitir`, `exportar`) aponta para contextos NFS-e, não para a Central. Com a rota raiz, cada uma precisa de "Voltar à Central" com `clientId` + `tipo` + filtros. | Alta | `page.tsx:500-505,696,703` |
| N4 | **Back do navegador × `replace`.** Como a troca de abas usa `replace`, o Back da rota raiz salta direto para a página anterior; isso é aceitável, mas deve estar documentado para não ser interpretado como "Back não funciona". | Baixa | `hooks.ts:74-102` |
| N5 | **Emissor isolado**: "Fechar janela" volta para `/nfse` (`nfse-emitter-shell.tsx:311-319`), não para a Central. Se a Central foi aberta no emissor, o destino de "Fechar" precisa ser a origem registrada. | Média | `nfse-emitter-shell.tsx:311-319` |

**Required changes (back navigation):**
- Adicionar item raiz à `navigation` (garante breadcrumb + `aria-current`).
- Persistir `tipo`/filtros/página na URL (ou `localStorage` escopado por aba) e restaurar ao voltar.
- Padronizar `returnTo` em todas as subtelas alcançáveis a partir da Central.
- Documentar a semântica Back/`replace` e ajustar "Fechar janela" do emissor.

---

## 5. Achados — Estados vazios

| # | Achado | Severidade | Onde |
|---|---|---|---|
| E1 | A mudança adiciona um **quarto** estado vazio: "sem empresa selecionada / empresa não encontrada" na raiz. Hoje o texto é "Empresa não informada" com CTA "Voltar" para `/nfse` — inadequado como destino de menu; o CTA deve ser "Selecionar empresa". | Alta | `page.tsx:446-467` |
| E2 | **CTAs dos estados vazios dependem de `clientId`.** `Buscar no ADN` e `Importar` chamam `buscarNaSefin()`/`importarColeta()` com `clientId`; em escopo global devem ser substituídos por "Selecionar empresa" ou desabilitados com explicação. Nunca disparar ação sem cliente. | **Bloqueante** | `page.tsx:743-766`, `dfe-central-tabs.md` §5 |
| E3 | **Distinção acervo vazio × filtro vazio** deve ser preservada para cada tipo (textos já especificados em `dfe-central-tabs.md` §5), agora também no contexto global ("Nenhuma nota de todas as empresas" ≠ "Nenhuma nota neste filtro"). | Alta | `dfe-central-tabs.md:175-199` |
| E4 | **Anúncio para leitor de tela**: estados vazios precisam de `role="status"`/`aria-live="polite"` quando a lista muda após filtro; o spec pede, mas o padrão atual de `Button`-chips não garante (ver `dfe-ux-critic.md` A5). | Média | `dfe-central-tabs.md:351-352`, `design/accessibility-requirements.md:56` |
| E5 | **Loading**: a rota raiz precisa de `ScreenSkeleton variant="table"` enquanto `clientId`/`tipo` resolvem; cache quente deve vencer skeleton (padrão `pv-page-transition`, sem novo skeleton na troca de rota). | Média | `quick-specs/skeleton-carregamento-menus-2026-11-28.md:54-62` |

**Required changes (estados vazios):**
- Matriz de 4 estados na spec: (1) sem empresa/escopo, (2) sem documentos do tipo, (3) filtro sem resultado, (4) módulo desligado/indisponível — cada um com título, descrição, CTA e regra de `aria-live`.
- CTAs de busca/importação só aparecem com `clientId` válido e módulo habilitado.

---

## 6. Achados — Permissões

| # | Achado | Severidade | Onde |
|---|---|---|---|
| P1 | **Não existe hook de role/permissão no codebase** (apenas `useIsEmitter`). A spec DF-e já foi criticada por referenciar `viewer/operator/admin` inexistente (`dfe-ux-critic.md` P1). Promover a Central à raiz **amplia** a superfície, mas não pode inventar gating: usar sessão/flags existentes ou especificar o hook antes. | **Bloqueante** | `dfe-ux-critic.md:100-103`, `src/lib/hooks.ts:116-118` |
| P2 | **Seleção de qualquer empresa na raiz exige revalidação no Main.** Hoje `clientId` vem do card do painel do módulo; na rota raiz ele vira parâmetro de URL. O IPC deve verificar vínculo do usuário/sessão ao cliente antes de listar/importar/manifestar — nunca confiar no renderer. | **Bloqueante** | `page.tsx:155-159`, `docs/relatorio-auditoria-nfse-2026-12-02.md:65` |
| P3 | **Matriz de ações por permissão** (visualizar / importar / buscar ADN / manifestar / encerrar-cancelar / remover) × certificado A1 × módulo habilitado precisa valer **independentemente da porta de entrada** (raiz, painel ou emissor). Sem isso, a rota nova vira bypass. | Alta | `dfe-central-tabs.md:301-321` |
| P4 | **Cofre bloqueado**: ações que leem/escrevem arquivo retornam `UNAVAILABLE`/`FORBIDDEN`. A raiz deve traduzir para mensagem legível + CTA "Desbloquear cofre", sem stack trace. | Média | `docs/SECURITY.md:157`, `design/accessibility-requirements.md:42-44` |
| P5 | **Modo emissor**: deep link `/central?emitter=1` deve ser fail-closed no frame do emissor (convenção `emitter-page-frame.tsx`), não renderizar `AppShell` pela metade. | Média | `src/components/nfse/emitter-page-frame.tsx:10` |

**Required changes (permissões):**
- Definir a fonte real de autorização (hook + contrato IPC) antes de especificar qualquer gating de menu; reutilizar `useIsEmitter` apenas para modo de janela.
- Adicionar matriz de ações × papel × A1 × módulo e exigir revalidação no Main para todo `clientId` recebido da rota raiz.
- Especificar tradução de `UNAVAILABLE`/`FORBIDDEN` e comportamento fail-closed em `?emitter=1`.

---

## 7. Achados — Estados de módulo desabilitado

| # | Achado | Severidade | Onde |
|---|---|---|---|
| M1 | **Qual flag gateia a Central?** Hoje `nfseNavItem` depende de `settings?.nfseModuleEnabled` (`app-shell.tsx:127-137`). Se a Central agora contém DF-e, gateá-la apenas pela flag NFS-e é semanticamente errado; se houver flag própria (`centralModuleEnabled`/`dfeModuleEnabled`), precisam ser definidos default, switch em Configurações e efeito nas três superfícies. | **Bloqueante** | `app-shell.tsx:126-137`, `shared/settings.ts:65` |
| M2 | **Regra de ouro da flag desligada** (precedente de Comunicação): com flag off, item some, rota não monta hooks/subscriptions/IPC e deep link mostra **uma** tela "Central desligada" + "Ativar em Configurações". A spec nova não define isso. | Alta | `docs/comunicacao/UX_PROPOSTA.md:20-31` |
| M3 | **Abas por tipo desabilitadas devem continuar visíveis** com tooltip "Módulo não habilitado para este cliente" + badge `outline` "Indisponível", sem disparar fetch (`dfe-central-tabs.md` §9). Na raiz, com vários clientes, definir o que acontece quando **todos** os tipos estão indisponíveis para o cliente escolhido. | Alta | `dfe-central-tabs.md:316-321`, `dfe-ux-critic.md:104,111` |
| M4 | **`api.dfe` ausente no preload** faz `dfeApi()` lançar (`dfe-isolation-critic.md` F10). Na rota raiz isso não pode virar tela em branco: cada aba precisa de error boundary local + estado desabilitado. | Alta | `dfe-isolation-critic.md:159-168`, `src/components/error-boundary.tsx` |
| M5 | **Habilitação pendente por cliente** já é sinalizada no painel (`Badge "Habilitação pendente"`, `page.tsx:557-559`). Na visão global, a distinção "módulo do sistema desligado" × "cliente sem habilitação" precisa de texto distinto. | Média | `page.tsx:557-559` |

**Required changes (módulo desabilitado):**
- Decidir e documentar a flag única (ou flags) que gateia a Central, o default e o switch em Configurações.
- Especificar tela de deep-link com flag off sem nenhum fetch/assinatura, seguindo o molde `UX_PROPOSTA.md` §1.
- Manter abas desabilitadas visíveis, com `aria-disabled`/tooltip, e error boundary por aba; nunca esconder por falta de módulo.

---

## 8. Achados — Consistência com AppShell

| # | Achado | Severidade | Onde |
|---|---|---|---|
| A1 | A rota raiz deve usar `<AppShell>` (skip link, `<main id="app-content" tabIndex={-1}>`, breadcrumb, `pv-page-transition`) e **não** remontar o shell na troca de rota. Definir `fullHeight`: a Central tem tabela com scroll próprio → provavelmente `fullHeight` (como Arquivos/Assinaturas), mas isso muda o padrão do painel NFS-e; decidir e testar. | Alta | `app-shell.tsx:148-155,238-292`, `quick-specs/skeleton-carregamento-menus-2026-11-28.md` |
| A2 | **`PageHeader`** com eyebrow/title/description/icon/actions deve seguir o padrão, com título exato **"Central de notas"** (minúscula em "notas", conforme spec) e descrição "documentos fiscais coletados (ADN/importação)". Evitar "Central de Notas" no novo item de menu. | Média | `page.tsx:488-515`, `nfse-central-de-notas.md:70-83` |
| A3 | **Item de nav** deve seguir o molde `filesNavItem`/`nfseNavItem`: `href`, `label`, `icon`, inclusão condicional em `sections`, `title`, `aria-label`, `aria-current`, `pv-nav-link` e instrumentação `navMark/navMeasure` intacta. Badge de contagem, se houver, segue o padrão de sessões (texto no desktop, bolinha `aria-hidden` no rail). | Média | `app-shell.tsx:55-59,128-139,193-230` |
| A4 | **Duas arquiteturas de shell** convivem: AppShell (main) e NfseEmitterShell (janela isolada). A spec da mudança precisa de uma matriz "superfície × rota × shell × flag", hoje ausente. | Alta | `app-shell.tsx:142-146`, `nfse-emitter-shell.tsx:163-166` |
| A5 | **Acessibilidade transversal**: alvos ≥ 44 px (`min-h-11`) nas ações da Central, `aria-pressed` nos chips, `aria-controls`/roving `tabIndex` se a inner tab bar migrar junto, `prefers-reduced-motion` no crossfade/skeleton — pendências já listadas em `dfe-ux-critic.md` §2 e **não resolvidas** pela mudança de menu. | Alta | `design/accessibility-requirements.md:30-35`, `dfe-ux-critic.md:38-55` |

**Required changes (AppShell):**
- Matriz superfície × rota × shell × flag na spec; declarar `fullHeight` e justificar.
- Usar `PageHeader`/tokens/`pv-*` existentes e rótulo "Central de notas" em menu, breadcrumb e header.
- Revalidar a11y (44 px, `aria-pressed`, `aria-live`, teclado nas tabs, reduced-motion) após a mudança — o menu novo não substitui essas correções.

---

## 9. Veredito e required changes consolidado

**Veredito: NEEDS REVISION.** A movimentação melhora a descoberta, mas o spec
atual não define contexto de cliente, rota canônica, contrato de URL, flag de gating
nem fonte de permissão. Implementar como "só um item de menu" gera dead ends e
bypass de permissões.

Mudanças obrigatórias antes de aprovar (ordem de prioridade):

1. **[Bloqueante]** Escrever o spec da mudança com **superfície canônica** e matriz
   superfície × rota × shell × flag; decidir o destino das superfícies atuais
   (aba `coletas`, item do emissor) — D1/D2/A4.
2. **[Bloqueante]** Definir o **contrato de contexto**: picker/escopo global,
   `clientId` na URL e empty state adequado; nenhum item de menu pode levar a
   "Empresa não informada" — D1/E1/L3.
3. **[Bloqueante]** Definir a **flag de gating** da Central (NFS-e vs. própria),
   default, switch e tela de deep-link desligado sem fetch — M1/M2.
4. **[Bloqueante]** Definir a **fonte real de permissão** e revalidação no Main de
   todo `clientId` vindo da URL; matriz de ações × papel × A1 × módulo — P1/P2/P3.
5. **[Bloqueante]** Publicar o **contrato de deep links** e o redirecionamento dos
   links antigos `?view=coletas`; trocar `subview` por `tipo` validado, com
   `returnTo` nas subtelas — L1/L2/L4.
6. **[Alta]** Persistir tipo/filtros/página na URL para que Voltar/Back restaure
   estado; adicionar item à nav para breadcrumb/`aria-current`; padronizar
   `returnTo` e "Fechar janela" do emissor — N1/N2/N3/N5.
7. **[Alta]** Matriz de 4 estados vazios com CTAs válidos e `aria-live`; abas
   desabilitadas visíveis + error boundary por aba — E1–E4, M3/M4.
8. **[Alta]** Declarar `fullHeight`, usar `PageHeader`/tokens, manter
   `pv-page-transition` sem remount e rótulo exato "Central de notas" — A1–A3.
9. **[Alta]** Revalidar a11y pendente da crítica anterior (44 px, `aria-pressed`,
   teclado, reduced-motion) após a mudança — A5.
10. **[Média]** Transformar o StatCard da Visão geral em link; especificar ícone e
    paridade no emissor — D3/D4/D5.

---

## 10. Critérios de aceite para a spec revisada

- [ ] Rota raiz abre com `clientId` válido **ou** picker; nunca com "Empresa não informada".
- [ ] Links antigos `?view=coletas` preservam `clientId`/`subview` e abrem a rota canônica.
- [ ] `?tipo=` inválido cai em `nfse`; `subview` legado não colide com abas DF-e.
- [ ] Voltar de `nota-detalhe`/`reemitir`/`exportar` retorna a `clientId` + `tipo` + filtros.
- [ ] Breadcrumb mostra "Central de notas" e item raiz tem `aria-current="page"`.
- [ ] Alternar abas/filtros usa `replace` (sem ruído no Back); troca de rota usa `push`.
- [ ] Quatro estados vazios distintos, com CTAs que não disparam sem `clientId`.
- [ ] Flag off: item ausente, zero fetch/IPC, tela única "Central desligada" + Configurações.
- [ ] Abas de módulo desabilitado visíveis, `aria-disabled`, tooltip; `api.dfe` ausente não quebra a página.
- [ ] Toda ação sensível revalidada no Main; `UNAVAILABLE`/`FORBIDDEN` viram mensagem legível + CTA.
- [ ] Emissor (`?emitter=1`) não renderiza `AppShell`; "Fechar janela" volta à origem.
- [ ] Alvos ≥ 44 px, `aria-pressed`, `aria-live`, teclado nas abas, reduced-motion em 1440/1024/768/390.
- [ ] Sem `pageerror` e sem remount do shell na navegação entre menus.

---

*Revisão de UX apenas. Nenhuma alteração de código foi feita ou proposta neste documento.*
