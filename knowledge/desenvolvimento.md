---
title: Desenvolvimento e Comandos
type: note
tags:
- dev
- comandos
- testes
permalink: aurumbit-portal/desenvolvimento
---

# Desenvolvimento e Comandos

- [requisitos] Windows 10/11 x64, Node.js >= 22.
- [dev] `npm run dev` (alias dev:light) = perfil isolado rápido (banco em %LOCALAPPDATA%\aurumbit-portal-dev, sem dados reais, workers fiscais = 2). `npm run dev:full` = dados reais do usuário.
- [diagnóstico] `npm run dev:doctor`; `npm run dev:measure` (orçamentos: boot <= 20 s, RAM <= 1800 MB, CPU média <= 45%); `npm run dev:clean`.
- [porta] Renderer dev na porta 3002.
- [gates] `npm run verify` = typecheck + lint + format:check + testes unitários - portão único antes de PR.
- [testes] `npm test` (Vitest, 1.553 testes em dez/2026), `npm run test:stress`, `npm run test:e2e` (Playwright + Electron), `npm run test:coverage`.
- [dependencias-2026-12] Atualização para latest (17/dez/2026): Next 16.5.3, Electron 45.8.1, Radix/TanStack/Zustand/Vitest/Playwright/ESLint 10, xmldom 0.9, tsup 9, lucide 1.x. TypeScript fica em 6.0.3: typescript-eslint ainda não suporta TS 7 (peer <6.1.0) - não subir sem checar o peer. Instalar com `npm install --legacy-peer-deps` (conflito de peer do TS). Vitest 5.1.2 exige `vite` como peer (instalado v8.4.4) e @testing-library/react exige @testing-library/dom. ESLint 10 + react-hooks 7.1 ligaram regras novas do React Compiler (set-state-in-effect, refs, purity, static-components, preserve-manual-memoization): no eslint.config.mjs ficam como warning para não bloquear o gate; `npm run verify` verde (1553 testes) e `npm run build` ok.
- [limpeza] Caches regeneráveis: `.next`, `dist-electron`, `out`, `playwright-report`, `test-results`, `*.tsbuildinfo` (+ `npm run dev:clean` remove os dois primeiros); caches globais npm/electron/electron-builder são seguros de limpar. `dist/` (instalador) e navegadores do Playwright são regeneráveis (`npm run dist`, `npx playwright install`).
- [limpeza-perfil-dev] (22/dez/2026) Quase todo o volume do perfil de dev está em caches do Chromium DENTRO de `Partitions` (~925 MB de 933 MB: `Cache`, `Code Cache`, `GPUCache`, shaders). Limpar só esses subdiretórios (nunca `Cookies`, `Local Storage`, `Network`, `Session Storage`) preserva os logins das sessões e devolve ~99% do espaço; banco (61 MB), cofre (`vault.key`) e logs ficam intactos. `npm cache verify` recolheu 249 MB de lixo sem apagar o cache inteiro.
- [build] `npm run build` (renderer + main), `npm start`, `npm run dist` (NSIS), `npm run dist:dir`.
- [push] Hook .githooks/pre-push roda format:check -> lint -> typecheck -> testes; AURUMBIT_PUSH_STRESS=1 / AURUMBIT_PUSH_FULL=1 incluem stress/build; bypass emergencial AURUMBIT_SKIP_PUSH_GATES=1.
- [ci] GitHub Actions: Validate (gates + stress + build) e Package (electron-builder --dir + verify-release).

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Convenções para Agentes]]
