# Evidência F2 — NFS-e no Worker DF-e (coleta automática)

> **Documento histórico.** Evidência da fase F2, executada em 9 de dezembro de 2026. Não
> descreve necessariamente o estado atual; consulte [Módulo NFS-e](../../knowledge/nfse.md)
> para o presente.

Data: 09/12/2026 · Plano: `docs/plano-nfse-coleta-central-2026-12-09.md` (F2)

## Entregue

- `electron/main/nfse/application/coleta-worker.ts` — passo NFS-e da ronda DF-e:
  orquestra `buscarTomadas` (dono único do cursor), cooldown por empresa, backoff
  exponencial (1h→6h→24h), teto por empresa/ronda, isolamento de falhas e resumo
  por empresa.
- `electron/main/nfse/application/coleta-lock.ts` — lock em memória por
  (empresa, ambiente), compartilhado pelo Worker e pelo botão manual
  (`nfse:coletas:buscar`).
- `electron/main/dfe/dfe-integrity-worker.ts` — executa o passo NFS-e ao fim de
  cada ronda e expõe `nfseCollection` no resultado; falha do passo nunca derruba
  a ronda DF-e.
- `nfse_nsu_control` ganhou `backoff_until` e `error_count` (migração **v39**,
  aditiva) + repositório.
- `shared/settings.ts` / `shared/types.ts` — flag `dfeNfseEnabled` (kill-switch,
  default true). Precedência: `dfeModuleEnabled && dfeNfseEnabled &&
  nfseModuleEnabled && nfseRealTransportEnabled`; produção exige também
  `nfseProductionEnabled`.
- `nfse:coletas:health` (contrato, preload, handler, API, hook) e faixa de
  monitoramento no painel de coletas (`/nfse/coletas`): cursores NSU, backoff,
  último erro e flags.
- `tomadas-service.ts` — `resolverAmbienteNfse()` centraliza a regra de ambiente.
- `tests/unit/nfse-coleta-worker.test.ts` — 5 testes: flags off, sucesso com
  cursor/broadcast, backoff + pulo na ronda seguinte, cooldown e lock.

## Verificação

| Gate | Resultado |
|---|---|
| `npm run typecheck` | OK |
| `npx vitest run nfse-coleta-worker + nfse-tomadas + cursor + dfe-integrity-worker + dfe-worker-multiservico` | 5 arquivos / 28 testes |
| `npm test` (suíte completa) | executado ao final da remoção |

## Observações

- O Worker não consulta o ADN diretamente: chama o serviço NFS-e existente, que
  permanece sendo o único dono de `nfse_nsu_control` e `nfse_collected_notes`.
- Sem transporte real a ronda NFS-e não roda (não há o que coletar em modo
  simulado); o botão manual continua mostrando o aviso de modo simulado.
