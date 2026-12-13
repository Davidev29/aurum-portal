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
- [testes] `tests/unit/protocol-decisions.test.ts` (alvo explícito, alvo inválido, complemento com pai), `tests/unit/files-mandate-integration.test.ts` (protocoled, substituição preserva o principal, previewDocument).

- relates_to [[Reconhecimento de Documentos (Conferência)]]
- relates_to [[Banco de Dados e Migrações]]
- relates_to [[Testes e Qualidade]]
