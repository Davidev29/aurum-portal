# Módulo DF-e (Documentos Fiscais Eletrônicos)

Coleta de NF-e (55), NFC-e (65), CT-e (57), CT-e OS (67), MDF-e (58) e eventos
emitidos contra o CNPJ da empresa, via webservice nacional NFeDistribuicaoDFe.

## Adaptação ao sistema existente (Electron)

O repositório é um app desktop Electron + Next.js. O módulo foi implementado
seguindo os padrões existentes:

- Backend: `electron/main/dfe/` (handlers, repos, sync, parser, storage, clients)
- Frontend: `src/app/central-notas-fiscais/` (rota raiz, menu primário), `src/components/dfe/`, `src/lib/dfe-api.ts`, `src/lib/dfe-queries.ts`
- A Central raiz é somente leitura (consulta/conferência/relatórios). A **NFS-e coletada** aparece na Central como modelo próprio (aba NFS-e), lida por adaptador somente leitura; a gestão da coleta fica em `src/app/nfse/coletas/`.
- Banco: migration v31 (`dfe_nsu_control`, `dfe_documents`, `dfe_events`, `dfe_sync_logs`)
- IPC: canais `dfe:*` em `shared/contracts.ts` e preload
- Settings: `dfeModuleEnabled` (default true). CT-e (57/67) e MDF-e (58) são
  coletados nativamente pelo Worker via `CTeDistribuicaoDFe`/`MDFeDistribuicaoDFe`
  (NSU próprio por serviço); `dfeCteEnabled`/`dfeMdfeEnabled` nascem `true`
  (kill-switch opcional por serviço em Configurações).

A NFS-e via ADN é coletada pelo **mesmo Worker** (passo NFS-e, flag
`dfeNfseEnabled`) chamando o serviço NFS-e existente, que segue como **dono único**
do cursor `nfse_nsu_control` e do acervo `nfse_collected_notes`. Com
`dfeModuleEnabled=false`, a NFS-e manual continua funcionando.

## Notas emitidas (SAÍDA), recuperação por chave e por período

- A distribuição nacional nunca entrega a NF-e ao emitente (NT 2014.002):
  emitidas vêm do portal SEFAZ/DT-e (worker + ações manuais) ou de importação
  XML/ZIP.
- O **worker de emitidas** roda **1× por dia** (primeiro tick 30 s após o boot)
  e também **sob demanda** (`dfe:saidas:runNow`). Ele drena
  `dfe_saida_coverage` por competência, com backoff, teto de portal por
  execução e reconciliação pelos documentos já arquivados.
- **Recuperação histórica por período:** `dfe:saidas:recuperarPeriodo`
  enfileira qualquer faixa de competências (até 240 meses) na cobertura. A
  inteligência fiscal processa também meses **fora** da janela automática
  (mês corrente + 2), solicitando no portal, aguardando a SEFAZ e baixando.
- **Recuperação por chave de acesso:** a fila durável `dfe_chave_jobs`
  (migração v43) guarda cada chave colada/importada com status, tentativas e
  backoff. O orquestrador (`dfe-chave-recovery.ts`) consulta `consChNFe`;
  rejeição **641** (nota emitida) encaminha a competência extraída da própria
  chave para o portal DT-e; **656** aplica backoff e interrompe o lote; falha
  de uma chave não derruba as demais.
- **Tela:** Central → "Recuperar notas"
  (`src/components/dfe/dfe-recovery-dialog.tsx`). A fila de emitidas abre com
  **todas as empresas** (empresa, situação, competências, documentos, próxima
  ação e **conclusão estimada**), filtra ao escolher uma empresa na página ou no
  diálogo, mostra o detalhe por competência e permite **reabrir** linhas travadas
  (`dfe:saidas:retry`). A estimativa é pura e testável
  (`shared/dfe-saida-eta.ts`): SIGET até ~48 h, carência de download e fila
  serializada pelo teto de ações de portal. Há ainda fila por chave e execução
  sob demanda.

## Fluxo NSU

1. Para cada CNPJ ativo, controle próprio em `dfe_nsu_control`.
2. Consultar distribuição informando `ultNSU`.
3. Tratar cStat: 137 (sem docs), 138 (docs, loop até <50), 656 (backoff).
4. Persistir `ultNSU` apenas após processar o lote.

## Pipeline durável e backfill em massa (v34)

Para empresas com milhares de documentos na primeira coleta (histórico de meses):

- **Inbox (`dfe_inbox_items`)**: cada `docZip` é gravado cru sob `dfe-inbox/`
  (escrita atômica tmp+rename, caminho por NSU+hash) e registrado antes da
  aplicação. O cursor só avança com o lote aplicado ou em quarentena.
