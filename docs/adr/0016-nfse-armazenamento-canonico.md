# ADR 0016 — Caminho canônico `DEPARTAMENTOS/FISCAL/NFS-e/ANO/COMPETENCIA/NFS-E N° número`, PDF local NT 008, XML fiscal

- **Status:** Aceito
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0009 (storage), 0011

## Contexto

O dono exige que toda nota emitida seja armazenada em
`DEPARTAMENTOS/[SETOR]/[OBRIGAÇÃO]/[ANO]/[COMPETÊNCIA]/NFS-E N° [NUMERO].pdf` e `.xml`,
onde ANO/COMPETÊNCIA derivam da competência da nota (dCompet). O PDF é gerado localmente
(NT 008 v1.02, adequação até 03/08/2026; API ADN v1.0 desativada em 10/08); o XML é o
documento fiscal.

## Decisão

1. O número é o da NFS-e autorizada (gerado pela Sefin), não o nDPS. Gravação só após
   autorização: etapa `staging → validar → rename atômico → indexar`.
2. ANO e COMPETÊNCIA derivam de `dCompet`; `dhEmi` e data de protocolo nunca nomeiam
   pastas.
3. Caminho construído somente a partir de pastas mapeadas em `client_folders`;
   saneamento, `realpath`, bloqueio de reparse points, colisão com sufixo ` (2)`,
   nunca sobrescrever.
4. Caminho absoluto não volta ao renderer nem para a auditoria: apenas `relativePath`,
   `sha256` e `files:<rootId>:<hmac16>`.
5. XML é imutável byte-a-byte (inclusive assinatura); PDF é auxiliar e não é regerado
   sobre o original (se falhar, entra em fila de regeneração — não reenvia a DPS).
6. `nfse_note_documents` é a fonte da verdade do acervo; `document_files` recebe projeção
   com `documentType: 'nfse'` na mesma transação.

## Consequências

- Positiva: conformidade com exigência do dono; acervo auditável.
- Negativa: escrita só após autorização; depende de fila canônica.
