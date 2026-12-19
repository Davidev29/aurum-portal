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

## Notas emitidas (SAÍDA) e recuperação por chave

- A distribuição nacional nunca entrega a NF-e ao emitente (NT 2014.002):
  emitidas vêm do SIGA/SEFAZ-CE (coleta automática), do portal SEFAZ-CE por
  chave ou de importação XML/ZIP. O caminho SIGET/DT-e foi removido.
- **Coleta SIGA automática:** o worker `startDfeSigaAutomatico` roda em
  segundo plano (tick de 6 h) só para empresa PJ ativa com UF=CE e e-CNPJ
  vinculado. Ele abre uma sessão invisível do `builtin-siga-sefaz-ce`, exporta
  o detalhamento XLSX (NF-e/NFC-e, Emissor, por mês), faz o parse fail-closed e
  enfileira as chaves em `dfe_portal_jobs`; cada chave vira um documento com
  status COLETANDO (ou DENEGADO).
- **Download do XML:** a fila principal é `dfe_chave_jobs` (DF-e por chave,
  `consChNFe`). Nota própria (641) e NFC-e (618) são baixadas pelo Portal DFe da
  SVRS por certificado (`svrs-download-xml-client.ts`, NF-e e NFC-e, sem
  captcha). O worker fiscal drena em série com o portal: primeiro a fila de
  chaves, depois a verificação de status, e por último `dfe_portal_jobs`
  (portal NF-e-CE por mTLS, último recurso com captcha).
- **Recuperação por chave de acesso:** a fila durável `dfe_chave_jobs`
  (migração v43) guarda cada chave colada/importada ou coletada no SIGA com
  status, tentativas e backoff. O orquestrador (`dfe-chave-recovery.ts`)
  consulta `consChNFe` só quando há chance real: nota própria (CNPJ consultado =
  emitente) e NFC-e são classificadas sem gastar cota; **641** vira
  `sem_acesso` (contratual do emitente), **656** aplica backoff compartilhado e
  interrompe o lote, `resNFe` vira `aguardando_ciencia` (nunca promove a
  completo) e evento de cancelamento é absorvido. Falha de uma chave não
  derruba as demais.
- **Verificação de status:** `dfe_status_checks` (v53) agenda `consSitNFe` por
  documento arquivado (lease, orçamento de 18 consultas/h por CNPJ, backoff em
  656). Cancelada/denegada/inexistente são terminais; autorizada é rechecada
  diariamente; CANCELADO/DENEGADO nunca regridem. Eventos devolvidos entram na
  trilha e `nfeProc` é arquivado quando vier.
- **Tela:** Central → "Recuperar notas"
  (`src/components/dfe/dfe-recovery-dialog.tsx`), só com a fila por chave
  (enfileirar, processar agora, acompanhar progresso, tentar de novo/cancelar).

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
  `sem_acesso` sem portal, 656 → `bloqueado`/backoff, sem certificado → retry,
  erro terminal fora da fila automática.
- `tests/unit/dfe-xml-por-chave.test.ts` e `dfe-distribuicao-client.test.ts` —
  classificação do lote (procNFe/resNFe/evento), 641/656/618/137, cUFAutor por
  UF e docZip gzip/corrompido.
- `tests/unit/dfe-status-runner.test.ts` e `dfe-nsu-quota.test.ts` — sweep de
  status (autorizada/cancelada/656/orçamento) e janela de 18 consultas/h
  compartilhada por CNPJ.
- `tests/unit/dfe-siga-xml-lote.test.ts` — classificação do arquivo do SIGA
  (XLSX × lote fiscal XML) e ingestão do lote.
- `tests/unit/dfe-siga-xlsx.test.ts` e `dfe-siga-sessao-fonte.test.ts` —
  parser do XLSX do SIGA (Indicadores, analítico, DV, emitente, período,
  fail-closed) e fonte por sessão invisível (solicitar, aguardar, baixar).
- `tests/unit/dfe-siga-automatica.test.ts` — tick: sem fonte, UF fora do
  Ceará, elegibilidade e status COLETANDO/CANCELADO/DENEGADO.
- `tests/unit/dfe-recovery-dialog.test.tsx` — diálogo só com a fila por chave.
- `tests/e2e/dfe-recovery-electron.spec.ts` — tela "Recuperar notas" no Electron
  real.
- A suíte de coleta NFS-e (`nfse-tomadas`, cursor NSU, acervo canônico) deve permanecer verde.

## Certificado

Suporta A1 (.pfx) via cofre. Senha nunca em log. Certificado inválido marca
company como DFE_CERT_ERROR e pula o CNPJ sem travar os demais.
