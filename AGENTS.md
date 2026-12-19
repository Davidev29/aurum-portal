<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:media-preference -->

## Mídia promocional — preferência do usuário

Todo material de marketing/vídeo/áudio gerado neste repositório deve ser salvo
em **`media/<campanha>/`** (por exemplo `media/promocional-90s/`). Leia
`media/README.md` antes de produzir qualquer peça. Padrão desejado: vertical
9:16, gancho forte nos primeiros 2 s, foco na dor do cliente, exemplos de uso
interativo, trilha sonora e narração atrativas em pt-BR. Não sobrescrever
entregáveis anteriores sem confirmação.

<!-- END:media-preference -->

<!-- BEGIN:knowledge-graph -->

## Grafo de conhecimento (MCP basic-memory) — obrigatório em toda requisição

O conhecimento durável deste repositório vive em `knowledge/` (projeto Basic Memory `aurumbit-portal`, servido pelo MCP `basic-memory`).

**Ao receber qualquer pedido:**

1. Consulte o grafo antes de varrer arquivos: `bm_search` (busca) ou `bm_context` (segue relações a partir de uma nota). Só leia arquivos inteiros quando o grafo não bastar.
2. Resolva o pedido mantendo consistência com o que está registrado.

**Ao concluir o pedido:**

3. Grave o que foi aprendido/decidido com `bm_write`/`bm_edit` (observações `- [categoria] fato`, relações `[[Nota]]`) — sem duplicar `docs/`, resuma e aponte.
4. Regenere o grafo: `npm run knowledge:index` (equivale a `uvx --python 3.12 basic-memory project index aurumbit-portal`).

As notas são markdown versionado: revise como qualquer outro arquivo do repo. O plugin `.opencode/plugins/knowledge-graph.ts` reaplica este lembrete em toda requisição.

<!-- END:knowledge-graph -->

## Documentação

Todo Markdown versionado segue `docs/ESTILO_DOCUMENTACAO.md`. Cada documento é classificado como **vivo**,
**proposta**, **histórico** ou **substituído**: registros datados recebem aviso no topo e não são reescritos.
Antes de commitar, rode `npm run format:check`.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
