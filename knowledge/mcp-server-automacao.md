---
title: MCP Server para Automação
type: note
tags:
  - mcp
  - automacao
  - arquitetura
  - seguranca
permalink: aurumbit-portal/mcp-server-automacao
---

# MCP Server para Automação

- [decisao] ADR 0024 propõe MCP server acoplado ao main process do Electron, read-only na fase 1, ações controladas na fase 2.
- [transporte] stdio com flag `--mcp` ou SSE local efêmero com token de sessão; arquivo de descoberta `mcp-endpoint.json`.
- [seguranca] Só funciona com cofre desbloqueado; segredos nunca expostos; allowlist de tools; auditoria dedicada `mcp.*`; rate limit.
- [fora-de-escopo] Segredos, ações destrutivas, acesso direto ao SQLite.
- [referencia] docs/adr/0024-mcp-server-automacao.md.

- relates_to [[Arquitetura do AurumBit Portal]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Processo Principal (Electron Main)]]