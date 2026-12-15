---
title: Estado do Grafo de Conhecimento
type: note
permalink: aurumbit-portal/estado-do-grafo-de-conhecimento
tags:
- memoria
- setup
---

- [instalacao] Basic Memory 1.1.0 rodando via uvx (Python 3.12 gerenciado pelo uv) em C:\Users\david\AppData\Roaming\Python\Python314\Scripts\uvx.exe.
- [config] opencode.json -> mcp.servers.basic-memory: uvx --python 3.12 basic-memory mcp --project aurumbit-portal.
- [escopo] Projeto Basic Memory aurumbit-portal aponta para knowledge/ na raiz do repo; indice SQLite hibrido (FTS + embeddings locais bge-small-en-v1.5) em ~/.basic-memory.
- [ferramentas] 16 ferramentas bm_*: bm_search, bm_context, bm_read, bm_write, bm_edit, bm_find, bm_recent, bm_list, bm_move, bm_delete, bm_project_list, bm_project_create, bm_schema_validate, bm_schema_infer, bm_schema_diff, bm_man.
- [operacao] Reindexar: uvx --python 3.12 basic-memory project index aurumbit-portal; buscas via MCP exigem escopo explicito (project, projects ou all_projects).
- [distincao] Este grafo de agentes (knowledge/) e separado do grafo de dominio do produto em src/lib/knowledge-graph/.
- [protocolo] AGENTS.md exige: consultar o grafo (bm_search/bm_context) no inicio de todo pedido e gravar (bm_write/bm_edit) + regenerar ao concluir.
- [automacao] Plugin .opencode/plugins/knowledge-graph.ts injeta o lembrete em todo prompt e regenera o indice em segundo plano quando knowledge/ muda (mtime + ctx.storage).
- [comandos] npm run knowledge:index | knowledge:search | knowledge:status (scripts/knowledge-graph.mjs resolve o uvx e usa o projeto aurumbit-portal).

- relates_to [[Convenções para Agentes]]
- relates_to [[Desenvolvimento e Comandos]]
