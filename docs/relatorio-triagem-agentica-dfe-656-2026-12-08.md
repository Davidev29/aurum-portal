# Triagem agêntica DF-e — 656 recorrente, saída zerada e “notas do dia”

> **Documento histórico.** Registra o estado em 8 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo DF-e](../knowledge/modulo-dfe.md)
> para o presente.

**Data:** 08/12/2026
**Método:** orquestração de 4 frentes em paralelo (mapa do módulo, worker/isolação, protocolo/certificado, direção/cronologia) + leitura somente-leitura do banco real de produção local + correção iterativa + suíte completa.
**Resultado:** 4 causas sistêmicas confirmadas, 11 pontos corrigidos, `typecheck` limpo, ESLint limpo nos arquivos tocados, **1316/1317 testes passando** (o único insucesso é intermitente, em teste não relacionado — passa isolado), `npm run build` OK. `npm run verify` para no `format:check` por 14 arquivos **pré-existentes** fora do escopo desta entrega (não foram tocados). `next-env.d.ts` foi regenerado automaticamente pelo `next build`.
**Não houve consulta nova à SEFAZ nesta fase.** Nenhum certificado, PFX ou XML de cliente foi copiado para o repositório.

---

## 1. Evidência real (banco `%APPDATA%\aurumbit-portal\aurumbit-portal.db`)

- **Antonio Marcos** (`20426311000124`, `ANTONIO MARCOS MORAES DOS SANTOS - UNIPESSOAL LTDA`):
  - 520 documentos no `company_id` dele: 496 legados com `consulta_cnpj` nulo; 23 com `consulta_cnpj = 20426311000124` (17 NF-e + 6 CT-e); 1 cancelado.
  - Dos 23 documentos com proveniência conhecida, **23 são de entrada e 0 de saída**. Não existe nenhum documento com `emitente_cnpj = 20426311000124` em todo o acervo — nem arquivado em outra empresa.
  - `dfe_nsu_control`: `ultNSU = maxNSU = 6179`, último sync `21:54Z`, `lastError = '656 consumo indevido'`, backoff até `22:54Z`. Logs: dois `656` reais, dois `138` (25 entradas, 1 entrada, **0 saídas**).
  - Certificado: e-CNPJ PJ `20426311000124` **e** e-CPF `01035637332`, ambos `source=windows` (sem PFX no cofre; exportação transitória já suportada). Cliente PF com mesmo nome existe e é distinto do cliente PJ.
- **Padrão em 33 CNPJs:** quase todos têm `ultNSU == maxNSU`, mas 8 apresentam `656` repetido (ex.: `49771391000137` 4×, `10861309000120` 3×, `20426311000124` 2×, `53795990000168`, `62519297000153`, `62661689000152`, `54509552000159`, `63604103000180`).
- **815 logs** têm `cnpj_consulta`/`ambiente` nulos (legado) e **30 logs** com `cStat='656'` cujo `erro` é na verdade `throttled: cooldown-1h` ou `throttled: backoff` — ou seja, **pulo local foi gravado como rejeição da SEFAZ**.
- No dia 08/12 havia 7 documentos materializados (`emission_ymd=2026-12-08`), 5 deles da Antonio Marcos. A queixa “não tem notas do dia” é explicada pelos defectos de materialização/fuso descritos abaixo, não por ausência de coleta.

---

## 2. Causas-raiz mapeadas pelas frentes agenticas

### C1 — Erro real e pulo local indistinguíveis (P0)
`dfe-sync.ts:1857-1918` gravava `cstat: companyCStat || '656'` para **qualquer** desfecho throttled, inclusive backoff/cooldown/orçamento decididos antes de chamar a SEFAZ. O worker somava tudo em `companiesSkippedCooldown`/`throttledCompanies`, e a UI inferia “completed” quando outro certificado da mesma empresa havia completado (`anyCompleted`). Resultado: 656 de verdade se misturava com “nem chegamos a consultar”, e a empresa com falha aparecia como success.

### C2 — 656 renovado pelo próprio sistema (P0)
O handler manual `dfe:sync` (`dfe-handlers.ts:493-511`) zerava o NSU quando a empresa não tinha documentos — que é exatamente o estado após um 656 (nada foi salvo). O clique seguinte consultava de novo dentro da janela de 1 h da NT 2014.002, renovando o bloqueio. Além disso, o `xMotivo` do 656 era descartado e sempre gravado como texto fixo, perdendo a distinção entre “intervalo de 1 h”, “ultNSU fora de sequência” e “>20 consultas/hora”. O worker também gravava `lastSyncAt` no ramo 656, fazendo a empresa parecer recém-sincronizada.

