# UX Critic Review — DF-e Central (abas + status badges)

> **Documento histórico.** Registra a revisão de 6 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../../knowledge/modulo-dfe.md)
> para o presente.

**Revisor:** UX Critic (subagente)
**Data:** 06/dez/2026
**Documentos revisados:**
- `design/ux/dfe-central-tabs.md`
- `design/ux/dfe-status-badges.md`

**Referências cruzadas:**
- `design/ux/nfse-central-de-notas.md`
- `design/ux/nfse-empresas-dashboard.md`
- `design/arch/dfe-components.md`
- `design/accessibility-requirements.md`
- `src/app/nfse/painel/page.tsx`
- `src/components/nfse/nfse-state-badge.tsx`
- `src/components/ui/badge.tsx`

**Veredito:** **NEEDS REVISION**

---

## 1. Resumo

Os dois specs são detalhados e reutilizam bem os tokens/componentes existentes, mas
apresentam **conflitos de modelo de navegação** com `design/arch/dfe-components.md`,
**duas definições concorrentes de "status"** (situação SEFAZ vs. disponibilidade DF-e),
**gating de permissão que referencia hooks inexistentes** no codebase e **tamanhos de
controle abaixo do mínimo de acessibilidade** (44 px). Antes de implementar, é
necessário reconciliar esses pontos e ampliar os critérios de aceite com testes de
a11y/teclado/permissões.

---

## 2. Achados — Acessibilidade

| # | Achado | Severidade | Onde |
|---|---|---|---|
| A1 | A inner tab bar declara navegação por teclado (←/→, Home/End) mas o padrão existente de tabs (`page.tsx`) só implementa `onClick`/`aria-selected`, sem `onKeyDown`/roving `tabIndex`. Sem spec de implementação, o comportamento não será entregue. | Alta | `dfe-central-tabs.md` §2, §11 |
| A2 | Faltam `aria-controls`/`id` do painel associado a cada tab (padrão WAI-ARIA tabs). | Média | §2, §11 |
| A3 | Botões de ação usam `size="sm"` (h-9 ≈ 36 px) no padrão existente, abaixo do mínimo de 44 px exigido por `design/accessibility-requirements.md` ("alvos ≥ 44 px no módulo NFS-e"). O spec menciona ≥ 44 px mas não força o size/classe. | Alta | §3, §10, §11 |
| A4 | Filtro chips devem expor `aria-pressed` (já citado), mas o código existente usa `Button` variant sem `aria-pressed`. Requer explicitar no spec. | Média | §4, §11 |
| A5 | Estados vazios com `role="status"` (live region) citados, mas sem regra de anúncio quando a lista muda após filtro (debounce 300 ms pode engolir o anúncio). | Média | §5, §11 |
| A6 | Tooltip `+N` veículos e CNPJ mascarado dependem de `title` (hover). Leitor de tela/teclado não acessa `title` de forma confiável. Exigir `aria-label`/`aria-describedby` ou popover acessível. | Média | §3.5 |
| A7 | Paginação: contador "Página X de Y" deve ter `aria-live="polite"` (citado no arch, não no spec de tabs). | Baixa | §10 |
| A8 | `prefers-reduced-motion`: desligar transições/pulso citado; falta cobrir animação de crossfade do badge (120 ms) e skeleton shimmer. | Baixa | §8, §11 |
| A9 | Comportamento em modo emissor (`?emitter=1`) não está especificado para a inner tab bar (tabs externas são ocultadas no emitter). | Média | §2, §9 |

**Required changes (a11y):**
- Adicionar seção de implementação de teclado na inner tab bar: roving `tabIndex` (ativo 0, demais -1), `onKeyDown` para ←/→/Home/End/Enter/Space, `aria-controls` apontando para o painel `id="dfe-tabpanel-{tipo}"`, `aria-labelledby`.
- Fixar `min-h-11` (ou equivalente ≥ 44 px) para todos os botões de ação/filtro/paginação da Central DF-e, sobrescrevendo `size="sm"` onde necessário.
- Exigir `aria-pressed` nos chips de filtro e `aria-live="polite"` no contador de paginação e nos empty states.
- Substituir dependência exclusiva de `title` por `aria-label`/`aria-describedby` em truncamentos (`+N`, CNPJ mascarado, chave truncada).
- Cobrir `prefers-reduced-motion` também no crossfade de badge e no skeleton.
- Especificar a inner tab bar no modo emissor (visível/oculta e como o `activeSubview` é tratado).

