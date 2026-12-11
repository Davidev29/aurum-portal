---
title: Scripts e Ferramentas
type: note
tags:
- scripts
- dev
- ferramentas
permalink: aurumbit-portal/scripts-ferramentas
---

# Scripts e Ferramentas (scripts/)

- [dev] dev-light.mjs (npm run dev - perfil isolado), wait-main-ready.mjs, dev-doctor.mjs (diagnóstico), measure-dev-load.mjs (orçamentos de boot/RAM/CPU), measure-initial-js.mjs, measure-sweep-perf.ts.
- [verificação] verify-release.mjs (gate do pacote), verify-dfe-flow.ts, verify-dfe-ui-check.mjs, verify-dfe-danfe-layout.ts, verify-credential-dialog.mts.
- [spike] spike/: run-spike.ts (orquestrador), generate-certs.ts (certs de teste), simulate-cert-selection.ts, nfse-mtls-probe.ts, purge-new-builtins-full.ts. Diagnóstico do A1: `npm run spike -- --check-only`.
- [higiene] dedupe-services.ts, curar-ibs-cbs.py (curadoria de catálogo fiscal em Python), prepare.mjs + postinstall.mjs (hooks e preparação), build-icon.mjs.
- [operação] ci-watch.ps1 (acompanhar CI), dev-defender-exclusions.ps1 (exclusões opt-in do Defender, exige Admin).
- [hooks] .githooks/ versionado no repo; core.hooksPath = .githooks configurado no npm install.

- relates_to [[Desenvolvimento e Comandos]]
- relates_to [[Testes e Qualidade]]
