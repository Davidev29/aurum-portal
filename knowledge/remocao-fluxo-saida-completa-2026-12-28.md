---
title: Remocao completa do fluxo de coleta de saida antigo (2026-12-28)
type: note
tags:
  - dfe
  - saida
  - remocao
permalink: aurumbit-portal/remocao-fluxo-saida-completa-2026-12-28
---

# Remocao completa do fluxo de coleta de XML de saida antigo

- [decisao] (28/dez/2026) Removidos do codigo de producao os modulos de coleta de saida: SIGA (dfe-siga-*, siga-*), SVRS portal (dfe-svrs-*, svrs-download-xml-client), portal CE (dfe-portal-*, nfe-portal-ce-client), dfe-saida-* (ingest/status/runs), orquestrador de saida (sessao-siga, autonomia) e builtins siga/svrs portal.
- [preservado] Coleta de entrada DF-e (dfe-sync, dfe-ownership, dfe-transport, dfe-nsu-control, dfe-documents, dfe-inbox, dfe-jobs, dfe-manifestacao) e NFS-e intactas.
- [compatibilidade] Migracoes e tabelas de banco mantidas; tabelas orfas podem permanecer.
- [testes] Removidos/atualizados testes que importavam modulos removidos. Typecheck, build e suite (1986 testes) verdes.
- relates_to [[Modulo DF-e]]
