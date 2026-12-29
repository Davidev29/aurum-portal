---
title: Verificação do build de produção limpo (28/12/2026)
type: note
tags:
  - build
  - producao
  - dfe
  - verificacao
permalink: aurumbit-portal/verificacao-build-producao-limpo-2026-12-28
---

# Verificação do build de produção limpo

- [empacotamento] (28/dez/2026) `electron-builder.yml` inclui somente `dist-electron/**/*`, `out/**/*` e `package.json` (exclui sourcemaps, `.env*`, certificados, scripts, testes e docs). `npm run dist:dir` gerou `dist/win-unpacked`; `app.asar` (5.192 entradas) sem nenhum `.db`/`.sqlite`/`.pfx`/`.p12`/`.pem`/`.key`/`.env`/backup.
- [perfil-novo] (28/dez/2026) Boot do build de produção (`out` + `dist-electron`, sem `AURUMBIT_DEV_URL`) com perfil vazio: cria `aurumbit-portal.db` do zero, 71 migrações até v72 (v8 não existe no array), `integrity_check=ok`, `foreign_key_check=0`; 0 clientes, 0 certificados, 0 `dfe_documents`, 0 `dfe_chave_jobs`, 0 `dfe_jobs`, 0 NFS-e; apenas 12 serviços/receitas nativos (`seedBuiltins`), 1 settings default e 1 evento `app.started`. UI abriu normal sem erro de console.
- [migracao-prod] (28/dez/2026) Cópia do banco de produção local (`%APPDATA%\aurumbit-portal\aurumbit-portal.db`, v43) migrada com o código atual: v43 → v72 sem erro, 1.919 docs (55/57), 64 clientes e 1.338 NFS-e preservados; tabelas legadas criadas vazias.
- [instalador] (28/dez/2026) `npm run dist` gerou `dist/aurumbit-portal-0.1.0-x64-setup.exe` (NSIS x64, ~133 MB) sem assinatura de código configurada; `app.asar` do `win-unpacked` revalidado sem bancos/segredos.
- [observacao] (28/dez/2026) O build/instalador não embute banco: em máquina nova o app nasce zerado. Nesta máquina já existe banco real em `%APPDATA%\aurumbit-portal` (v43), que é migrado no próximo boot e não foi alterado; o banco de dev fica em `%LOCALAPPDATA%\aurumbit-portal-dev`.
- relates_to [[Módulo DF-e]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Limpeza da lista de saída em andamento no ambiente dev (28/12/2026)]]