---

## 3. Achados — Consistência com padrões existentes da Central NFS-e

| # | Achado | Severidade |
|---|---|---|
| C1 | `dfe-central-tabs.md` propõe **inner tab bar** dentro de "Central de notas" (`?view=coletas&subview=nfe`), enquanto `design/arch/dfe-components.md` §10 propõe **abas de topo** novas (`nfe`, `nfce`, `cte`, `mdfe`) no `TABS` do painel. Modelos incompatíveis — um deles deve ser descartado. | Bloqueante |
| C2 | Paginação: spec de tabs usa `pageSize` 25/50/100; arch usa 10/25/50 e `DfeListParams.pageSize: 10 \| 25 \| 50`. Divergência de contrato. | Alta |
| C3 | `staleTime`: tabs diz 60 s; arch diz `PANEL_STALE` (30 s). Divergência. | Média |
| C4 | Deep-link usa `subview`, mas `subview` já é usado por `nota-detalhe`, `exportar`, `reemitir`. Sem validação/namespace, risco de colisão e estado inválido. | Média |
| C5 | Ações: tabs usa "Visualizar (PDF/XML), XML, PDF, Manifestar, Remover"; status-badges usa "Baixar XML / Ver XML / Manifestar". Vocabulário duplicado. | Média |
| C6 | Filtros: tabs especifica chips `aria-pressed` + inputs; código existente da coletas usa `Button` variant default/secondary sem `aria-pressed`. Confirmar padrão final. | Baixa |
| C7 | Inner tabs não devem alterar a aba NFS-e (requisito explícito). O spec cumpre textualmente, mas a adição da inner tab bar muda o container/layout da coletas — exige teste de não-regressão. | Média |

**Required changes (consistência):**
- Decidir e documentar um único modelo de navegação. Recomendação: manter **inner tabs** dentro de "Central de notas" (preserva tabs de topo e o requisito "NÃO modificar a aba NFS-e"), e atualizar `design/arch/dfe-components.md` §10 para remover a adição de tabs de topo, tratando a aba ativa como `subview` interno da coletas.
- Unificar `pageSize` (recomendação: 25/50/100 conforme AC do spec de tabs) e `staleTime` (recomendação: 60 s) em ambos os documentos e em `DfeListParams`.
- Validar `subview` contra o conjunto permitido (`nfse`, `nfe`, `nfce`, `cte`, `mdfe`) com fallback para `nfse`; documentar que `nota-detalhe`/`exportar`/`reemitir` só valem em outras views.
- Unificar vocabulário de ações: adotar `Visualizar`, `XML` (download), `PDF` (download), `Manifestar`, `Remover do índice` como canônico na tabela; o spec de badges deve referenciar esses rótulos na matriz de disponibilidade.

---

## 4. Achados — Lazy loading

| # | Achado | Severidade |
|---|---|---|
| L1 | Condição de habilitação: tabs usa `enabled: activeSubview === tipo`; arch usa `enabled: isActive && Boolean(clientId)` com `isActive` prop. Equivalentes, mas o spec de tabs não menciona `keepPreviousData` (arch sim). | Baixa |
| L2 | Prefetch em hover: tabs diz "opcional, desativado em mobile/reduced-motion"; arch diz "opcional, desligado por padrão". Divergência de default. | Média |
| L3 | Cache key inclui filtros (tabs §8) — bom, mas o arch não menciona filtros na chave `dfeQueryKeys.documents`. Alinhar. | Média |
| L4 | Virtualização > 200 linhas (tabs) vs. arch "não necessária para 10–50". Coerente, mas falta critério de quando ativar e impacto no scroll horizontal. | Baixa |
| L5 | Preview sob demanda: spec diz bytes base64 não ficam em cache global — garantir que o hook de preview não use React Query global cache. | Baixa |
| L6 | Code-split via `next/dynamic` com `ssr: false` no arch; tabs não menciona. Adicionar ao spec de tabs para evitar aumento de bundle. | Baixa |
| L7 | Abas desabilitadas por módulo (gating) ainda podem disparar fetch se `isActive` for true por bug; exigir `enabled` também checar habilitação do módulo. | Média |

