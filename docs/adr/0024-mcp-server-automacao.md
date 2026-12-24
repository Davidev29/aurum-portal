# ADR 0024 — MCP Server para automação de ações no AurumBit Portal

- **Status:** Proposta
- **Data:** 2026-12-23
- **Decisores:** Equipe AurumBit Portal

## Contexto

O AurumBit Portal é um aplicativo desktop local-first (Electron 45 + Next.js 16 estático) que concentra banco SQLite, cofre de certificados A1 (DPAPI + AES-256-GCM), sessões isoladas de portais públicos e auditoria append-only com hash chain. A pergunta levantada foi se é viável expor parte das capacidades do app como um **Model Context Protocol (MCP) server**, para que agentes LLM (ex.: OpenCode, Claude Desktop, Cursor) possam automatizar ações como abrir portal, coletar DF-e, assinar PDF e consultar clientes/certificados.

Hoje o app não expõe nenhuma API remota: toda comunicação entre renderer e main ocorre por IPC validado com Zod, com origem restrita a WebContents confiáveis. O cofre precisa estar desbloqueado para acessar segredos, e a trilha de auditoria registra operações sensíveis.

## Decisão

Adotar um **MCP server de automação acoplado ao processo principal do Electron**, com as seguintes regras:

1. **Hospedagem:** o servidor MCP roda dentro do main process do Electron (transporte stdio ou SSE local), iniciado apenas quando o app está em execução e o cofre está desbloqueado. Não é um processo independente que acessa o SQLite diretamente.
2. **Escopo inicial (fase 1 — read-only):** expor apenas ferramentas de consulta (clientes, certificados com metadados sem segredo, sessões abertas, obrigações, notificações). Nenhuma ação mutável.
3. **Fase 2 (ações controladas):** expor ações mutáveis (abrir sessão de portal, coletar DF-e, assinar PDF) apenas atrás de um gate explícito do operador (confirmação na UI ou flag de consentimento), com auditoria dedicada (`mcp.action_requested`, `mcp.action_executed`, `mcp.action_denied`).
4. **Segurança:**
   - O MCP server só aceita conexões quando o cofre está desbloqueado (`isAppVaultUnlocked()`).
   - Segredos (senhas, PFX, tokens, cookies) nunca são retornados por tools; apenas identificadores e metadados.
   - Toda chamada é auditada com origem `mcp`, identificador do cliente MCP (quando disponível) e parâmetros não sensíveis.
   - Allowlist de ações: apenas tools registradas explicitamente são expostas; não há execução arbitrária.
   - Rate limiting básico por sessão MCP (ex.: 60 chamadas/minuto) para evitar abuso.
5. **Transporte:** stdio quando o app é iniciado com flag `--mcp` (para clientes que spawnam o processo); SSE em porta efêmera local (127.0.0.1) com token de sessão para clientes que se conectam a um app já em execução. A porta e o token são gravados em um arquivo de descoberta (`mcp-endpoint.json`) na pasta de dados do app.
6. **Isolamento de dados:** o MCP server reutiliza as mesmas dependências do main (db, vault, certificates, sessions) e os mesmos handlers validados por Zod; não duplica lógica de negócio.

## Consequências

**Positivas**

- Permite automação assistida por IA sem sair do modelo local-first: dados não deixam a máquina.
- Reaproveita a camada de segurança existente (cofre, auditoria, allowlist de domínios, seleção explícita de certificado).
- Facilita integração com ferramentas de desenvolvimento (OpenCode, Claude Desktop) para suporte e operação.

**Negativas / riscos**

- Aumenta a superfície de ataque: qualquer cliente MCP local pode tentar invocar ações. Mitigado por cofre desbloqueado, auditoria, allowlist e gate de consentimento.
- Exige disciplina para não expor segredos nem ações destrutivas (excluir cliente, revogar certificado) sem confirmação.
- Transporte SSE local pode ser acessado por outros processos do mesmo usuário; o token de sessão mitiga, mas não elimina o risco de co-residência.
- Complexidade de manutenção: o servidor MCP precisa acompanhar mudanças nos contratos IPC.

**Não permitido (fora de escopo)**

- Expor segredos (senhas, PFX, tokens, cookies, conteúdo de PDF assinado não autorizado).
- Executar ações destrutivas (excluir cliente, remover certificado, apagar auditoria) via MCP.
- Acessar o banco SQLite fora do main process (evita corrupção e bypass do cofre).

## Alternativas consideradas

1. **MCP server standalone (Node) lendo SQLite diretamente.** Rejeitado porque contornaria o cofre DPAPI, a auditoria e o isolamento de sessões; risco de corrupção e de exposição de segredos.
2. **API HTTP remota.** Rejeitado por violar o princípio local-only (ADR 0001) e ampliar a superfície de ataque para a rede.
3. **Automação via CLI do app.** Considerado como complemento, mas não substitui o MCP por falta de descoberta padronizada de tools e de integração com agentes.

## Plano de implementação (resumo)

- Fase 0: adicionar dependência `@modelcontextprotocol/sdk` e criar módulo `electron/main/mcp/` com registro de tools e transporte.
- Fase 1: tools read-only (`list_clients`, `get_client`, `list_certificates`, `list_sessions`, `list_obligations`).
- Fase 2: tools de ação com gate de consentimento e auditoria dedicada.
- Fase 3: documentação de uso (como conectar OpenCode/Claude Desktop) e testes de integração.

## Referências

- ADR 0001 — Arquitetura local-only
- ADR 0003 — Isolamento de sessão e seleção de certificado
- ADR 0004 — Cofre DPAPI + AES-GCM
- ADR 0005 — Segredos e criptografia
- Model Context Protocol: https://modelcontextprotocol.io