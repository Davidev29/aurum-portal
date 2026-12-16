---
title: Renderer e Telas
type: note
tags:
- arquitetura
- nextjs
- ui
permalink: aurumbit-portal/renderer-telas
---

# Renderer e Telas (src/)

- [rotas] src/app/: page.tsx (Acessos, tela inicial), clients, certificates, obrigacoes, sessions, session, audit, settings, nfse, arquivos, assinaturas, central-notas-fiscais, email (page.tsx + comunicados/, configuracao/, contas/, rotinas/). layout.tsx + globals.css na raiz.
- [componentes] src/components/: app-shell, persistent-shell, page-header, confirm-dialog, error-boundary, live-clock, notification-center, holiday-presentation-picker, status-badges, theme-toggle, providers + subpastas central/ certificates/ clients/ credentials/ dfe/ email/ files/ fiscal/ nfse/ obligations/ services/ session/ sessions/ settings/ ui/.
- [dfe-previa] O diálogo de prévia do DF-e alterna PDF/XML/Eventos; a aba Eventos mostra a linha do tempo absorvida da nota (cancelamento, CC-e, manifestações) com status e efeito, sem expor XML cru ou caminhos.
- [lib] src/lib/: api.ts (ponte IPC tipada), queries por domínio (clients, obligations, files, nfse, dfe, dfe-recovery, dfe-sync, email, email-campaign), stores Zustand (busca-notas-store, dfe-sync-store), utilitários fiscais (dfe-format, holiday-meta, obligation-documents-queries), motion.ts/nav-perf.ts/route-prefetch.ts para fluidez de navegação.
- [knowledge-graph] src/lib/knowledge-graph/: grafo de domínio do próprio produto (ver nota [[Grafo de Conhecimento do Produto]]).
- [hooks] src/hooks/ (hooks React compartilhados); src/types/ tipos do renderer.
- [dados] TanStack Query (@tanstack/react-query) para cache de consultas; Zustand para estado local; Radix UI + Tailwind para componentes.
- [regra] Renderer nunca fala com portal nem toca segredo - tudo via preload (contextBridge) e IPC validado.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Grafo de Conhecimento do Produto]]
- relates_to [[Microcopy das Interfaces]]
