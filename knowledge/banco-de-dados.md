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
- [marcos] v31 = tabelas DF-e (dfe_nsu_control, dfe_documents, dfe_events, dfe_sync_logs); v34 = pipeline durável (dfe_inbox_items, dfe_quarantine, dfe_jobs); v35 = metadados de busca/ordenação materializados por documento; v43 = fila durável dfe_chave_jobs (recuperação por chave de acesso); v45 = email_module (email_accounts, email_credentials, email_folders, email_sync_state, email_messages, email_attachments, email_drafts, email_outbox, email_signatures, email_sync_runs, broadcasts, broadcast_recipients, communication_schedules + client_obligations.send_to_client); v50 = clients.uf; v51 = clients_endereco (cep, logradouro, numero, complemento, bairro, municipio, codigo_municipio_ibge); v52 = dfe_siga_competencias (fila durável da coleta SIGA por empresa+modelo+competência); v53 = dfe_status_checks; v54 = dfe_portal_consumo; v55 = direção nas competências do SIGA; v56 = orquestrador autônomo da saída (dfe_coleta_casos, dfe_coleta_eventos, dfe_erro_censo, dfe_orcamentos, dfe_leases); v57 = dfe_siga_recuperacao (estado durável da recuperação de sessão SIGA L1–L4 por empresa); v58 = dfe_siga_recuperacao.classe (classe estável da última falha decide se a cascata de sessão avança) - última versão em electron/main/db/migrations.ts.
- [marcos-2026-12-20] v59 = protocol_records.trace_code + protocol_trace_sequence (código AUR-XXXXXX-000); v60 = document_files.evidence_json/evidence_status/engine_version + view v_recognition_calibration; v61 = protocol_audits (auditoria determinística dos aceitos); v62 = recognition_runs (telemetria shadow/advisory); v63 = recognition_labels (ground truth do reconhecimento); v64 = client_revenue_history + client_revenue_imports + document_templates.revenue_collection_enabled/sources_json.
- [clients-endereco] O endereço do cliente vem da Brasil API (ou digitação) e fica em clients (CEP só com dígitos). A coluna uf é o ESTADO consumido pelo DF-e para escolher o portal estadual; não duplicar a decisão em outro campo. Helpers de máscara/linhas de exibição em shared/address.ts.
- [drizzle] drizzle.config.ts na raiz; `npm run db:generate` regenera artefatos.
- [seed] Builtins de serviços/portais semeados no boot; healCustomServiceRecipes corrige receitas; dedupeBuiltinServices remove duplicatas.
- [salvaguarda] Campos sensíveis são cifrados no cofre antes de gravar (ver [[Segurança e Cofre]]).

- relates_to [[Processo Principal (Electron Main)]]
- relates_to [[Módulo DF-e]]
