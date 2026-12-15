# Quick Design Spec: Skeleton de carregamento nos menus

> **Documento histórico.** Registra a especificação de 28 de novembro de 2026. Não
> descreve necessariamente o comportamento atual; consulte [DESIGN.md](../../DESIGN.md)
> para o sistema de design vigente.

**Type**: Addition
**System**: Shell / navegação + estados de carregamento das telas
**GDD Reference**: `.preview/ux-spec.md` — “States & Variants” e “Transitions & Animations”
**Date**: 2026-11-28

## Change Summary

Toda tela de menu passa a responder à navegação com um skeleton imediato, no
mesmo frame da troca de rota, enquanto os dados IPC/TanStack Query chegam. O
cabeçalho da tela (`PageHeader`) permanece real e montado; apenas o corpo da
tela entra em estado de carregamento.

## Motivation

O operador alterna frequentemente entre Store, Clientes, Obrigações,
Certificados, Assinatura, Sessões, Auditoria e Configurações. Hoje a troca
mostra um intervalo “vazio” enquanto o renderer consulta o processo principal.
O skeleton elimina o vazio percebido sem inventar dados, mantendo o ritmo da
navegação e a sensação de resposta imediata.

## Design Delta

`.preview/ux-spec.md`, seção “States & Variants”, já promete:

> Todos: loading (skeleton), vazio (EmptyState), erro (Alert/Danger), populado.

Esta spec torna essa promessa efetiva. A seção “Transitions & Animations”
continua valendo: `pv-page-transition`, `prefers-reduced-motion` respeitado.

## New Rules / Values

1. **Componente único:** `ScreenSkeleton` em `src/components/ui/`, com
   `variant` por arquétipo — `stats`, `grid`, `table`, `form`, `matrix`,
   `settings`. Cada variante usa apenas `.pv-skeleton` + tokens `--pv-*`.
2. **Gatilho:** o skeleton aparece quando a consulta da tela está em
   `isPending`/`isLoading` **e** ainda não há dados em cache. Dados em cache
   (`placeholderData`/`keepPreviousData`) vencem o skeleton: nunca troque
   conteúdo real por placeholder.
3. **Estrutura:** `PageHeader` (eyebrow, título, descrição e ações) sempre
   renderiza. Toolbar de busca pode renderizar desabilitada se já existir no
   layout; caso contrário, entra no skeleton. Nenhuma ação do skeleton é
   clicável (`pointer-events: none` no contêiner).
4. **Acessibilidade:** contêiner com `role="status"`, `aria-busy="true"` e um
   `<span class="sr-only">Carregando dados…</span>`. Barras individuais
   `aria-hidden="true"`. Ao resolver, `aria-busy` volta a `false`/é removido.
5. **Ausência de salto:** o skeleton reserva a mesma altura mínima do conteúdo
   real da variante (ex.: tabela ≥ 320px), eliminando layout shift.
6. **Movimento:** o shimmer existente (`pv-shimmer`, 1.4s) é o único movimento;
   a troca skeleton → conteúdo usa `pv-anim-fade-up` (≤ 220ms). Sob
   `prefers-reduced-motion: reduce`, o shimmer para e o skeleton fica estático.
7. **Não fazer:** spinner, novo acento decorativo, texto “Carregando…” visível,
   alteração de IPC/queries, remontagem do `AppShell` ou da barra lateral.
8. **Fora de escopo:** `/session` (tela isolada de portal) já possui
   `BootLoader` próprio e cortina dedicada; não recebe skeleton de menu.

## Affected Systems

| System | Impact | Action Required |
|---|---|---|
| AppShell / PageTransition | Nenhum — shell permanece montado | Nenhuma |
| Estilos globais | Reuso de `.pv-skeleton` e keyframes existentes | Documentar em `DESIGN.md` |
| Rotas de menu (`/`, `/clients`, `/obrigacoes`, `/certificates`, `/assinaturas`, `/sessions`, `/audit`, `/settings`, `/clients/detail`) | Corpo mostra skeleton durante `isPending` | Aplicar variante por arquétipo |
| `/session` | Nenhum (BootLoader próprio) | Nenhuma |

## Acceptance Criteria

- [ ] Ao navegar entre qualquer par de rotas de menu, o corpo da tela destino
      mostra skeleton no mesmo frame da troca, sem área vazia.
- [ ] `PageHeader` da rota destino está visível e idêntico ao estado carregado.
- [ ] O skeleton desaparece assim que a query resolve; nenhum dado é sobrescrito
      por placeholder.
- [ ] `role="status"`/`aria-busy` presentes durante o carregamento e ausentes
      (ou `false`) depois.
- [ ] Layout shift medido na troca skeleton → conteúdo é zero (mesma altura mínima).
- [ ] `prefers-reduced-motion: reduce` congela o shimmer e mantém o skeleton visível.
- [ ] Ambos os temas (claro/escuro) usam `--pv-panel-2` e o shimmer correspondente.
- [ ] Nenhuma regressão: estados vazio, erro e populado continuam renderizando
      exatamente como antes.
- [ ] Nenhum erro novo de console em 1440×900, 1024×768, 768×1024 e 390×844.

## GDD Update Required?

No. O contrato já existe em `.preview/ux-spec.md`; apenas `DESIGN.md` (§4 e §6)
deve passar a documentar o `ScreenSkeleton` como componente do sistema.