**Required changes (lazy loading):**
- Incluir `keepPreviousData` (placeholderData) e code-split (`next/dynamic`, `ssr: false`) no spec de tabs.
- Definir default de prefetch como **desligado** (arch), habilitável em desktop com hover, respeitando `prefers-reduced-motion` e mobile.
- Garantir que a chave de cache inclua `clientId + kind + params (filtros/paginação/ordenação)` e que `enabled` considere também a habilitação do módulo do cliente.
- Documentar que o hook de preview lê bytes sob demanda e não persiste em cache global.

---

## 5. Achados — Permission gating

| # | Achado | Severidade |
|---|---|---|
| P1 | O spec referencia "role `viewer/operator/admin`" e hooks `useIsEmitter`/role context, mas não existe hook de role/permissão em `src/lib` (grep: apenas `useIsEmitter`). Gating não implementável como escrito. | Bloqueante |
| P2 | "Emissor (janela exclusiva)" mistura conceito de emissor com permissões de role — pode confundir implementação. | Média |
| P3 | Gating de módulo: aba desabilitada com tooltip "Módulo não habilitado" e badge `outline` "Indisponível". Falta definir estado de foco/`aria-disabled` e se a aba aparece na ordem (descobribilidade). | Média |
| P4 | Permissões "reforçadas no main process (IPC)" citadas, mas sem canais/contratos de autorização no arch. | Média |
| P5 | Manifestar exige certificado A1; spec diz desabilitado com tooltip. OK, mas falta comportamento quando certificado expira no meio da operação. | Baixa |

**Required changes (permission gating):**
- Definir a fonte de permissão real (novo hook, ex.: `usePermissions()`/`useRole()`) ou reutilizar o mecanismo existente de sessão, e documentar seus valores possíveis; não referenciar hooks inexistentes sem criar spec deles.
- Especificar gating por ação com matriz (visualizar/importar/buscar/manifestar/encerrar/remover) × role × certificado A1 × módulo habilitado, incluindo estado desabilitado + tooltip + `aria-disabled`.
- Documentar que abas de módulo desabilitado permanecem visíveis (descobribilidade) mas não disparam fetch e não são selecionáveis.
- Adicionar contrato de autorização nos canais IPC (`dfe:documents:*`) no arch (quem pode chamar o quê), ou referenciar o mecanismo existente.

---

## 6. Achados — Status badges (cross-spec)

| # | Achado | Severidade |
|---|---|---|
| S1 | `dfe-status-badges.md` define `DfeState` (RESUMO/AGUARDANDO_CIENCIA/COMPLETO/CANCELADO/MANIFESTADO) para "disponibilidade do documento + manifestação", mas `dfe-central-tabs.md` §6 usa **situação SEFAZ** (Autorizada/Cancelada/Denegada/Inutilizada/Aberto/Encerrado) e **manifestação** (Pendente/Ciência/Confirmada/Desconhecida/Não realizada) como badges separados. Dois sistemas concorrentes não mapeados. | Bloqueante |
| S2 | Ações: status-badges usa "Baixar XML/Ver XML/Manifestar"; tabs usa "Visualizar/XML/PDF/Manifestar/Remover". Precisa unificar (ver C5). | Média |
| S3 | `DfeStateBadge` deve seguir o molde `NfseStateBadge` (ícone `aria-hidden`, crossfade). O spec de badges não explicita `aria-hidden` no ícone nem o fallback para estado desconhecido. | Baixa |
| S4 | Matriz de disponibilidade (§5.3) não cobre "Remover do índice" nem "Encerrar/Cancelar (MDF-e/CT-e)", que existem no spec de tabs. | Média |
| S5 | Status-badges diz teal usa `color-mix` (já existente). OK. Mas a variante `danger (bold)` já é bold no `Badge` cva — confirmar que `DfeStateBadge` não duplica bold. | Baixa |
| S6 | Evento de auditoria `dfe.manifestation.registered` redigido — bom, mas não há equivalente para cancelamento/encerramento. | Baixa |

