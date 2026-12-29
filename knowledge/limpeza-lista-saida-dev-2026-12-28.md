---
title: Limpeza da lista de saída em andamento no ambiente dev (28/12/2026)
type: note
tags:
  - dfe
  - fiscal
  - saida
  - dev
  - limpeza
permalink: aurumbit-portal/limpeza-lista-saida-dev-2026-12-28
---

# Limpeza da lista de saída em andamento no ambiente dev

- [acao] (28/dez/2026) Removidos todos os 102 registros de `dfe_saida_coverage` do banco de dev (`%APPDATA%\aurumbit-portal\aurumbit-portal.db`), que mantinham competências de saída (NF-e/NFC-e via SIGA) pendentes/erro/baixadas.
- [motivo] A coleta de XML de saída via SIGA foi removida do fluxo; notas de saída passam a ser coletadas somente pelo DF-e. A lista em andamento do ambiente dev foi limpa para evitar retomada do fluxo antigo.
- [preservado] Coleta de NF-e/CT-e de entrada (distribuição DF-e) e NFS-e permanecem intactas; `dfe_documents` do dev não continha documentos em `COLETANDO`.
- [backup] Backup do banco antes da limpeza em `temp/opencode/aurumbit-portal.db.bak`.
- [correcao-caminho] (28/dez/2026) O banco de dev real fica em `%LOCALAPPDATA%\aurumbit-portal-dev\aurumbit-portal.db` (perfil isolado do `npm run dev`), não em `%APPDATA%\aurumbit-portal`. O `%APPDATA%` é produção (1.919 documentos só 55/57, `dfe_saida_coverage` vazia) e NÃO foi tocado.
- [limpeza-completa-dev] (28/dez/2026) Limpeza efetiva do banco dev após backup SQLite consistente (`C:\Users\david\AppData\Local\Temp\opencode\aurumbit-portal-dev-backup-20261228235849.db`, 86 MB, integrity ok). Removidos: 1.713 documentos (1.516 modelo 65 + 197 modelo 55 `COLETANDO` com emitente = empresa), 1.793 `dfe_chave_jobs` (todas origens legadas: `siga-xlsx`, `portal-backfill`, `documento-resumo`, `validacao-svrs`), 1.280 `dfe_portal_jobs`, 105 `dfe_siga_competencias`, 35 `dfe_siga_recuperacao`, 102 `dfe_saida_coverage`, 1.324 `dfe_saida_runs`, 1 `dfe_portal_consumo`, 1 lease expirado, 1.713 `dfe_status_checks` (65 + docs 55 `COLETANDO`), 1.818 `dfe_coleta_casos` (1.713 casos `chave` de docs removidos + 105 casos `competencia`), 1.108 `dfe_jobs` (PDF de docs 65). Preservados: 1.974 documentos (55: `AGUARDANDO_CIENCIA` 27, `CANCELADO` 34, `COMPLETO` 1.784; 57: `COMPLETO` 128, `CANCELADO` 1), 1.840 casos `chave`, 1.844 `dfe_status_checks` modelo 55, 5.221 `dfe_jobs` (PDF/ciência/completude de 55/57), 151 quarentena, 6.914 inbox. `dfe_coleta_eventos` (append-only) e `dfe_events` foram preservados; 126 eventos de docs 55 removidos tiveram o FK `dfe_document_id` anulado. `integrity_check=ok` e `foreign_key_check=0` após a limpeza. Arquivos XML/PDF no disco do acervo não foram apagados.
- [backups-removidos] (29/dez/2026) Todos os backups temporários dessas limpezas (`aurumbit-portal.db.bak`, `aurumbit-dev-backup.db`, `aurumbit-portal-dev-backup-20261228235849.db` etc.) foram apagados em definitivo a pedido do usuário; nenhum backup foi retido.

- relates_to [[Remoção do fluxo de coleta de saídas da SEFAZ-CE (28/12/2026)]]
- relates_to [[Módulo DF-e]]