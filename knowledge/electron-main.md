---
title: Processo Principal (Electron Main)
type: note
tags:
- arquitetura
- electron
- main
permalink: aurumbit-portal/electron-main
---

# Processo Principal (Electron Main)

- [entry] electron/main/index.ts: registra app:// como esquema privilegiado (standard, secure, fetch, stream, cors), trava instância única (requestSingleInstanceLock) e monta o banco, o cofre, sessões, IPC e workers.
- [userdata] Dados em %APPDATA%\AurumBit Portal (db aurumbit-portal.db). Migração única de 11/nov/2026 move %APPDATA%\Portal Vault para a pasta nova preservando banco, chave do cofre, partições e logs; nunca impede o boot.
- [dev] AURUMBIT_DEV_URL aponta o renderer para o dev server; AURUMBIT_USER_DATA sobrescreve a pasta de dados (apenas fora do pacote, usado pelo perfil dev isolado).
- [boot] Abre o banco (createDatabase), semeia builtins, verifica integridade do cofre, instala o handler de seleção de certificado, registra IPC (registerIpcHandlers), inicia watcher de documentos, agendadores (purga de arquivos, lembretes de obrigações, worker de integridade DF-e e worker de saídas DF-e) e o container de e-mail (sync, outbox, broadcast e agendador) quando `emailModuleEnabled`.
- [subpastas] certificates/ clients/ db/ dfe/ diagnostics/ documents/ email/ files/ generated-artifacts/ integrations/ ipc/ nfse/ notifications/ pdf/ recipes/ security/ services/ sessions/ vault/ workers/.
- [seguranca-ipc] ipc/index.ts registra canais; ipc/trusted.ts mantém o registro de WebContents confiáveis; security/redaction.ts sanitiza URLs e logs; security/password.ts trata senhas.
- [workers] workers/: dfe-verify-worker, document-extract-worker, pdf-sign-worker, pfx-worker (processos de trabalho pesado fora do main).
- [schedulers] notifications/obligations-scheduler (lembretes), files/purge (purga), dfe/dfe-integrity-worker (integridade DF-e), dfe/dfe-portal-worker (fila do portal CE por chave), dfe/dfe-siga-automatica-worker (coleta de chaves de saída no SIGA), email/scheduler (envio da outbox, sync e rotinas de comunicados).

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Segurança e Cofre]]
