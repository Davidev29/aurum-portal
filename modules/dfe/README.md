# Módulo DF-e (Documentos Fiscais Eletrônicos)

Coleta de NF-e (55), NFC-e (65), CT-e (57), CT-e OS (67), MDF-e (58) e eventos
emitidos contra o CNPJ da empresa, via webservice nacional NFeDistribuicaoDFe.

## Adaptação ao sistema existente (Electron)

O repositório é um app desktop Electron + Next.js. O módulo foi implementado
seguindo os padrões existentes:

- Backend: `electron/main/dfe/` (handlers, repos, sync, parser, storage, clients)
- Frontend: `src/app/central-notas-fiscais/` (rota raiz, menu primário), `src/components/dfe/`, `src/lib/dfe-api.ts`, `src/lib/dfe-queries.ts`
- A Central raiz é somente leitura (consulta/conferência/relatórios). O módulo NFS-e permanece isolado em `src/app/nfse/` (sem alterações).
- Banco: migration v31 (`dfe_nsu_control`, `dfe_documents`, `dfe_events`, `dfe_sync_logs`)
- IPC: canais `dfe:*` em `shared/contracts.ts` e preload
- Settings: `dfeModuleEnabled` (default true). CT-e (57/67) e MDF-e (58) são
  coletados nativamente pelo Worker via `CTeDistribuicaoDFe`/`MDFeDistribuicaoDFe`
  (NSU próprio por serviço); `dfeCteEnabled`/`dfeMdfeEnabled` nascem `true`
  (kill-switch opcional por serviço em Configurações).

A NFS-e via ADN permanece intocada. Com `dfeModuleEnabled=false`, a NFS-e
continua funcionando 100% igual.

## Fluxo NSU

1. Para cada CNPJ ativo, controle próprio em `dfe_nsu_control`.
2. Consultar distribuição informando `ultNSU`.
3. Tratar cStat: 137 (sem docs), 138 (docs, loop até <50), 656 (backoff).
4. Persistir `ultNSU` apenas após processar o lote.

## Ciência automática

Documentos novos com status RESUMO recebem evento 210210 (Ciência da Operação)
via RecepcaoEvento. Após, próxima consulta baixa XML completo (status COMPLETO).
Confirmação/Desconhecimento/Operação não realizada são manuais via UI.

## Testes

- `tests/unit/dfe-parser.test.ts`
- `tests/unit/dfe-idempotencia.test.ts`
- `tests/unit/dfe-nsu.test.ts`
- Suite NFS-e existente deve permanecer verde (1188 testes).

## Certificado

Suporta A1 (.pfx) via cofre. Senha nunca em log. Certificado inválido marca
company como DFE_CERT_ERROR e pula o CNPJ sem travar os demais.
"""