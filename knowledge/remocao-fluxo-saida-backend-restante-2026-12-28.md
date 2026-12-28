---
title: Remocao restante do fluxo de saida antigo no backend Electron (2026-12-28)
type: note
tags:
  - dfe
  - saida
  - remocao
  - backend
permalink: aurumbit-portal/remocao-fluxo-saida-backend-restante-2026-12-28
---

# Remocao restante do fluxo de coleta de saida antigo (backend)

- [decisao] (28/dez/2026) Removida toda logica SVRS/captcha/portal de `electron/main/dfe/dfe-chave-recovery.ts`: mantida apenas recuperacao por chave via distribuicao (consChNFe) para entrada. Stubs `baixarXmlSvrsComLimite`, `portalBloqueadoAte`, `reabrirBloqueiosSvrs` e variaveis `svrs*` removidos.
- [decisao] `dfe-integrity-worker.ts`: removido campo `saidaCoverage`.
- [decisao] Orquestrador: removidos especialistas `coleta-competencias` e `oraculo-conciliacao`, lanes de saida, orçamentos `svrs`/`siga`, materializacao de `dfe_siga_competencias` (reconciliacao-boot e despachante), e dimensoes de `DimensaoOrcamento` de saida. `reabrirBloqueiosSvrs` removido.
- [decisao] `dfe-orcamentos.ts`: branches de credito `svrs` removidas.
- [compatibilidade] Tabelas/migracoes mantidas; referencias de runtime removidas.
- [decisao] `sessions/manager.ts`: allowlist SIGA transformada em no-op (`ensureAuthorizationCapture`).
- [decisao] `dfe-transport.ts`: comentario de referencia siga ajustado.
- [testes] Testes atualizados (governador, materializacao, politica, despacho, stress, harness, verificacao). Typecheck, build e suite (1943 testes) verdes.
- relates_to [[Remocao completa do fluxo de coleta de saida antigo (2026-12-28)]]
- relates_to [[Modulo DF-e]]