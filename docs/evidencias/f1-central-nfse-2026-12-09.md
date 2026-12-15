# Evidência F1 — NFS-e como modelo da Central (somente leitura) + gestão separada

> **Documento histórico.** Evidência da fase F1, executada em 9 de dezembro de 2026. Não
> descreve necessariamente o estado atual; consulte [Módulo NFS-e](../../knowledge/nfse.md)
> para o presente.

Data: 09/12/2026 · Plano: `docs/plano-nfse-coleta-central-2026-12-09.md` (F1)

## Entregue

- `src/components/fiscal/coletas-table.tsx`, `coletas-filters.tsx`,
  `coletas-preview-dialog.tsx` e `src/lib/coletas-types.ts` — tabela/diálogo/filtros
  da coleta extraídos do painel (movidos, não duplicados).
- `src/components/nfse/nfse-coletas-manage-panel.tsx` + `src/app/nfse/coletas/page.tsx`
  — host de escrita (buscar no ADN, importar, remover, regenerar PDF).
- `src/components/central/nfse-coletas-read-panel.tsx` +
  `src/lib/central/nfse-coletas-read.ts` — aba NFS-e **somente leitura** na Central,
  via adaptador (sem hooks de escrita).
- `src/app/central-notas-fiscais/page.tsx` — nova aba NFS-e; abas DF-e existentes
  inalteradas; ações SEFAZ/SAÍDA e painel de saúde ocultas na aba NFS-e.
- `src/app/nfse/page.tsx` — lista todas as empresas ativas (sem filtro de emissor).
- `src/app/nfse/nfse-emitter-host.tsx` + shell do emissor — menu "Central de notas"
  aponta para `/nfse/coletas`.
- `tests/unit/dfe-central-complete.test.ts` — isolamento atualizado:
  `src/components/dfe/**` continua sem NFS-e; a Central pode ler NFS-e apenas pelo
  adaptador, nunca com hooks de escrita.
- `tests/unit/fiscal-coletas.test.ts` — 3 testes dos helpers puros.

## Verificação

| Gate | Resultado |
|---|---|
| `npm run typecheck` | OK |
| `npx eslint` arquivos alterados | 0 erros |
| `npm run format:check` | OK |
| `npm test` | **147 arquivos / 1348 testes** (baseline 146/1345 + 3 novos) |
| `npx vitest run` dos testes de coleta e Central | 7 arquivos / 52 testes |

## Não feito de propósito

- Nenhuma remoção de emissão ainda (F3+).
- Nenhuma migração de banco nesta fase.
- Nenhum passo NFS-e no Worker ainda (F2).
