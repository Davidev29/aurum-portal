---
title: Banco de Dados e Migrações
type: note
tags:
- banco
- sqlite
- drizzle
permalink: aurumbit-portal/banco-de-dados
---

# Banco de Dados e Migrações

- [stack] SQLite (better-sqlite3) + Drizzle ORM; schema em electron/main/db/schema.ts, conexão em db/database.ts, seed de builtins em db/seed.ts, repositórios em db/repositories/.
- [migrações] electron/main/db/migrations.ts mantém MIGRATIONS[] versionadas (version + name + sql). v1 = schema inicial (clients, certificates...).
- [marcos] v31 = tabelas DF-e (dfe_nsu_control, dfe_documents, dfe_events, dfe_sync_logs); v34 = pipeline durável (dfe_inbox_items, dfe_quarantine, dfe_jobs); v35 = metadados de busca/ordenação materializados por documento; v43 = fila durável dfe_chave_jobs (recuperação por chave de acesso); v45 = email_module (email_accounts, email_credentials, email_folders, email_sync_state, email_messages, email_attachments, email_drafts, email_outbox, email_signatures, email_sync_runs, broadcasts, broadcast_recipients, communication_schedules + client_obligations.send_to_client) - última versão em electron/main/db/migrations.ts.
- [drizzle] drizzle.config.ts na raiz; `npm run db:generate` regenera artefatos.
- [seed] Builtins de serviços/portais semeados no boot; healCustomServiceRecipes corrige receitas; dedupeBuiltinServices remove duplicatas.
- [salvaguarda] Campos sensíveis são cifrados no cofre antes de gravar (ver [[Segurança e Cofre]]).

- relates_to [[Processo Principal (Electron Main)]]
- relates_to [[Módulo DF-e]]