**Required changes (status badges):**
- Clarificar escopo e relação com o spec de tabs: definir se `DfeState` substitui ou convive com os badges de situação SEFAZ. Recomendação: **convivência documentada** — `DfeStateBadge` para disponibilidade/manifestação (Resumo/Completo/Aguardando ciência/Manifestado/Cancelado) e badges de situação SEFAZ (Autorizada/Denegada/etc.) apenas onde a coluna "Situação" existir; mapear `CANCELADO` ↔ badge de situação "Cancelada" para evitar dois vermelhos com significados distintos (ou unificar).
- Unificar rótulos de ação com o spec de tabs e estender a matriz de disponibilidade para incluir `Remover do índice` e `Encerrar/Cancelar`.
- Explicitar no spec de badges: ícone com `aria-hidden="true"`, fallback de estado desconhecido (label = valor bruto, variant `secondary`), e respeito a `prefers-reduced-motion` no crossfade.
- Adicionar evento de auditoria para encerramento/cancelamento de CT-e/MDF-e (redigido).

---

## 7. Achados — Critérios de aceite

Os ACs existentes são bons mas incompletos para a11y/permissões/deep-link/cache/teclado. Faltam:

- Navegação por teclado completa na inner tab bar e nos menus (Manifestar).
- `aria-pressed`, `aria-live`, `aria-disabled` verificados.
- Alvos ≥ 44 px em 1440/1024/768/390.
- `prefers-reduced-motion` sem animações contínuas.
- Zoom 200% sem corte de rótulos.
- Deep-link `?view=coletas&subview=<tipo>` abre a aba correta e valida fallback.
- Nenhum fetch DF-e com aba inativa ou módulo desabilitado.
- Caches `['nfse']` não invalidados por operações DF-e (já no arch).
- Permission gating por role/certificado/módulo testado (visualizar/importar/manifestar/remover/encerrar).
- Contraste AA dos 5 badges DF-e em light/dark (já no status-badges).

**Required changes (AC):**
- Adicionar os itens acima aos ACs de `dfe-central-tabs.md` §12 e `dfe-status-badges.md` §7.
- Incluir verificação de não-regressão da aba NFS-e (colunas/filtros/badges/ações inalterados) como AC explícito com teste automatizado.

---

## 8. Veredito e required changes (consolidado)

**Veredito: NEEDS REVISION.**

Mudanças obrigatórias antes de aprovação (em ordem de prioridade):

1. **[Bloqueante]** Reconciliar modelo de navegação (inner tabs vs. tabs de topo) e atualizar `design/arch/dfe-components.md` §10. Recomendação: inner tabs.
2. **[Bloqueante]** Reconciliar os dois sistemas de badge (situação SEFAZ vs. `DfeState`) com mapeamento explícito e regra de convivência.
3. **[Bloqueante]** Substituir referências a hooks de permissão inexistentes por uma definição real de role/permissão (hook + IPC), com matriz de gating.
4. **[Alta]** Unificar `pageSize` (25/50/100), `staleTime` (60 s) e vocabulário de ações entre os specs e o arch.
5. **[Alta]** Especificar acessibilidade de teclado/aria (roving tabindex, `aria-controls`, `aria-pressed`, `aria-live`, `aria-disabled`, `aria-hidden` em ícones) e alvos ≥ 44 px.
6. **[Média]** Definir default de prefetch (desligado), code-split, `keepPreviousData` e gating de módulo no `enabled`.
7. **[Média]** Validar `subview` (fallback `nfse`) e evitar colisão com `nota-detalhe`/`exportar`/`reemitir`.
8. **[Média]** Estender matriz de disponibilidade de ações (Remover, Encerrar/Cancelar) e evento de auditoria para cancelamento/encerramento.
9. **[Média]** Especificar comportamento da inner tab bar no modo emissor.
10. **[Baixa]** Ampliar ACs com os itens de a11y/permissão/deep-link/cache/teclado/zoom/reduced-motion e teste de não-regressão da aba NFS-e.

Após essas revisões, o conjunto pode ser reavaliado para aprovação. Implementação de código permanece fora de escopo deste documento.
