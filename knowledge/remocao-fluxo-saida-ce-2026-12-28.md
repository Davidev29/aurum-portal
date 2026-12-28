---
title: Remoção do fluxo de coleta de saídas da SEFAZ-CE (28/12/2026)
type: note
tags:
  - dfe
  - fiscal
  - saida
  - sefaz-ce
  - remocao
permalink: aurumbit-portal/remocao-fluxo-saida-ce-2026-12-28
---

# Remoção do fluxo de coleta de saídas da SEFAZ-CE

- [decisao] (28/dez/2026) Removido da UI da Central de notas fiscais o menu de `NFC-e (65)` e `CT-e OS (67)` (abas `nfce` e `cte-os`), preservando `NF-e (55)` e `CT-e (57)` de entrada e a NFS-e.
- [decisao] Removido o passo de saída (SIGA) do orquestrador "Buscar novas notas" (`src/lib/busca-notas.ts`): o passo `saida` e os modelos `saidaNfe`/`saidaNfce` deixaram de ser oferecidos; `dfeSigaRunNow` não é mais chamado pelo fluxo de busca.
- [decisao] Removido o grupo "Saída" do diálogo `DfeBuscaNotasDialog` e a lógica de habilitação por UF (SIGA).
- [decisao] Removidos os botões `DfeSaidaStatusDialog` e `DfeAutonomiaPanel` da Central; adicionado o botão `DfeCollectionHealthPanel` ("Saúde da coleta") para acompanhamento em tempo real das notas de entrada baixadas.
- [preservado] Coleta de NF-e de entrada (distribuição DF-e) e CT-e (57) de entrada (serviço) permanecem intactas.
- [testes] Atualizados `tests/unit/dfe-busca-notas-dialog.test.tsx` e `tests/unit/busca-notas-opcoes.test.tsx` para refletir a remoção. Typecheck e suíte de testes verdes.
- relates_to [[Módulo DF-e]]