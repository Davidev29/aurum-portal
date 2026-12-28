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

- relates_to [[Remoção do fluxo de coleta de saídas da SEFAZ-CE (28/12/2026)]]
- relates_to [[Módulo DF-e]]