### C3 — Resultado por CNPJ não existia (P0)
O worker emitia só um evento `fetching` por empresa e um `completed` global; a renderer (`central-notas-fiscais/page.tsx:177-191`) marcava a empresa anterior como `completed` ao trocar de seleção. Não havia como o operador ver “este CNPJ falhou, este foi adiado, este não tinha documento”.

### C4 — Direção e “Hoje” com fontes divergentes (P0)
- `shared/dfe-direcao.ts:136-140` exigia que `consultaCnpj` estivesse em `companySet` para aceitar `emitente == consultaCnpj` como SAÍDA. Com cadastro PF (CPF) e e-CNPJ (CNPJ, caso Antonio Marcos), a nota emitida virava ENTRADA por inferência.
- `e-direcao` não era repassado à resolução local da tabela, e a paginada não via `autXML`.
- `ensureListMetadata` só corrigia `search_blob/sort_ts` nulos — `emission_ymd` nulo ou obsoleto sobrevivia. Atualizações do worker trocavam `dataEmissao` sem recalcular `sortTs/emissionYmd`.
- `extractEmissionYmd` interpretava `2026-12-08T00:00:00` (sem offset) no fuso da máquina; em UTC virava 07/12. O botão “Hoje” da tabela usava `new Date()` com fuso do navegador, não `America/Sao_Paulo`.

> **ERRATA (08/12, segunda rodada) — “saída zerada”:** a afirmação original desta nota estava **errada** e foi corrigida após conferência no banco e na NT 2014.002:
> - A distribuição nacional **não** entrega a NF-e ao emitente em nenhuma hipótese (tabela de atores: NF-e/resumo para Emitente = “Não”; `consChNFe` retorna rejeição 641 para o emitente). É por isso que **0 de 1863** documentos do acervo têm `emitente == consultaCnpj`.
> - Os 457 documentos com `emitente_cnpj = 54509552000159` (RR FRIOS) não vieram do certificado da RR FRIOS: 231 chegaram com `consulta_cnpj` nula (legado) e 226 quando a **SIGMA** (`53795990000168`, contabilidade autorizada no `autXML`) consultou. Não são prova de que a distribuição traga emitidas.
> - Portanto, `SAIDA=0` para a Antonio Marcos **não significa que ela não emite** (ela emite NF-e, confirmado pelo escritório): significa apenas que a fonte usada até aqui (distribuição NT 2014.002) é estruturalmente incapaz de trazer as próprias emitidas, em qualquer série/período. A correção dessa frente é a coleta pelo portal SEFAZ/DT-e (SIGET) + ingestão como SAÍDA — ver Adendo 10.

---

## 3. Correções aplicadas

