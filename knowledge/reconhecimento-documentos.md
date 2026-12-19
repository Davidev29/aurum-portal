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
- [motor-lexical-implementado] Implementação F1–F6 iniciada em 19/12/2026: núcleo puro em `shared/lexical/` (normalização, tokens, trigramas, BM25 com evidência, desempate escore→nome→id, orçamento); `ExtractionCache` em `electron/main/lexical/extraction-cache.ts` envolvendo o adaptador com TTL/LRU/invalidação; `TemplateIndex` e `CaseIndex` em `electron/main/lexical/`; IPC aditivo `recognition:rankTemplates`/`recognition:similarCases` em `shared/contracts.ts`; flag `AURUMBIT_RECOGNITION_LEXICAL=off|shadow|advisory` (padrão `off`); sugestões informativas na Conferência e apoio ao Robô. Invariantes de decisão preservadas; testes `tests/unit/extraction-cache.test.ts`, `tests/unit/lexical-*.test.ts` e `tests/unit/lexical-robot.test.ts`.

- relates_to [[Renderer e Telas]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Testes e Qualidade]]
