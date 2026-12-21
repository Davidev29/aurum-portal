---
title: Faturamento de Declarações (PGDAS/ECF)
type: note
tags:
- faturamento
- receita
- pgdas
- ecf
- obrigacoes
permalink: aurumbit-portal/faturamento-declaracoes
---

# Faturamento de Declarações (PGDAS/ECF)

Histórico de receitas por cliente lido de declarações, com retificação aplicada por diferença.

- [parser] `shared/revenue-declaration.ts` é puro e fail-closed: lê blocos de receita bruta/faturamento/RBA/base de cálculo/mercado interno/mercado externo, aceita moeda pt-BR (`1.234,56`, `1.234`, `1.234,5`) e variações de extração (`76.229.38` com ponto decimal, `1,284.81` com milhar misto), competência `MM/AAAA`, `AAAA-MM`, `MM-AAAA` e mês abreviado, suporta 1 ou N meses por bloco, consolida por competência e calcula maior/menor mês por valor. Duplicidade no mesmo bloco mantém o MAIOR valor e diagnostica (nunca soma componentes). **Mercado interno + mercado externo da mesma competência são SOMADOS** (são receitas distintas do mesmo faturamento do cliente); folha de salários encerra o bloco e não entra. Detecta retificadora pelo radical `retific` e a competência declarada em linhas de declaração/competência/período. Limites: 240 meses por bloco, 2.000 linhas.
- [pgdas-pa] (21/dez/2026) Na PGDAS a seção 2.2 lista os meses ANTERIORES e o mês da PA (Período de Apuração) aparece na 2.1 como RPA/Total de Receitas Brutas, sem token de mês. `extractPaRevenue` prioriza `Receita Bruta do PA (RPA)` > `Total de Receitas Brutas` (coluna Total ou soma interno+externo) > `Receita` do demonstrativo, ignorando linhas acumuladas; o coletor completa o mês da declaração quando o bloco não o contém, e o wizard mostra esse valor como "valor do PA".
- [tabelas] Migração v64: `client_revenue_history` (cliente, obrigação, competência, fonte, valor, valor anterior, delta, documento, retificadora; único cliente+competência+fonte), `client_revenue_imports` (idempotência por sha256 do documento + fonte) e colunas `document_templates.revenue_collection_enabled` / `revenue_collection_sources_json`. v65 acrescenta `source_label` no histórico/importações e `document_templates.revenue_source_label` (rótulo livre; a lista fixa de fontes não é mais usada na UI).
- [retificacao] A retificação grava o valor declarado como verdade da competência, preservando `previous_value_centavos` e `delta_centavos` (novo − anterior); a diferença fica auditável e nunca é aplicada duas vezes porque `client_revenue_imports` é único por (sha256, fonte). Retificação de competência inexistente cria o mês.
- [fluxo] Wizard do Robô ganhou a etapa "Faturamento" antes da Finalização: o operador marca no documento o bloco inteiro de receitas ou cada mês (âncoras tipo `revenue`, várias permitidas), liga a flag e pode dar um rótulo livre à fonte. A tela mostra "Faturamento da competência" a partir da competência lida na etapa anterior e dos valores parseados do bloco. No `commitArchive` de um documento desse molde, `electron/main/documents/revenue-collector.ts` extrai as âncoras de receita, parseia e aplica no histórico. A baixa da obrigação continua sendo registrada pelo protocolo da mesma ação; a coleta é acessória e nunca derruba o arquivamento.
- [resumo] `shared/revenue-collection.ts#summarizeRevenueMonths` consolida por competência (linha mais recente) e devolve maior/menor mês e total; `source` é bucket de armazenamento e `sourceLabel` é o nome livre exibido.
- [testes] `tests/unit/revenue-declaration.test.ts`, `client-revenue.test.ts`, `revenue-collector.test.ts`, `document-templates-multi-layout.test.ts` e `robot-wizard.test.ts`.
- [declaracao-pdf] (21/dez/2026) No detalhe do cliente, o botão "Declaração de faturamento" abre um modal com período (padrão: últimos 12 meses FECHADOS, terminando no mês anterior ao atual; personalizado até 60 meses), tabela por competência (origem, valor, diferença) e total. Gera PDF no Modelo Timbrado com tabela de 2 colunas (competência + faturamento, sem origem), resumo (total, média, maior e menor mês), assinaturas CENTRALIZADAS com espaçamento (empresa + contador/CRC) e cidade do cliente (ou do escritório) com a data do dia. `ReportSection` ganhou `align` e `spacingAfter`, e `ReportTable` ganhou `align` por coluna.
- [ipc-revenue] (21/dez/2026) IPC `revenue:summary { clientId, from, to }` (competências AAAA-MM) devolve o resumo consolidado do histórico no período (`months`, `maxMonth`, `minMonth`, `totalCentavos`). O perfil do escritório ganhou `accountantName`/`accountantCrc`, editáveis em Configurações → Responsável e inscrições.
- [documentos-protocolados] (21/dez/2026) Quando o período não tem receita, o modal procura documentos **já protocolados** do cliente cujo molde tenha coleta de faturamento e âncora `revenue`: `revenue:protocoledCandidates` lista e `revenue:collectProtocoled` reextrai cada arquivado (o adaptador resolve qualquer caminho relativo sob a raiz), aplica no histórico (idempotente por sha256+fonte) e invalida o resumo. Assim o botão nunca existe sem documento atrelado: sem candidatos, a tela explica que falta parametrizar/protocolar uma declaração.

- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Reconhecimento de Documentos (Conferência)]]
- relates_to [[Testes e Qualidade]]