| # | Correção | Arquivo |
|---|---|---|
| 1 | Classificador puro de desfechos (`consumo-indevido-656`, `cooldown-local`, `backoff-local`, `orcamento-sessao`, `sem-certificado`, `sem-documentos`, `sem-saidas-no-periodo`, `lote-pendente`, `quarentena`, …) com mensagem pt-BR, ação recomendada e política de retomada. Interpreta o `xMotivo` do 656 para escolher a ação da NT 2014.002. | `electron/main/dfe/dfe-sync-outcome.ts` (novo) |
| 2 | Worker registra `perCnpj[]` com desfecho individual (`companyId`, CNPJ, serviço, cStat real, severidade, action, nextRetryAt, documentos/eventos). Erro real vai para `errors` com prefixo `[codigo]`; pulo local não entra na trilha de falhas. Evento terminal por CNPJ substitui a inferência da UI. Detalhes expostos na barra do Worker. | `dfe-integrity-worker.ts`, `dfe-worker-status-bar.tsx`, `src/lib/dfe-api.ts` |
| 3 | 656 não sobrescreve mais `lastSyncAt`; backoff/cooldown/orçamento não são mais contados como “erro 656”. | `dfe-integrity-worker.ts`, `dfe-sync.ts` |
| 4 | `syncAllCompanies`: `try/catch` por empresa (uma exceção não encerra o lote), `cStat` honesto (`null` quando não houve resposta), `status: 'completed'` nunca mascarado por throttled/error, e `outcome/retry/detalhe` no resultado. | `dfe-sync.ts` |
| 5 | `xMotivo` do 656 sanitizado e persistido em `lastError`/`dfe_sync_logs.erro`, com CNPJ/CPF/chave redacionados. | `dfe-sync.ts` |
| 6 | Handler manual respeita backoff, cooldown de 1 h e recuo pós-656 **antes** de zerar NSU ou chamar a SEFAZ, com mensagem clara contendo a próxima janela. | `dfe-handlers.ts` |
| 7 | Resultado ausente do pool de verificação não interrompe mais a aplicação do restante do chunk. | `dfe-integrity-worker.ts` |
| 8 | `emitente == consultaCnpj` é SAÍDA (`consulta-emitente`) mesmo com cadastro PF/CPF, sem inferir destinatário. Tabela repassa `consultaCnpj` ao resolvedor local. | `shared/dfe-direcao.ts`, `dfe-documents-table.tsx`, `src/lib/dfe-api.ts` |
| 9 | `emission_ymd` nulo entra no backfill; worker recalcula `sortTs/emissionYmd` quando corrige `dataEmissao`; datas com horário e sem offset não deslocam o dia fiscal. Preset “Hoje” em `America/Sao_Paulo`. | `dfe-documents.ts`, `dfe-integrity-worker.ts`, `shared/dfe-direcao.ts`, `dfe-documents-table.tsx` |
| 10 | `SyncResult` expõe contadores por direção; consultas com entradas e zero saídas são reportadas como informação (`sem-saidas-no-periodo`), não como erro — com orientação para conferir o portal. | `dfe-sync.ts`, `dfe-sync-outcome.ts` |
| 11 | Limpeza de variável não usada que impedia ESLint limpo. | `dfe-documents.ts` |

Testes novos/ajustados: `tests/unit/dfe-sync-outcome.test.ts` (novo, 10 casos), `dfe-integrity-worker.test.ts` (per-CNPJ: 137 info, cooldown info sem erro, 656 erro com prefixo e `lastSyncAt` preservado, backoff), `dfe-direcao-cronologia.test.ts` (PF:CNPJ→SAÍDA, data sem offset, backfill `emission_ymd`), `dfe-documents-table.test.tsx` (Hoje em TZ não-SP), `dfe-central-complete.test.ts` e `dfe-volume-flow.test.ts` (expectativas alinhadas à semântica honesta).

---

## 4. Verificação

- `npm run typecheck` — limpo (renderer + Electron).
- ESLint dos 16 arquivos tocados — 0 erros.
- `npm test` — **141 arquivos, 1316/1317 testes**. Em execuções sucessivas, um teste intermitente não relacionado falhou sob carga (`dfe-verify-worker.test.ts > timeout → terminate+respawn`, reexecução isolada 13/13; em outra rodada, `nfse-mtls-transport.test.ts > timeout curto`, reexecução isolada 9/9).
- `npm run build` — renderer (Next 16.4.6, 28 páginas) e main (tsup) OK.
- `npm run verify` — `typecheck` e `lint` passam (51 avisos `any`/hooks **pré-existentes**, 0 erros); `format:check` falha em 14 arquivos pré-existentes que não foram tocados nesta entrega (`dfe-parser.ts`, `dfe-reconciliation.ts`, `repositories/dfe-nsu-control.ts`, `repositories/dfe-sync-logs.ts`, NFS-e, `scripts/verify-dfe-flow.ts`, alguns testes). Os 16 arquivos tocados passam no Prettier.

---

## 5. Critérios de aceite para validação em produção (próxima rodada, com SEFAZ)

