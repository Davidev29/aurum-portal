---
title: Reconhecimento de Documentos (Conferência)
type: note
tags:
- documentos
- reconhecimento
- obrigacoes
- layouts
permalink: aurumbit-portal/reconhecimento-documentos
---

# Reconhecimento de Documentos (Conferência)

- [orquestrador] `src/lib/document-recognition.ts` concentra o fluxo puro (extração injetada): planejar (molde ativo + ao menos 1 identidade; CNPJ/competência/razão social no máximo 1 — ausência não descarta o layout) → sondar (âncoras de TODOS os layouts agrupadas por `layoutSignature`, nomes sintéticos remapeados de volta, lotes de até 160 âncoras pelo contrato IPC de 200) → avaliar (identidade lida, CNPJ válido, CNPJ de cliente ativo, razão social, competência, obrigação ativa, especificidade, confiança média) → decidir (sem layout, ambíguo ou reconhecido; cliente encontrado/desconhecido/ambíguo).
- [multi-layout] `document_templates.obligation_id` é índice NÃO único: uma obrigação aceita N moldes ativos (ex.: encerramento fiscal de várias prefeituras). O reconhecimento avalia todos os layouts; dois layouts da MESMA obrigação nunca viram ambiguidade (mesmo destino). Provado em `tests/unit/document-templates-multi-layout.test.ts` e `tests/unit/document-recognition.test.ts`.
- [semantica-ui] "Não parametrizado" fala só de MOLDE: aparece quando nenhum layout reconheceu o documento. Layout reconhecido sem cliente = "Cliente não identificado"; CNPJ lido com 2+ clientes = "Cliente ambíguo"; obrigação/competência em falta têm selo próprio. Fonte única em `conferenceQueueBadge` (`src/lib/conference-queue.ts`).
- [cnpj-lido] O CNPJ extraído do documento (`extractedCnpj`) é preservado no item da fila mesmo sem cliente correspondente (antes era descartado), agrupa desconhecidos pelo CNPJ e sobrevive ao restore da fila junto de `clientMatchCount`/`gap`.
- [sem-clientes] Sem nenhum cliente cadastrado, o layout ainda é reconhecido: a mensagem diz que nenhum cliente está cadastrado (e mostra o CNPJ lido), nunca "Não parametrizado".
- [robustez] Falha de um lote de extração cai para extração do grupo e depois âncora a âncora; layouts idênticos extraem uma vez; ordem de avaliação é determinística (score, âncoras lidas, especificidade, nome).
- [testes] `tests/unit/document-recognition.test.ts`, `tests/unit/conference-queue.test.ts`, `tests/unit/document-templates-multi-layout.test.ts`.

- relates_to [[Renderer e Telas]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Testes e Qualidade]]
