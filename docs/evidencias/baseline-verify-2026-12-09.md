# Baseline `npm run verify` — 09/12/2026

> **Documento histórico.** Evidência de 9 de dezembro de 2026, anterior à F1 do plano de
> coleta. Não descreve necessariamente o estado atual; consulte
> [Testes e Qualidade](../../knowledge/testes-qualidade.md) para o presente.

Executado em `main` limpo (sem alterações de código), antes da F1 do
`docs/plano-nfse-coleta-central-2026-12-09.md`.

| Etapa | Resultado |
|---|---|
| `typecheck` (renderer + electron) | OK, 0 erros |
| `lint` | OK, 0 erros / 51 warnings (pré-existentes) |
| `format:check` | OK, todos os arquivos no padrão Prettier |
| `test` (vitest) | **146 arquivos / 1345 testes passando** |

Observação: os 51 warnings de lint são pré-existentes (NFS-e, client-form,
dfe-collection-health-panel). Este baseline é a referência de "não quebrar"
para as fases seguintes.
