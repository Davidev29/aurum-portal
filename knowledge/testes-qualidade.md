---
title: Testes e Qualidade
type: note
tags:
- testes
- qualidade
- qa
permalink: aurumbit-portal/testes-qualidade
---

# Testes e Qualidade

- [suites] tests/unit/ (Vitest, ≈1.474 testes em 175 arquivos, dez/2026), tests/stress/ (carga: 500 clientes, matriz de obrigações, PAdES em lote, auditoria; dfe-volume-20k, dfe-pagination-20k), tests/e2e/ (Playwright + Electron real), tests/fixtures/, tests/helpers/, tests/setup/.
- [configs] vitest.config.ts, vitest.stress.config.ts, playwright.config.ts na raiz; @testing-library/react + jsdom para componentes.
- [cobertura] `npm run test:coverage` (@vitest/coverage-v8). Cobre cofre/criptografia, parsing PFX, seleção de certificado, partições de sessão, receitas de login, redaction da auditoria, geometria do carimbo, e-mail (OAuth, SMTP/IMAP, Graph, outbox) e fluxos com volume.
- [evidencias] docs/qa/QA-STRESS-REPORT.md (APPROVED), docs/qa/QA-STRESS-AGENTIC-FLOW.md (metodologia), docs/QA_CONFERENCIA_NFSE.md, docs/qa/EVAL-*.md (avaliações por eixo), docs/qa/PRODUCTION-AUDIT-2026-11-15.md.
- [portoes] `npm run verify` = typecheck + lint + format:check + unitários; hook de pre-push repete os mesmos gates rápidos; CI roda Validate (gates + stress + build) e Package (electron-builder --dir + verify-release).
- [e2e] `npm run test:e2e` compila e abre o Electron de verdade via Playwright.
- [liveness] (22/dez/2026) `npm run test:liveness` roda o soak do orquestrador DfE (`tests/stress/dfe-orquestrador-soak.test.ts`, incluído também em `npm run test:stress`). O CI executa o soak num passo dedicado com `if: always()` depois de unit/stress, para o veredito de liveness ficar visível mesmo com outra falha de stress. Critério: no cenário saudável, 100% resolvido (o piso contratual é ≥ 99%), `pendentes`/`estacionados` = 0 e limbo medido por tick com tolerância de 1 tick; "tudo estacionado" reprova de propósito.
- [armadilha] O runner do GitHub é muito mais lento em I/O que a máquina local (testes com SQLite real/migrações/PDF passam de 5 s e chegaram a ~90 s): vitest.config.ts usa testTimeout 120 s e hookTimeout 60 s; a suíte de stress já usa 180 s/120 s com pool forks e 1 worker.

- relates_to [[Desenvolvimento e Comandos]]
- relates_to [[Módulo DF-e]]