- **Quarentena (`dfe_quarantine`)**: parse nulo, schema desconhecido ou
  divergência de atribuição preservam o XML cru com motivo codificado e não
  travam a fila (um item venenado não bloqueia os demais). Falha de infra
  (disco/DB) retém o NSU e a reentrega reaplica só o que faltou.
- **Jobs (`dfe_jobs`)**: PDF, ciência e completude por chave são filas duráveis
  com dedupe, tentativas, backoff e estado terminal `dead` visível. O PDF saiu
  do caminho crítico do sync (limite por invocação + drenagem no Worker Bot).
- **Fatias**: worker/syncAll processam no máximo 40 lotes (2.000 docs) por
  empresa/serviço/ronda e continuam nas rondas seguintes (follow-up adaptativo).
- **Ciência limitada**: máx. 100 manifestações automáticas por invocação,
  priorizando a janela de 10 dias, com rotação anti-starvation.
- **Contabilidade**: `SyncResult` e `dfe_sync_logs` expõem
  recebidos = novos + upgrades + eventos + duplicados + quarentena.
- **Eventos e UI**: broadcasts coalescidos (backend e debounce no renderer)
  para não invalidar a lista a cada documento em backfills grandes.

## Listagem paginada (lazy loading)

A Central lista documentos com paginação **server-side** (`dfe:documents:listPage`):
filtros (empresa/modelo/status/CFOP/direção/contraparte/datas/busca), ordenação
cronológica, totais e contadores são resolvidos no backend e apenas a página
atual trafega para a tela (DTO sem `rawResumoJson`). Metadados de busca/ordenação/
valor são materializados por documento (migração v35, backfill idempotente na
primeira consulta paginada). Canais auxiliares: `dfe:documents:listIds`
(seleção em lote do filtro inteiro) e `dfe:documents:partyOptions` (opções dos
comboboxes de contraparte). O canal legado `dfe:documents:list` permanece para
chamadores internos/testes.

## Ciência automática

Documentos novos com status RESUMO recebem evento 210210 (Ciência da Operação)
via RecepcaoEvento. Após, próxima consulta baixa XML completo (status COMPLETO).
Confirmação/Desconhecimento/Operação não realizada são manuais via UI.

## Testes

- `tests/unit/dfe-parser.test.ts`
- `tests/unit/dfe-idempotencia.test.ts`
- `tests/unit/dfe-nsu.test.ts`
- `tests/unit/dfe-volume-flow.test.ts` — backfill fatiado (600 itens), 656 no
  meio do stream, item venenado em quarentena, reentrega duplicada, fila de
  PDF e teto de ciência.
- `tests/stress/dfe-volume-20k.test.ts` (`npm run test:stress`) — 20.000 itens
  em 400 lotes com contabilidade fechada.
- `tests/unit/dfe-pagination.test.ts` — paridade da paginação com
  `listAllOrFiltered` ( concatenação de páginas), totais, busca, contraparte,
  dedupe todas-empresas e opções de contraparte.
- `tests/stress/dfe-pagination-20k.test.ts` — primeira página, página profunda
  e filtros sobre 20.000 linhas semeadas.
- `tests/unit/dfe-chave-recovery.test.ts` — fila por chave: enfileiramento
  idempotente, download real via `consChNFe` (banco e acervo reais), 641 →
  portal + cobertura, 656 → backoff, sem certificado → retry, erro terminal
  fora da fila automática.
- `tests/unit/dfe-saida-eta.test.ts` — prazo estimado: fases, terminalidade,
  intervenção sem data inventada, serialização da fila e agrupamento por empresa.
- `tests/unit/dfe-saida-portal-script.test.ts` — script de solicitação executado
  num DOM real (jsdom): preenche `input[type=month]` e o último dia do mês
  (inclui 29/02 em ano bissexto); regressão de sintaxe/semântica.
- `tests/unit/dfe-saida-download.test.ts` — captura de download: sessão de
  origem, expiração por TTL e liberação da pendência mesmo com arquivo
  rejeitado (nunca trava a próxima coleta).
- `tests/unit/dfe-recovery-dialog.test.tsx` — lista de emitidas por empresa:
  todas por padrão, prazo estimado, intervenção e filtro ao escolher empresa.
- `tests/e2e/dfe-recovery-electron.spec.ts` — tela "Recuperar notas" no Electron
  real: fila por chave e período histórico renderizados.
- A suíte de coleta NFS-e (`nfse-tomadas`, cursor NSU, acervo canônico) deve permanecer verde.

## Certificado

Suporta A1 (.pfx) via cofre. Senha nunca em log. Certificado inválido marca
company como DFE_CERT_ERROR e pula o CNPJ sem travar os demais.
"""