1. **Nenhum `cStat=656` em log de pulo local.** Consultar `SELECT cstat, erro FROM dfe_sync_logs WHERE erro LIKE 'throttled:%'` — todo `cstat` deve ser `NULL`/vazio.
2. **656 real preserva cursor e não atualiza `lastSyncAt`.** Comparar `ultNsu`/`lastSyncAt` antes e depois de um 656 numa empresa de teste.
3. **CLI/manual não renova bloqueio:** dois cliques em sequência na mesma empresa devem retornar `[cooldown-local]` com a próxima janela, sem segunda chamada HTTP.
4. **Empresa com falha não impede as demais:** ronda com 1 CNPJ em `no_certificate`, 1 em backoff e 2 saudáveis → `perCnpj` com 4 desfechos distintos e `companiesSynced >= 2`.
5. **Antonio Marcos:** ~~`perCnpj` deve trazer `sem-saidas-no-periodo`~~ — **superado pela ERRATA/Adendo 10**: a distribuição nunca trará emitidas da própria empresa. O aceite correto é: após a coleta pelo portal (DT-e/SIGET) ou importação, `SAIDA + AMBAS` no sistema deve igualar as emitidas do portal na janela P (critério B1), com `emitente_cnpj = 20426311000124` e `consulta_cnpj` preservado.
6. **Notas do dia:** com `TZ=UTC`, filtro “Hoje” deve mostrar os 5 documentos de `08/12` da Antonio Marcos; `emission_ymd` não pode ficar nulo após atualização do worker.
7. **Sem quarentena de próprias:** itens abertos com `attribution_mismatch` cujo emitente/destinatário seja o CNPJ consultado são bloqueantes (B2).

---

## 6. Limitações e pendências (fora desta entrega)

- **Nenhuma consulta real foi feita nesta fase.** Os itens 1–7 acima precisam ser executados no app do escritório, com backup do banco antes da coleta.
- **Cota horária de `consChNFe`/`consNSU` (20/h)** ainda não tem contador persistido por CNPJ; o backoff de 1 h existe, mas 20 consultas por chave em uma ronda podem esgotar a cota. Recomenda-se Item P1 da frente de protocolo.
- **Matriz/filial por raiz-8** continua aceita na escolha do certificado (`dfe-transport.ts:142,157`); precisa de opt-in/vínculo formal (procuração) antes de ser restringida.
- **Erro tipado ponta a ponta** (`tls|http|soap_fault|schema|auth|quota|attribution|parse|infra` com `retryAfterMs`) ficou como evolução: hoje a classificação é textual/por cStat, mas já é estável e virá do mesmo módulo.
- **497 documentos legados** da Antonio Marcos seguem com `consulta_cnpj` nulo; o backfill de proveniência deve ser explícito e auditável, nunca inventado.
- O teste de pool com timeout de 50 ms é intermitente sob carga; sugere-se elevar o timeout do caso de teste ou usar fake timers dedicados.

---

## Adendo 10 — Notas emitidas (SAÍDA) pelo portal SEFAZ/DT-e + importação (08/12, segunda rodada)

**Contexto:** confirmado pelo escritório que a Antonio Marcos **emite NF-e**. A distribuição nacional não entrega essas notas (NT 2014.002: NF-e/resumo para Emitente = “Não”; `consChNFe` → rejeição 641). No Ceará, o caminho oficial é o **Portal SIGET dentro do DT-e** (`builtin-dte-sefaz-ce`): *Documentos Fiscais → Solicitar XML* por competência, tipo “emitidas pela sua empresa”, com processamento assíncrono na SEFAZ e download posterior dos XMLs.

**Implementado nesta rodada:**

| # | Entrega | Onde |
|---|---|---|
| 1 | Ingestão única de emitidas: XML/ZIP → parse completo (resumo rejeitado), guarda de emitente (CNPJ da empresa, filial raiz-8 ou âncora do certificado p/ cadastro PF), arquivo estruturado, `COMPLETO` com `consultaCnpj = emitente`, job de PDF, eventos/cancelamento 110111, duplicidade por chave, leitor ZIP mínimo (store/deflate) sem nova dependência | `electron/main/dfe/dfe-saida-ingest.ts` |
| 2 | Robô assistido no DT-e: abre sessão com e-CNPJ existente (`builtin-dte-sefaz-ce`), aguarda autenticação, revela a janela e executa scripts defensivos por texto visível (menu Documentos Fiscais → Solicitar XML → competência + tipo emitidas; e Baixar). Alvo não encontrado ⇒ `manual`, nunca clique cego; operador termina na tela | `electron/main/dfe/dfe-saida-portal.ts`, `sessions/manager.ts` (`executeInSession`) |
| 3 | Captura automática do download: `will-download` concluído (XML/ZIP) com coleta pendente é ingerido como SAÍDA e a lista é atualizada; qualquer outro download é ignorado | `dfe-saida-portal.ts`, `electron/main/index.ts` |
| 4 | Canais `dfe:saidas:importar|solicitarPortal|baixarPortal` (contratos + preload + handlers), com preflight de certificado/cliente e single-flight de coleta pendente | `shared/contracts.ts`, `electron/preload/index.ts`, `dfe-handlers.ts`, `ipc/index.ts` |
| 5 | Botões na Central DF-e (competência AAAA-MM): *Solicitar emitidas no portal*, *Baixar emitidas solicitadas*, *Importar notas emitidas* (diálogo XML/ZIP), com toasts de desfecho por empresa | `src/app/central-notas-fiscais/page.tsx`, `src/lib/dfe-api.ts` |
| 6 | Texto do desfecho de distribuição corrigido: `sem-saidas-no-periodo` agora explica a limitação estrutural da NT 2014.002 e aponta para portal/importação | `dfe-sync-outcome.ts` |

