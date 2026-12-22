---
title: CI do GitHub
type: note
tags:
- ci
- github
- deploy
permalink: aurumbit-portal/ci-github
---

# CI do GitHub

- [workflow] .github/workflows/ci.yml (nome CI): dispara em push e pull_request para main; concurrency no grupo ci-workflow-ref com cancel-in-progress (nunca roda duas ao mesmo tempo no mesmo ref).
- [validate] Job "Validate (Windows)", timeout 25 min: checkout, Node 22 com cache npm, Python 3.11 + xmlschema (validação XSD real da NFS-e), npm ci, typecheck, lint, format:check, testes unitários, testes de stress e build.
- [package] Job "Package (electron-builder --dir)", needs validate, timeout 30 min: cache do binário do Electron em ~/AppData/Local/electron/Cache, npm ci, build, npx electron-builder --dir, gate node scripts/verify-release.mjs (o bundle de produção não pode conter "autopilot") e upload do artefato aurumbit-portal-win-x64-dir (14 dias).
- [local] O hook .githooks/pre-push espelha só os gates rápidos: format:check -> lint -> typecheck -> testes unitários (~2-4 min). Stress/build local via AURUMBIT_PUSH_STRESS=1 ou AURUMBIT_PUSH_FULL=1.
- [repo] origin = https://github.com/Davidev29/aurum-portal.git, branch main, push por HTTPS; gh CLI autenticado na conta Davidev29 permite acompanhar as execuções com gh run list/watch.
- [armadilha] No runner do GitHub o tmpdir aparece como nome curto 8.3 (C:\Users\RUNNER~1\...) enquanto caminhos validados vêm de realpath (C:\Users\runneradmin\...). Qualquer comparação de caminho precisa expandir 8.3 antes (ver canonicalKey em electron/main/files/storage.ts) - foi a causa de falha dos testes files-set-root no CI.
- [armadilha] O runner também é muito mais lento em I/O: testes com SQLite real/migrações/PDF estouravam o timeout padrão de 5 s (até ~90 s). A config unitária hoje usa testTimeout 120 s.
- [rerun] (22/dez/2026) `gh run rerun <id>` voltou a funcionar com o token atual do gh (o registro anterior dizia faltar actions:write). Preferir o rerun ao commit vazio para confirmar estabilidade; se voltar a falhar com "Resource not accessible", a alternativa é commit vazio + push ou um PAT com permissão de Actions.
- [placar] Em 11/12/2026, após as correções, 5 execuções completas consecutivas da CI ficaram verdes (Validate + Package).

- relates_to [[Desenvolvimento e Comandos]]
- relates_to [[Testes e Qualidade]]
