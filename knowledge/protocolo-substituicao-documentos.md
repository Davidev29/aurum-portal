---
title: Protocolo e Substituição de Documentos
type: note
tags:
- documentos
- protocolo
- substituicao
- obrigacoes
permalink: aurumbit-portal/protocolo-substituicao-documentos
---

# Protocolo e Substituição de Documentos

- [regra] Substituição é POR DOCUMENTO: `obligations:protocol` aceita `targetFileId`; `registerProtocol` valida que o alvo é do MESMO cliente/obrigação/competência, está arquivado e ativo (registered/complemented), marca SÓ ele como `superseded` e devolve `replacedFileId`. Sem alvo, o Main mantém a escolha automática anterior.
- [quarentena] O handler move para `.quarantine` apenas o alvo substituído nesta operação. Antes ele varria TODOS os `superseded` da competência, o que fazia complementares anteriores sumirem da visão do operador.
- [lista] `obligations:documents` devolve `protocoled` (protocolos ativos principal/complementar) além de `ready`/`attention`; os resolvidos continuam fora de `attention`.
- [preview] `files:previewDocument({ fileId })` resolve o caminho no Main (nunca vem do renderer) e devolve `StagedDocumentPreview` (PDF por token; imagem/texto por conteúdo). `DocumentReviewDialog` usa isso para o olhinho de documentos já arquivados.
- [ui] `conference-dropzone.tsx`: modal lista os protocolos da competência com olhinho e botão "Substituir" por linha; a confirmação usa `ConfirmDialog` padronizado e chama `replace` com o `targetFileId`. "Complementar" continua preservando todos os protocolos.
- [protocolo-novo] O documento entrante mantém o próprio protocolo (lido/digitado); o protocolo antigo fica como histórico `superseded`, e a baixa (`obligation_deliveries`) é a mesma ocorrência (upsert por cliente/obrigação/vencimento).
- [decisao-duplicidade] (21/dez/2026) Na Conferência, escolher "Substituir" ou "Complementar" NÃO protocola mais na hora: o documento é arquivado em modo review e o item vira `protocol-review` (ícone verde) com `pendingProtocolFileId`, `duplicateDecision` e `duplicateTargetFileId`; o envio só ocorre no clique explícito em Protocolar, que chama `obligations:protocol` com a decisão e o alvo. A decisão pendente sobrevive ao restore da fila (`conference-queue.ts`).
- [testes] `tests/unit/protocol-decisions.test.ts` (alvo explícito, alvo inválido, complemento com pai), `tests/unit/files-mandate-integration.test.ts` (protocoled, substituição preserva o principal, previewDocument).
- [visualizador] (20/dez/2026) `DocumentPanelItem` passou a expor `fileName` (`document_files.storedName`) e `protocoledAt` (`protocol_records.createdAt`, via left join em `listByClientObligationCompetence`); o schema IPC é `documentPanelItemSchema` em `shared/contracts.ts`.
- [ui-protocolados] (20/dez/2026) O painel D20 do calendário (`ObligationDocumentsPanel`) renderiza a seção "Protocolados" com protocolo, data, nome do arquivo e um olhinho (ícone) que abre `ProtocolViewerDialog`; o modal do dia (`DayDeliveryDialog`) mostra o mesmo olhinho ao lado de cada obrigação com protocolo ativo na competência. O visualizador é centralizado e somente leitura: detalhes à esquerda (protocolo copiável, obrigação, vencimento, data do protocolo, tipo/nome do arquivo, cliente, competência, situação e confiança) e prévia do arquivo à direita por `files:previewDocument`; quando há mais de um protocolo na competência, um seletor alterna principal/complementar. `DocumentPanelItem` expõe `fileName`, `protocoledAt`, `dueDate` e `traceCode` (os três últimos de `protocol_records`). A conferência de substituição (`conference-dropzone.tsx`) usa o mesmo visualizador; a prévia compartilhada vive no hook `use-document-preview.ts`, extraído de `DocumentReviewDialog`.
- [rastreio] (20/dez/2026) Cada protocolo novo recebe um código público imutável `AUR-XXXXXX-000` (`shared/protocol-trace.ts`): 6 caracteres de alfabeto sem ambiguidade visual + sequência global de 3 dígitos persistida em `protocol_trace_sequence`. Gravado em `protocol_records.trace_code` (migração v59, índice único parcial); registros anteriores à v59 são retro-preenchidos em hex do rowid e a sequência inicia no maior rowid. Exposto em `DocumentPanelItem.traceCode` e no contrato `files:protocolRecords`; aparece no card do painel, na lista da conferência e no visualizador, com botão de copiar.
- [interacao-calendario] (20/dez/2026) No modal do dia, SOMENTE a caixinha ✅ alterna a baixa (`onToggle`); a área livre da linha abre o `ProtocolViewerDialog` quando há protocolo ativo na competência e, sem protocolo, o painel de documentos da obrigação. O olhinho à direita da linha sinaliza o protocolo disponível.
- [animacao-carga] (20/dez/2026) O carregamento da prévia do protocolo usa `PreviewLoadingAnimation` (`src/components/ui/preview-loading-animation.tsx`), a mesma animação de quadrinhos do painel de notas fiscais.

- relates_to [[Reconhecimento de Documentos (Conferência)]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Testes e Qualidade]]