**Validação:** `typecheck` limpo; novos testes `dfe-saida-ingest.test.ts` (emitida própria, filial raiz-8, PF via âncora, terceiro/resumo rejeitados, ZIP misto, cancelamento por evento) e `dfe-saida-portal.test.ts` (scripts defensivos, classificação de retorno, captura single-flight) verdes.

**Limitação honesta:** os seletores internos do DT-e/SIGET são por texto visível e **precisam de calibração na primeira execução real** com certificado (a sessão é revelada e qualquer etapa não encontrada pausa para o operador, sem clique errado). O fluxo SIGET é assíncrono: solicitar hoje, baixar após o processamento da SEFAZ. Nenhuma consulta real ao portal foi executada nesta rodada.

---

## Adendo 11 — Worker autônomo de emitidas em segundo plano (08/12, terceira rodada)

**Demanda:** os workers devem rodar em segundo plano de forma robusta, intermediando erros, com autocorreção e “inteligência fiscal” para acompanhar corretamente as emitidas.

**Implementado:**

| # | Entrega | Onde |
|---|---|---|
| 1 | Estado durável por empresa × CNPJ × competência (`pendente/solicitado/baixado/sem-movimento/erro`, tentativas, `nextRetryAt`, último passo/erro, docs) — migração v38 aditiva | `db/schema.ts`, `db/migrations.ts`, `repositories/dfe-saida-coverage.ts` |
| 2 | Inteligência fiscal pura e testável: janela de 3 competências, regra SIGET 48h, emissora conhecida × sondagem, documento presente vence o estado, download vazio ⇒ reparo 1× e depois sem-movimento, backoff exponencial (1h→72h) e intervenção após 5 tentativas | `dfe-saida-intelligence.ts` |
| 3 | Worker autônomo: primeiro tick em 30s, depois a cada 15 min, single-flight, teto de 2 sessões de portal/tick, mediação de erro por empresa (autocorreção de estados, reconciliação por documentos arquivados, auditoria + broadcast por desfecho), parada limpa no `before-quit` | `dfe-saida-worker.ts`, `electron/main/index.ts` |
| 4 | Núcleo do robô compartilhado entre botão manual e worker (`executeSaidaPortalStep`); download concluído reconcilia a cobertura para `baixado` | `dfe-saida-portal.ts`, `dfe-handlers.ts` |
| 5 | Kill-switch `dfeSaidaAutoEnabled` (default true, junto ao módulo DF-e) e resumo da cobertura no status do Worker Bot (`saidaCoverage`) + selo na barra | `shared/types.ts`, `shared/settings.ts`, `dfe-integrity-worker.ts`, `dfe-worker-status-bar.tsx` |

**Validação:** `typecheck` limpo; novos testes `dfe-saida-intelligence.test.ts` (calendário/backoff/decisões) e `dfe-saida-worker.test.ts` (kill-switch, solicitação via portal fake, erro manual mediado com backoff, reconciliação por documento, empresa sem certificado pulada) verdes.

**Limites mantidos:** nenhuma sessão real foi aberta nesta rodada — a primeira execução real no DT-e calibra os seletores por texto (o fluxo pausa para o operador quando algo não é encontrado, sem clique errado); solicitações SIGET levam até ~48h para ficarem disponíveis para download. O worker nunca usa a distribuição nacional para emitidas e nunca martela o portal: falhas viram backoff/intervenção com trilha em `dfe_saida_coverage` + auditoria.
