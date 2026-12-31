---
title: Limpeza dos perfis antigos de produção (29/12/2026)
type: note
tags:
  - producao
  - banco
  - limpeza
  - dfe
permalink: aurumbit-portal/limpeza-perfis-antigos-producao-2026-12-29
---

# Limpeza dos perfis antigos de produção

- [acao] (29/dez/2026) Com autorização do usuário, os perfis antigos em `%APPDATA%\aurumbit-portal` (649 MB; banco v43 com 64 clientes, 1.919 documentos DF-e e 1.338 NFS-e) e `%APPDATA%\portal-vault` (393 MB; perfil legado "Portal Vault" com `portal-vault.db`) foram removidos de `%APPDATA%`.
- [sem-backup] (29/dez/2026) A pedido do usuário (ambiente exclusivamente de desenvolvimento, sem dados importantes), os backups/cópias temporárias foram apagados em definitivo, incluindo `backup-perfis-antigos-20261229`, `aurumbit-portal-dev-backup-20261228235849.db`, `aurumbit-dev-backup.db`, `aurumbit-portal.db.bak`, `prod-copy-migrate-test.db`, `prod-profile-test` e `prod-clean-profile`. Nenhum backup foi retido.
- [novo-perfil] (29/dez/2026) Boot do build de produção (`out` + `dist-electron`, sem `AURUMBIT_DEV_URL`/`AURUMBIT_USER_DATA`) no perfil real recém-criado: `aurumbit-portal.db` 1,4 MB, 71 migrações até v72, `integrity_check=ok`, `foreign_key_check=0`; 0 clientes, 0 certificados, 0 documentos DF-e, 0 filas/jobs/eventos fiscais, 0 NFS-e; apenas 12 serviços/receitas nativos, 1 settings default, 1 evento `app.started` e `vault.integrity_marker_created` modo `fresh`. UI abriu normal, log sem erros.
- [dev-zerado] (29/dez/2026) A pedido do usuário ("dev ainda vem com dados preenchidos"), o perfil ativo de dev `%LOCALAPPDATA%\aurumbit-portal-dev` foi apagado por completo, sem backup (tinha 65 clientes, 1.974 documentos, 353 NFS-e, sessões e eventos). O boot de verificação recriou o perfil limpo: `aurumbit-portal.db` 1,4 MB, v72, `integrity_check=ok`, 0 clientes, 0 certificados, 0 documentos/filas/eventos fiscais, 0 NFS-e; apenas 12 serviços/receitas nativos, 1 settings e 1 evento `app.started`. UI sem dados antigos.
- [preservado] A pasta de arquivos do usuário `AURUM PORTAL FILES` não foi tocada.
- [dev-zerado] (31/dez/2026) Perfil dev `%LOCALAPPDATA%\aurumbit-portal-dev` apagado por completo (sem backup) a pedido do usuário, após as correções de NFS-e (guarda de `filesRoot` + recuperação de arquivos), para nascer limpo; armazenamento `AURUM PORTAL FILES` preservado.
- relates_to [[Verificação do build de produção limpo (28/12/2026)]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Módulo DF-e]]
