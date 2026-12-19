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
- [dfe-previa] O diálogo de prévia do DF-e alterna PDF/XML no visualizador e traz a sanfona "Eventos da nota" no painel lateral (linha do tempo absorvida: cancelamento, CC-e, manifestações, com status e efeito), sem expor XML cru ou caminhos. O modal é congelado na abertura e o segundo plano não invalida seus artefatos (sem piscar durante coleta).
- [cliente-detalhe] O detalhe do cliente (src/app/clients/detail/page.tsx) mostra a UF junto do documento no cabeçalho e o endereço completo da Brasil API na aba Dados (Estado (UF), endereço, bairro, município, CEP, código IBGE). O formulário (src/components/clients/client-form.tsx) preenche esses campos pela busca do CNPJ e permite editá-los; a UF é o estado usado pelo módulo fiscal.
- [bot-dfe] Popup do Bot DF-e enxuto (16/12/2026, 324 px sem rolagem; `dfe-bot-center.tsx`, ver DESIGN.md §11): rosto + selo curto de estado + resumo de uma linha (acervo em dia ou só pendências reais: XML completo, cooldown anti-656, saídas) + "Verificar integridade". Sem bloco de telemetria ("Busca em segundo plano") e sem pipeline por CNPJ dentro do popup — o título do pipeline estourava a largura do popover e duplicava o feedback. Progresso de consulta fica nos toasts da Central/Busca e no `BuscaNotasDock`; o popup não abre sozinho no início do sync e o store `dfe-sync-store` só alimenta humor/batimento do Bot.
- [previa-animacao] Carregamento das prévias usa `PreviewLoadingAnimation` (src/components/ui/preview-loading-animation.tsx + CSS pv-comic-* em globals.css): painéis de quadrinhos preenchendo a tela em cascata com varredura aurora e sparkles (estilo geração do Nano Banana/Gemini), respeitando prefers-reduced-motion. Os dois painéis NFS-e abrem o modal na hora e buscam o arquivo dentro dele. A animação só sai quando a nota está VISÍVEL (PDF: dados carregados + `onLoad` do iframe; XML: dados carregados + tempo mínimo de 1,1s) — nada de vão em branco entre o fim do carregamento e a nota aparecer. No modal NFS-e não há mais o tempo mínimo do PDF nem overlay sobre o iframe.
- [next-lazy] `turbopackLazyDynamicImports(SR)` DESLIGADOS em next.config.ts: com eles ligados, o proxy lazy do next/dynamic lançava "was not activated" ao abrir a Central (bug #102210) e o ErrorBoundary voltava para a tela inicial. Boundary da Central tem key por aba/empresa para recuperar sozinho. Após trocar essas flags: reiniciar o dev e rodar `npm run dev:clean` uma vez.
- [nfse-previa] O modal de prévia da NFS-e (src/components/fiscal/coletas-preview-dialog.tsx) espelha o do DF-e: selos NFS-e/direção/situação, visualizador PDF/XML com zoom, painel com valor/competência/chave/identificação/partes/sanfona de eventos/integridade e rodapé com downloads. Eventos vêm de `nfse:coletas:events` (metadados, sem XML/caminho); snapshot congelado + cache local por formato, sem refetch do segundo plano. O PDF só fica visível quando o arquivo PDF está no cache e o `onLoad` do iframe disparar (sem tempo mínimo do PDF; o XML mantém o tempo mínimo de 1,1s) e não há overlay sobre o iframe.
- [lib] src/lib/: api.ts (ponte IPC tipada), queries por domínio (clients, obligations, files, nfse, dfe, dfe-recovery, dfe-sync, email, email-campaign), stores Zustand (busca-notas-store, dfe-sync-store), utilitários fiscais (dfe-format, holiday-meta, obligation-documents-queries), motion.ts/nav-perf.ts/route-prefetch.ts para fluidez de navegação.
- [knowledge-graph] src/lib/knowledge-graph/: grafo de domínio do próprio produto (ver nota [[Grafo de Conhecimento do Produto]]).
- [hooks] src/hooks/ (hooks React compartilhados); src/types/ tipos do renderer.
- [dados] TanStack Query (@tanstack/react-query) para cache de consultas; Zustand para estado local; Radix UI + Tailwind para componentes.
- [regra] Renderer nunca fala com portal nem toca segredo - tudo via preload (contextBridge) e IPC validado.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Grafo de Conhecimento do Produto]]
- relates_to [[Microcopy das Interfaces]]
