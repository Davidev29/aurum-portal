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
- [testes] `npm test` (Vitest, ≈1.474 testes em dez/2026), `npm run test:stress`, `npm run test:e2e` (Playwright + Electron), `npm run test:coverage`.
- [build] `npm run build` (renderer + main), `npm start`, `npm run dist` (NSIS), `npm run dist:dir`.
- [push] Hook .githooks/pre-push roda format:check -> lint -> typecheck -> testes; AURUMBIT_PUSH_STRESS=1 / AURUMBIT_PUSH_FULL=1 incluem stress/build; bypass emergencial AURUMBIT_SKIP_PUSH_GATES=1.
- [ci] GitHub Actions: Validate (gates + stress + build) e Package (electron-builder --dir + verify-release).

- relates_to [[AurumBit Portal - Visão Geral]]
- relates_to [[Convenções para Agentes]]
