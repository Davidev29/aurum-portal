# ADR 0020 — Coleta NFS-e no Worker DF-e e na Central de notas

- **Status:** Aceito
- **Data:** 09/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** 0011, 0016, 0017, 0018, 0019

## Contexto

O módulo DF-e (`electron/main/dfe`, `src/app/central-notas-fiscais`) já coleta NF-e (55),
NFC-e (65), CT-e (57/67), GTV-e (64) e MDF-e (58) por NSU, com um Worker (sweep) no processo
main, inbox durável, quarentena, fila de PDF e uma Central de notas. A NFS-e vive em um
subsistema separado (`electron/main/nfse`) com seu próprio cursor (`nfse_nsu_control`),
acervo (`nfse_collected_notes`), acervo canônico em disco e renderer DANFSe.

O produto quer a NFS-e dentro da Central de notas como um **novo modelo**, com o Worker
**buscando e monitorando** a NFS-e sem quebrar o que já existe. Um mapeamento do código
mostrou que a Central e o parser DF-e assumem em vários pontos uma **chave numérica de 44
dígitos** (parse, direção, storage, dedupe, paginação, UI), enquanto a chave nacional da
NFS-e é **alfanumérica de 50 posições**. Unificar os pipelines nesta fase significaria
tocar nesses pontos e nos CHECKs de banco (`dfe_inbox_items`, `dfe_service_nsu_control`),
além de separar semânticas de eventos e manifestação.

## Decisão

1. **Arquitetura A (Adotada):** a coleta NFS-e permanece dona do seu acervo e cursor
   (`nfse_collected_notes`, `nfse_nsu_control`). O Worker DF-e **orquestra** a coleta
   chamando o serviço existente `buscarTomadas()` (`electron/main/nfse/application/tomadas-service.ts`).
2. **Dono único do cursor:** somente `buscarTomadas()` grava `nfse_nsu_control`. O Worker
   nunca consulta o ADN por conta própria em paralelo.
3. **Lock único por empresa:** Worker e gatilho manual compartilham o mesmo lock em memória;
   uma segunda chamada concorrente não consulta o ADN.
4. **Central como leitora:** a Central de notas ganha uma aba NFS-e **somente leitura** por um
   adaptador (`src/lib/central/nfse-coletas-read.ts`) sobre `nfse:coletas:list|get` +
   `files:explorer:read|download`. A escrita (buscar/importar/remover/regenerar) fica em
   `/nfse/coletas`.
5. **Sem fusão no pipeline DF-e nesta fase:** a NFS-e não entra em `dfe_documents` nem no
   parser de 44 dígitos. A unificação física pode ser reavaliada no futuro (ADR próprio).
6. **Gate fail-closed:** o passo NFS-e do Worker roda somente com
   `dfeModuleEnabled && dfeNfseEnabled && nfseModuleEnabled`; ambiente de produção exige
   `nfseProductionEnabled && nfseRealTransportEnabled`.
7. **Controle de consumo:** cooldown por empresa, backoff exponencial em erro, teto de
   documentos por ronda, isolamento de falha por empresa e auditoria
   (`nfse.tomadas_buscadas` com `origem: 'worker' | 'manual'`).

## Alternativas consideradas

- **Arquitetura B — NFS-e como serviço pleno do pipeline DF-e.** Rejeitada nesta fase: risco
  alto de regressão nos pontos de suposição de 44 dígitos, nos CHECKs de banco e na
  semântica de eventos; o benefício (uma única tabela) não compensa o risco diante do
  requisito explícito de não quebrar nada.
- **Manter a coleta NFS-e apenas manual.** Rejeitada: o requisito é o Worker buscar e
  monitorar a NFS-e.
- **Duplicar o cursor (Worker grava outro cursor).** Rejeitada: risco de lacuna/dupla consulta
  ao ADN.

## Consequências

- **Positivas:** baixo risco de regressão (nenhuma mudança no pipeline de 44 dígitos); testes
  existentes de coleta NFS-e continuam válidos; a NFS-e aparece na Central como modelo novo;
  um único cliente ADN e um único cursor.
- **Negativas:** convivem dois acervos (`nfse_collected_notes` e `dfe_documents`); a aba
  NFS-e da Central tem paginação/filtro próprios; o teste de isolamento da UI DF-e precisa
  ser deliberadamente ajustado para permitir o adaptador de leitura (mantendo a proibição de
  escrita). A reavaliação da unificação fica registrada como possível ADR futuro.
