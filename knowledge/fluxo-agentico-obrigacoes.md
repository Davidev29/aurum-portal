---
title: Fluxo Agêntico de Obrigações
type: note
permalink: aurumbit-portal/fluxo-agentico-obrigacoes
tags:
- obrigacoes
- protocolo
- reconhecimento
- calendario
---

# Fluxo Agêntico de Obrigações

Mapeamento vivo e auditoria de lógica do módulo de obrigações em [FLUXO_AGENTICO_OBRIGACOES.md](../docs/FLUXO_AGENTICO_OBRIGACOES.md), com invariantes em `tests/unit/obligations-agentic-flow.test.ts`.

- [mapa] Seis etapas encadeadas: cadastro (departamentos/obrigações/grupos/vínculos), ingestão, reconhecimento, extração+evidência, protocolo manual/automático e baixa+cobrança. Guias de pagamento são documentos (âncoras de valor/código de barras + `manualData`), não entidade de cadastro; competência é mês de referência e entrega ocorre no mês seguinte (ADR 0021).
- [correcao-worker] Critério: `runCanonicalSweep`/`findPendingCanonicalFiles`/`canonicalizeOne` atuam só em `registered`/`complemented`. Antes protocolavam e davam baixa em `none`/`pending`/keep sem decisão humana.
- [correcao-numeracao] `nextProtocolTraceCode` insere a linha 1 de `protocol_trace_sequence` antes de incrementar; v59 inicializa com `INSERT ... VALUES (1, IFNULL((SELECT MAX(rowid)...),0))`. Antes, banco sem protocolos antigos ficava preso em `001`.
- [correcao-conflito] `registerProtocol` bloqueia `register` quando há qualquer protocolo ativo do mesmo cliente/obrigação/competência (não só mesmo hash); auditoria de sucesso do alvo só após a substituição; `attentionReason`/`autoProtocolEligible` limpos ao protocolar; portão de evidência unificado com `classifyAttention` e `commitArchive`.
- [correcao-reconhecimento] `evidenceLevel` não bloqueia `n/a`; ordenação por `evaluationLevel` antes do score; `sameTarget` exige destino resolvido; provas reprovadas rebaixam o nível; erros fatais de PDF falham rápido; estratégia `regex` devolve só os trechos casados; `shared/document-anchors.ts` separa código de barras de guia de protocolo oficial.
- [correcao-calendario] `generateDueNotifications` ignora ocorrências baixadas e regras inválidas; `setDelivery` limpa o aviso correspondente; `pruneObligationNotifications` remove órfãos em inativações/exclusões; departamentos inativos saem do calendário/avisos; `updateLink`/`setLink` persistem `sendToClient`; badge de não lidos respeita o limite da lista.
- [verificacao] `npm run verify` verde: typecheck, lint (0 erros), format:check e 1948 testes. Limitação documentada: gatilho de aviso é de dia exato, sem catch-up retroativo.

- relates_to [[Reconhecimento de Documentos (Conferência)]]
- relates_to [[Protocolo e Substituição de Documentos]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Testes e Qualidade]]
- [entrega] (31/dez/2026) Publicado em origin/main em 3 commits: 4378e31 (protocolo/numeração/worker), 67ad18c (reconhecimento/extração/guias), 267cd1d (calendário/cadastro/documentação e testes). Pre-push OK (format+lint+typecheck+1948 testes); CI 52899781720 iniciada.
