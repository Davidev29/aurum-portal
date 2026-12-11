---
title: Grafo de Conhecimento do Produto
type: note
tags:
- produto
- grafo
- llm
permalink: aurumbit-portal/grafo-de-conhecimento-do-produto
---

# Grafo de Conhecimento do Produto (src/lib/knowledge-graph)

- [natureza] Grafo de domínio DENTRO do produto (não é o grafo de agentes em knowledge/): modela usuários, certificados ICP-Brasil, portais gov.br, sessões, perfis de acesso e permissões.
- [tipos] Nós: USUARIO, CERTIFICADO, PORTAL, SESSAO, PERFIL_ACESSO, PERMISSAO. Relações: USUARIO_POSSUI_CERTIFICADO, CERTIFICADO_VALIDO_PARA_PORTAL, USUARIO_ACESSA_PORTAL, SESSAO_VINCULADA_PORTAL, CERTIFICADO_USADO_EM_SESSAO, USUARIO_TEM_PERFIL, PERFIL_POSSUI_PERMISSAO.
- [arquivos] knowledge-graph.ts (núcleo), types.ts (tipos + esquemas Zod), seed.ts (dados de semente reproduzíveis com SEED_IDS), domain.ts (consultas do domínio: certificadosDoUsuario, portaisDoUsuario, sessoesDoUsuario, perfisDoUsuario, certificadosValidosParaPortal, usuariosComAcessoAoPortal, caminhoDeUsuarioParaPortal, permissoesEfetivasDoUsuario).
- [camada-llm] llm/: retriever (retrieveSubgraph, findRelevantNodeIds), context-builder (buildContextText/JSON, buildPrompt), orchestrator (queryKnowledgeGraph, createOpenAILLMClient) - contexto do grafo pronto para LLM.
- [knowledge-base] knowledge-base.ts + middleware/cache/extractor: interceptação de solicitações de conhecimento (initKnowledgeBase, withKnowledgeBase, KnowledgeRequestTypes) com cache e extração de entidades.
- [distinção] O grafo de agentes (Basic Memory MCP, projeto aurumbit-portal) vive em knowledge/ na raiz e serve para memória de desenvolvimento; este aqui é código de produto em src/lib/.

- relates_to [[Renderer e Telas]]
- relates_to [[Arquitetura do AurumBit Portal]]
