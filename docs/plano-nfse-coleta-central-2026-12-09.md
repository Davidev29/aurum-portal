# Plano completo — NFS-e: fim da emissão e coleta na Central de notas

> **Documento histórico.** Plano executado em 9 de dezembro de 2026; o §16 registra o status
> por fase (a F2.5, de validação real em Produção Restrita, segue pendente). A emissão de
> NFS-e foi descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz
> somente coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

- **Status:** Proposta para aprovação (nenhum código de produção alterado)
- **Data:** 09/dez/2026
- **Base:** mapeamento do código em 09/12/2026 + documentação oficial do Portal Nacional da NFS-e
  (ADN Contribuintes v1.1, Anexo I/II, DANFSe NT 008) e estudos locais em `docs/estudos/nfse/`.
- **Decisão de produto:** o módulo de **emissão** de NFS-e deixa de existir.
  Permanece apenas a **coleta de documentos fiscais NFS-e (XML e PDF)**, integrada à
  **Central de notas fiscais** como um novo modelo e executada/monitorada pelo **Worker**.
- **Fora de escopo:** emitir, cancelar, substituir, registrar eventos de emissão, perfis de
  serviço, tomadores, fila de emissão, numeração de DPS, parâmetros municipais de emissão.

---

## 1. Resumo executivo

A mudança é feita em **7 fases**, cada uma reversível por revert de PR até a fase destrutiva
de banco (F6). A regra de ouro é **nunca remover e adicionar na mesma fase**: primeiro a NFS-e
ganha seu lugar seguro na Central/Worker (F1–F2), depois a emissão é removida de fora para
dentro (F3–F5) e, por último, o banco é limpo com backup (F6).

**Decisão de arquitetura recomendada (A):** a coleta NFS-e continua sendo dona do seu
acervo e do seu cursor (`nfse_collected_notes`, `nfse_nsu_control`), e o Worker DF-e
**orquestra** essa coleta chamando o serviço existente. A Central ganha uma aba NFS-e
somente leitura sobre esses dados. A alternativa B (fundir a NFS-e no pipeline
`dfe_documents` de 44 dígitos) é registrada e rejeitada nesta fase por risco alto: a chave
nacional da NFS-e é **alfanumérica de 50 posições**, enquanto parser, direção, storage,
dedupe, paginação e UI do DFe assumem **44 dígitos numéricos** em vários pontos.

---

## 2. Contexto: o que existe hoje

| Domínio | Onde vive | Situação |
|---|---|---|
| Emissão NFS-e (DPS, fila, perfis, tomadores, eventos, exportação) | `electron/main/nfse/**`, `src/app/nfse/**`, tabelas `nfse_notes` e afins | Funcional; será removida |
| Coleta NFS-e (ADN Contribuintes, importação manual, DANFSe) | `electron/main/nfse/application/tomadas-service.ts`, `nfse_collected_notes`, `nfse_nsu_control` | Funcional; será mantida |
| Central de notas DF-e (NF-e, NFC-e, CT-e, CT-e OS, MDF-e) | `electron/main/dfe/**`, `src/app/central-notas-fiscais/`, `src/components/dfe/**` | Funcional; recebe a NFS-e como novo modelo |
| Worker DF-e (sweep de coleta/verificação) | `electron/main/dfe/dfe-integrity-worker.ts` + pool `worker_threads` (`electron/main/workers/dfe-verify-worker.ts`) | Funcional; passa a orquestrar a NFS-e |
| Flag de emissor por empresa | `clients.nfse_emission_enabled` + 4 metadados (`schema.ts`), `nfse:clientsEnabled` | Removida |
| Certificados, cofre, mTLS | `certificates`/vault, `mtls-transport.ts` | Compartilhados; preservados |

**Fatos que delimitam o desenho:**

1. A coleta **já usa a rota oficial** do ADN Contribuintes
   (`GET /contribuintes/DFe/{NSU}?cnpjConsulta=…&lote=true`) em
   `electron/main/nfse/infrastructure/sefin-adapter.ts` (`consultarTomadas`). A rota
   `/SefinNacional/tomadas` foi abandonada por não existir na documentação pública.
2. A coleta **já tem cursor NSU persistido** (`nfse_nsu_control`, migração v37), paginação
   com avanço de cursor somente após persistir a página, classificação de direção
   (`entrada`/`saida`/`indefinida`), acervo canônico e par XML+PDF (DANFSe oficial quando
   disponível; auxiliar local NT 008 como fallback).
3. O backend da coleta **não depende** de `nfse_emission_enabled`: só a UI filtra por essa
   flag ao listar empresas. A coleta depende de `nfseModuleEnabled` + cofre.
4. A Central DF-e hoje **isola** a NFS-e por teste de arquitetura
   (`tests/unit/dfe-central-complete.test.ts` proíbe `nfse-*` na UI DFe). Esse teste será
   ajustado de forma deliberada e restrita à leitura (ver §6.4).
5. A documentação oficial indica o ADN Contribuintes como mecanismo de distribuição por
   NSU, com mTLS ICP-Brasil e `cnpjConsulta`/`cpfConsulta`. A API oficial de DANFSe foi
   desativada em 10/08/2026, tornando o renderer local NT 008 o caminho vigente para PDF
   auxiliar.

---

## 3. Decisão de arquitetura: A (recomendada) × B

### 3.1 Opção A — Coleta NFS-e dona do cursor; Worker orquestra; Central lê (RECOMENDADA)

```
┌─────────────────────────── Electron main ───────────────────────────┐
│  Worker DF-e (sweep em dfe-integrity-worker.ts)                      │
│    └─ passo NFS-e (flag dfeNfseEnabled)                              │
│         └─ lock único ─► buscarTomadas()  [tomadas-service.ts]      │
│                              ├─ ADN Contribuintes (mTLS)            │
│                              ├─ nfse_nsu_control (cursor único)     │
│                              ├─ nfse_collected_notes (acervo)       │
│                              └─ acervo canônico + DANFSe           │
│                                                                     │
│  Central de notas (dfe-handlers) ── leitura ──► nfse_collected_notes │
│  (aba NFS-e somente leitura; sem escrita)                            │
└─────────────────────────────────────────────────────────────────────┘
```

- **Prós:** zero migração do pipeline de 44 dígitos; preserva 100% dos testes de coleta;
  cursor único; um único cliente ADN; a NFS-e aparece na Central como modelo novo.
- **Contras:** a NFS-e fica em tabela separada de `dfe_documents`; a paginação da Central
  para a aba NFS-e é própria (mas simples, por empresa/competência).

### 3.2 Opção B — NFS-e como serviço pleno do pipeline DF-e (rejeitada nesta fase)

- Teria de tratar chave alfanumérica de 50 posições em: `dfe-parser.ts`,
  `shared/dfe-direcao.ts`, `dfe-storage.ts`, `dfe-documents.ts`, `dfe-api.ts`, paginação e
  dedupe; reconstruir CHECKs (`dfe_inbox_items`, `dfe_service_nsu_control`); separar
  semântica de eventos/manifestação; e resolver o marcador único de layout de PDF.
- **Prós:** fonte única de documentos.
- **Contras:** muitos pontos P0 de quebra (§12), exatamente o que o pedido quer evitar.
- **Reavaliação futura:** possível depois que a NFS-e estiver estabilizada na Central, se
  houver desejo de unificar a tabela. Não é pré-requisito de nada deste plano.

---

## 4. Remoção da emissão

### 4.1 Backend (main) a remover

- `electron/main/nfse/application/`: `emission-service.ts`, `queue-runner.ts`,
  `status-worker.ts`, `export-service.ts`, `profile-service.ts`, `tomador-service.ts`,
  `parametrizacao-service.ts`.
- `electron/main/nfse/domain/`: `emitir-schema.ts`, `validation-policy.ts`,
  `competencia-policy.ts`, `numbering-policy.ts`, `substitution-policy.ts`,
  `fiscal-values-policy.ts`, `nfse-version-manifest.ts` (sem importador em produção).
- `electron/main/nfse/infrastructure/`: `dps-builder.ts`, `vault-signer.ts`,
  `xsd-validator.ts`, `parametrizacao-adapter.ts`; e, em `sefin-adapter.ts`, apenas os
  métodos de emissão (`emitirDps`, `consultarStatus`, `consultarDps`, `cancelar`,
  `registrarEvento`, `consultarSequencia`).
- Repositórios: `nfse-notes.ts`, `nfse-jobs.ts`, `nfse-sequences.ts`, `nfse-leases.ts`,
  `nfse-service-profiles.ts`, `nfse-tomadores.ts`, `nfse-export-batches.ts`,
  `nfse-tax-settings.ts` (decisão D3, §14).
- `electron/main/index.ts`: `startNfseStatusWorker` e `openNfseWindow` (`nfse:window:open`).
- `scripts/nfse/validate-real-connection.ts`, `scripts/nfse/capture-parametrizacao-openapi.ts`.
- `resources/nfse-xsd/` (usado só pela emissão; avaliar antes de remover).

### 4.2 IPC / preload / contratos a remover

Canais `nfse:*` de emissão em `shared/contracts.ts`, `electron/preload/index.ts` e
`electron/main/nfse/handlers.ts`:

`emitir`, `preview`, `reemitir`, `cancelar`, `registrarEvento`, `manifestacao` (órfão),
`consultarDps`, `verificarStatus`, `exportarLote`, `fila:*`, `notes:*`, `rejeicoes:*`,
`profiles:*`, `tomadores:*`, `taxSettings:*`, `homologacao:*`, `paramMunicipal:*`,
`clientsEnabled`, `window:open`, `catalogos`, `diagnostico:*` (exceto o que for de
transporte da coleta).

**Manter:** `nfse:coletas:list|buscar|import|get|remove|regenerarPdf`, `nfse:status`
(enxuto, só ambiente/transporte/simulado) e `nfse:changed` (que passa a ser emitido pela
coleta). `nfse:progress` pode ser mantido para progresso da coleta ou removido (D6).

### 4.3 Frontend a remover

Rotas: `/nfse/emitir`, `/nfse/fila`, `/nfse/perfis`, `/nfse/tomadores`, `/nfse/exportar`,
`/nfse/reemitir`, `/nfse/notas/[id]`, `/nfse/nota-detalhe`, `/nfse/homologacao`,
`/nfse/parametrizacao-municipal`, `/nfse/painel` (após mover as coletas), `/nfse/diagnostico`
(partes de emissão).

Componentes: `tomador-form-dialog`, `tomador-combobox`, `profile-form-dialog`,
`reemitir-client`, `fiscal-preview-dialog`, `operation-sections`,
`dynamic-operation-selector`, `cep-diff-dialog`, `nfse-cep`, `combobox-catalogo`,
comboboxes fiscais (`cclasstrib`, `cindop`, `cst`, `ctribnac`, `nbs`, `municipio`),
`nfse-representation-banner`, `nfse-configuracoes-tabs`, `tax-settings-panel` (D3),
`strong-confirm-dialog` (se não restar uso), shell do emissor
(`nfse-emitter-shell.tsx`, `nfse-emitter-host.tsx`), `emitter-page-frame.tsx`.

Libs: `nfse-forms.ts` (sem importador), `nfse-xml-import.ts`, e os hooks de
emissão em `nfse-queries.ts`/`nfse-api.ts` (manter os de coleta).

### 4.4 Flag de emissor por empresa

- Colunas em `clients`: `nfse_emission_enabled`, `nfse_enabled_at`, `nfse_enabled_by`,
  `nfse_enabled_reason`, `nfse_enabled_approved_by`.
- Tipo `Client` (`shared/types.ts`), mapeamento e `setNfseEmissionEnabled`
  (`electron/main/db/repositories/clients.ts`), canal `nfse:clientsEnabled`, bloco do
  formulário de cliente, badges em `/clients` e `/nfse`, e o gate de `emitir()`.
- **Estratégia:** deixar de usar (F5) → manter colunas por uma release → remover em
  migração destrutiva (F6). Nunca remover código e coluna no mesmo release.

### 4.5 O que NÃO pode ser removido junto (compartilhado)

| Item | Usado por |
|---|---|
| `mtls-transport.ts` (`createMtlsFetch`) | Coleta NFS-e **e** módulo DF-e (`dfe-transport.ts`) |
| `xml-dsig.ts::pfxToPem` | DF-e (`dfe-manifestacao-client.ts`) |
| `canonical-file-store.ts` | Coleta NFS-e (e emissão, até sair) |
| `danfse-renderer.ts` + `danfse-nacional/**` | Coleta NFS-e (PDF auxiliar) |
| Parte ADN de `sefin-adapter.ts` + `SEFIN_ENVIRONMENTS` + `createGateway` + `resolveRealTransportFetch` | Coleta NFS-e |
| `nfse-collected-notes.ts`, `nfse-nsu-control.ts`, `direcao-policy.ts`, `tomadas-service.ts` | Coleta NFS-e |
| Certificados/cofre, `filesRoot`, módulo Arquivos | Coleta e DF-e |
| `nfseModuleEnabled`, `nfseRealTransportEnabled`, `nfseProductionEnabled` | Coleta (ambiente/transporte) |

---

## 5. Coleta NFS-e no Worker

### 5.1 Contrato oficial (base documental)

- **Distribuição:** ADN Contribuintes `GET /contribuintes/DFe/{NSU}` com mTLS ICP-Brasil.
  Parâmetros `cnpjConsulta` **ou** `cpfConsulta` (pessoa física) e `lote=true`.
  Resposta em JSON com `LoteDFe[]` (cada item tem `NSU`, `ArquivoXml` em base64),
  `UltimoNSU`, `MaiorNSU` e `StatusProcessamento`.
- **Sem documentos:** códigos `E2220/E2230/E2240` (ou `SEM_DADOS`) não são erro.
- **Eventos (futuro):** `GET /NFSe/{ChaveAcesso}/Eventos` no ADN.
- **DANFSe:** API oficial do ADN desativada em 10/08/2026 (estudos locais); PDF oficial
  quando disponível via `obterDocumento(chave,'pdf')`, senão renderer local NT 008.
- **Certificado:** do titular ou procurador autorizado; validar CNPJ do titular × CNPJ
  consultado e procuração conforme regras do portal.

> Antes de codar qualquer ajuste de contrato, conferir o **Swagger oficial** da base do
> ADN com certificado de Produção Restrita (os estudos registram 403 em consulta
> automatizada). Ajuste de contrato é fase própria, com fixture versionada.

### 5.2 Fluxo alvo

```
sweep DF-e (a cada ronda)
  └─ se dfeModuleEnabled && dfeNfseEnabled && nfseModuleEnabled:
       para cada empresa ativa (com certificado válido):
         se cofre bloqueado → registra e pula (fail-closed)
         se lock da empresa ocupado → pula ("em andamento")
         se backoff vigente → pula
         senão:
           buscarTomadas({ clientId, limite: N })
             ├─ resolve certificado A1 do cliente (PFX do cofre)
             ├─ mTLS ADN (ambiente conforme flags)
             ├─ pagina por NSU; grava cursor SÓ após persistir página
             ├─ arquiva XML+PDF no acervo canônico
             └─ auditoria nfse.tomadas_buscadas (+ origem: worker|manual)
           grava lastSyncAt/lastError em nfse_nsu_control
           se novas > 0 → broadcast nfse:changed
         falha de uma empresa NUNCA derruba as demais
```

### 5.3 Regras de segurança e concorrência

1. **Dono único do cursor:** só `buscarTomadas` grava `nfse_nsu_control`. O Worker chama o
   serviço; nunca consulta o ADN em paralelo por conta própria.
2. **Lock único por empresa:** mapa em memória no main (mesmo padrão de
   `syncServiceCompany`). O botão manual "Buscar agora" e o Worker disputam o mesmo lock;
   o segundo recebe `CONFLICT`/aguarda. Sem isso haveria dupla consulta e risco de lacuna.
3. **Backoff:** erros HTTP/transporte → `backoff_until` (nova coluna aditiva em
   `nfse_nsu_control`) com 60 min → 6 h → 24 h; sucesso limpa. Erros de certificado não
   bloqueiam as demais empresas.
4. **Ambiente:** produção exige `nfseRealTransportEnabled && nfseProductionEnabled`
   (fail-closed já existente em `buscarTomadas`).
5. **Teto por ronda:** `limite` por empresa (default 500) + máximo de empresas por ronda,
   para o sweep não travar o main.
6. **CPF × CNPJ:** corrigir o adapter para enviar `cpfConsulta` quando o documento do
   cliente tiver 11 dígitos (hoje envia sempre `cnpjConsulta`).
7. **PDF:** manter a ordem oficial → auxiliar NT 008. Renderização pesada pode, numa
   otimização posterior, ir para o pool do Worker (não é requisito desta entrega).

### 5.4 Agendamento

- Reaproveitar o sweep existente (`dfe-integrity-worker.ts`) com cooldown por empresa
  (mínimo 60 min) e janela configurável (default proposto: 6 h por empresa).
- Follow-up adaptativo já existente continua valendo: havendo `hasMore`, agenda rodada
  curta; sem dados, espera a janela.
- Kill-switch `dfeNfseEnabled` (ver §8) permite desligar sem tocar nas outras rotas.

### 5.5 Monitoramento (Worker Bot / saúde da coleta)

- `dfe:nsu:get` e `dfe:collectionHealth` passam a aceitar `service='nfse'` e ler
  `nfse_nsu_control`: último NSU, última sincronização, próximo horário permitido
  (cooldown/backoff), empresas em espera, último erro.
- Contadores no resultado do sweep: `documentsCollectedNfse`, `eventsCollectedNfse`,
  empresas com erro de certificado.
- UI do Worker Bot: linha NFS-e no painel de saúde, com contagem regressiva até a próxima
  consulta permitida (mesmo padrão já usado para NF-e).
- Auditoria `nfse.tomadas_buscadas` ganha `origem: 'worker' | 'manual'` (sem PII extra).

### 5.6 Gatilho manual

- O botão "Buscar agora" da rota de gestão chama o mesmo serviço/lock (sem caminho paralelo).
- O botão pode exibir progresso por página (`nfse:progress`) ou apenas o resultado final
  (`nfse:changed`), conforme decisão D6.

---

## 6. Central de notas fiscais

### 6.1 Nova aba NFS-e (somente leitura)

- Em `src/app/central-notas-fiscais/page.tsx`, adicionar `{ value: 'nfse', label: 'NFS-e', Component: AbaNfse }`.
- `AbaNfse` = `src/components/central/nfse-coletas-read-panel.tsx` (diretório novo, neutro).
- Dados via `src/lib/central/nfse-coletas-read.ts` → `nfseApi().coletas.list/get` +
  `filesApi().explorer.read|download` (exatamente o desenho já proposto em
  `design/arch/dfe-central-migration.md`).
- Tabela reutilizada: extrair `components/fiscal/coletas-table.tsx`,
  `coletas-preview-dialog.tsx` e `coletas-filters.tsx` de `src/app/nfse/painel/page.tsx`
  (mover e apagar, nunca duplicar).
- Filtros: Todas / Entradas / Saídas / Indefinidas com contagens dinâmicas.
- Ações: pré-visualizar, baixar XML, baixar PDF. **Sem** Buscar/Importar/Remover/Regenerar.
- Rótulos de direção deixam de sugerir emissão própria: `Saída (prestada)`,
  `Entrada (tomada)`, `Indefinida` (a NFS-e coletada não é mais "emitida pelo sistema").
- A aba "Todos" permanece apenas DF-e nesta fase (decisão D7).

### 6.2 Rota de gestão `/nfse/coletas`

- `src/app/nfse/coletas/page.tsx` + `src/components/nfse/nfse-coletas-manage-panel.tsx`.
- Mantém Buscar / Importar / Remover / Regenerar PDF (canais existentes).
- Link "Gerenciar coletas NFS-e" a partir da aba NFS-e da Central.
- É a única superfície de escrita da coleta.

### 6.3 Navegação e fim do shell do emissor

- `/nfse` passa a listar **todas** as empresas (sem filtro `nfseEmissionEnabled`) com
  estado de coleta por empresa, e link para `/nfse/coletas?clientId=…`.
- Remover a janela exclusiva do emissor (`nfse:window:open`, `openNfseWindow`,
  `nfse-emitter-shell.tsx`, `nfse-emitter-host.tsx`, `?emitter=1`, `useIsEmitter`,
  `EmitterShellContext`, `emitter-page-frame`). Tudo abre na janela principal.
- Remover `/nfse/painel` (as abas restantes eram de emissão; a coleta migra em F1).

### 6.4 Isolamento e teste de fronteira

O teste `tests/unit/dfe-central-complete.test.ts` proíbe `nfse-*` na UI DFe. Ele será
atualizado de forma **deliberada e estreita**:

- Continua proibindo `useNfseColetasBuscar|Import|Remove|regenerarPdf` e qualquer escrita.
- Permite apenas o adaptador de leitura `src/lib/central/nfse-coletas-read.ts` e o painel
  `src/components/central/nfse-coletas-read-panel.tsx`, com lista explícita no teste.
- `src/components/dfe/**` permanece 100% livre de NFS-e (nada muda lá).

---

## 7. Banco de dados e migrações

### 7.1 Princípios

- Nunca editar migrações antigas; apenas adicionar.
- Toda migração nova é idempotente e transacional, no padrão de `migrations.ts`.
- `nfse_collected_notes` e `nfse_nsu_control` **nunca** são tocadas por migração destrutiva.
- A fase destrutiva só roda após uma release inteira sem uso das colunas/tabelas (F5).

### 7.2 Migração aditiva (F2)

- `ALTER TABLE nfse_nsu_control ADD COLUMN backoff_until TEXT` (+ índice, se necessário).
- Se escolhido, `last_status TEXT` para o painel de saúde.
- Nenhuma tabela existente é reconstruída.

### 7.3 Migração de remoção (F6, destrutiva com backup)

1. **Backup obrigatório** do arquivo SQLite antes da migração (cópia automática
   `*.pre-vNN.bak` no diretório do banco) + exportação opcional das tabelas de emissão.
2. **Preservar histórico de notas emitidas** (decisão D5): copiar índice de `nfse_notes`
   + `nfse_note_documents` para `nfse_collected_notes` apontando para os mesmos
   `relativePath` (sem duplicar arquivos), com `origem='import'`. Assim o acervo emitido
   continua visível na Central NFS-e e no disco.
3. **Dropar tabelas:** `nfse_notes`, `nfse_note_events`, `nfse_note_documents`,
   `nfse_jobs`, `nfse_dps_sequences`, `nfse_certificate_leases`, `nfse_service_profiles`,
   `nfse_service_profile_versions`, `nfse_tomadores`, `nfse_export_batches`,
   `nfse_homologacao_checklist`, `nfse_municipal_params`, `nfse_tax_settings` (D3),
   `nfse_authorizations` (legado já morto).
4. **Reconstruir `clients`** sem as 5 colunas de emissor (padrão de rebuild já usado nas
   migrações v33/v36), preservando PK, FKs `ON DELETE CASCADE`, índices e dados.
5. Verificação pós-migração: `PRAGMA foreign_key_check`, contagem de `clients`,
   `nfse_collected_notes` e `nfse_nsu_control` intactas, e um teste de fixture
   upgradeando um banco antigo.

### 7.4 Downgrade

Migração é forward-only. Após F6, voltar para uma versão anterior do app exige restaurar
o backup do banco. Isso é documentado no release notes e motivo para F6 ser a última fase.

---

## 8. Settings e precedência de flags

**Manter:**

| Flag | Papel |
|---|---|
| `nfseModuleEnabled` | Módulo NFS-e (coleta) habilitado |
| `nfseRealTransportEnabled` | mTLS real |
| `nfseProductionEnabled` | Produção (só com mTLS) |

**Adicionar:** `dfeNfseEnabled` (kill-switch do passo NFS-e no Worker; default `false`
durante o rollout, `true` ao final).

**Precedência (fail-closed):**

```
coleta NFS-e roda  ⇔  dfeModuleEnabled && dfeNfseEnabled && nfseModuleEnabled
ambiente produção  ⇔  nfseProductionEnabled && nfseRealTransportEnabled
```

Remover da UI de integração tudo que for de emissão (alíquotas, homologação, parâmetros
municipais, diagnóstico fiscal). A tela fica só com as flags acima + ambiente/simulado.
Avaliar mover essas flags para `/settings` (decisão D8).

---

## 9. Auditoria

- **Manter:** `nfse.tomadas_buscadas`, `nfse.coleta_imported`, `nfse.coleta_removed`,
  `nfse.coleta_pdf_regenerated` (sem PII além de `clientId`).
- **Remover:** eventos de emissão (`nfse.emitted`, `nfse.client_enabled/disabled`,
  `nfse.cancelled`, eventos de fila etc.).
- **Estender:** `nfse.tomadas_buscadas` com `origem: 'worker' | 'manual'` e `hasMore`.

---

## 10. Testes e critérios de aceite

### 10.1 Baseline (F0)

- Rodar `npm run verify` e registrar contagem de testes, lint e typecheck.
- Rodar `npm run test:stress` uma vez.
- Guardar o resultado em `docs/evidencias/` para comparar fase a fase.

### 10.2 Suítes que devem permanecer verdes (não quebrar)

- Toda a suíte DF-e (32 arquivos unitários + 2 de stress).
- Coleta NFS-e: `tests/unit/nfse-tomadas.test.ts`, `nfse-tomadas-cursor.test.ts`,
  parte de coleta de `nfse-gate-e-coletas.test.ts`,
  `nfse-canonical-acervo-guardrail.test.ts`.
- `dfe-central-complete.test.ts` atualizado (fronteira de leitura).

### 10.3 Novos testes

| Teste | Cobre |
|---|---|
| Worker NFS-e com flag off | Nenhuma chamada ao ADN |
| Worker NFS-e com sucesso | Cursor avança, auditoria, broadcast, contadores |
| Worker NFS-e com erro em 1 empresa | Demais empresas seguem; backoff gravado |
| Lock concorrente (Worker × manual) | Segunda chamada não consulta o ADN |
| Empresa sem PFX | Pula sem derrubar o sweep |
| Cofre bloqueado | Fail-closed |
| Central aba NFS-e | Somente leitura; filtros; download; sem mutations |
| Migração F6 em fixture | Coleta intacta; `clients` preservado; FKs OK; backup |
| Legado de emissão importado | Notas antigas visíveis na Central |

### 10.4 Portões por fase

- **Todas as fases:** `npm run verify` verde + suíte DF-e verde + suíte de coleta verde.
- **F2:** validação real em Produção Restrita com certificado de teste (evidência de NSU
  e documentos reais coletados) antes de ligar `dfeNfseEnabled` por padrão.
- **F3–F5:** `grep` provando ausência de referências cruzadas mortas + build Electron.
- **F6:** migração testada em banco de fixture com dados e backup/restauração exercitados.

---

## 11. Fases de execução

| Fase | Entrega | Risco | Rollback |
|---|---|---|---|
| **F0** | ADRs 0019/0020 aprovados; baseline de testes; congelamento da emissão | Baixo | N/A |
| **F1** | Extrair componentes fiscais; criar `/nfse/coletas` (gestão); criar aba NFS-e na Central (leitura); `/nfse` sem filtro de emissor | Médio | Revert do PR (sem banco) |
| **F2** | Passo NFS-e no Worker + lock + backoff + saúde + teste de fronteira; `dfeNfseEnabled=false` | Médio | Flag off |
| **F2.5** | Validação em Produção Restrita com certificado real; ligar `dfeNfseEnabled` | Médio | Flag off |
| **F3** | Remover rotas/componentes/shell do emissor e canais de emissão no preload/UI | Médio-Alto | Revert do PR |
| **F4** | Remover backend de emissão, status-worker, repositórios e métodos SEFIN de emissão | Alto | Revert do PR (banco intacto) |
| **F5** | Parar de ler/escrever `nfse_emission_enabled` e metadados; remover UI/badges | Médio | Revert do PR |
| **F6** | Migração destrutiva: importar legado, dropar tabelas, reconstruir `clients` | Alto | Restaurar backup + versão anterior |
| **F7** | Limpeza de docs, README, catálogos compartilhados, remover `resources/nfse-xsd` se órfão | Baixo | Revert |

> F1 precede F3 por um motivo duro: hoje a Central de notas da NFS-e só é acessível pelo
> painel do emissor e a lista `/nfse` filtra por `nfseEmissionEnabled`. Se a emissão sair
> antes, a coleta fica inacessível.

---

## 12. Riscos e mitigações

| # | Risco | Prob. | Impacto | Mitigação |
|---|---|---:|---:|---|
| R1 | Chave NFS-e alfanumérica de 50 posições quebrar suposições de 44 dígitos no DFe | Alta (se fundir) | Alto | Opção A: não fundir; aba NFS-e lê a tabela própria |
| R2 | Dois donos do cursor NFS-e (Worker × botão manual) | Média | Alto | Lock único por empresa; Worker chama `buscarTomadas` |
| R3 | Reparo sintético de XML NFS-e como `resNFe` | Baixa na opção A | Alto | NFS-e fora do pipeline de reparo NF-e |
| R4 | Remover código compartilhado junto com a emissão (`mtls`, `pfxToPem`, DANFSe, acervo) | Média | Alto | Tabela §4.5 e testes de coleta como gate |
| R5 | Perda de histórico das notas emitidas ao dropar `nfse_notes` | Média | Médio | Importar índice para `nfse_collected_notes` (F6.2) + backup |
| R6 | Migração destrutiva falhar em banco real | Baixa | Alto | Fixture com dados, transação, backup automático, `foreign_key_check` |
| R7 | UI da Central quebrar o guardrail de isolamento | Certa | Baixo | Atualização deliberada e restrita do teste (§6.4) |
| R8 | Coleta automática consumir demais o ADN | Média | Médio | Cooldown, backoff, teto por ronda, pacing; validar em PR |
| R15 | Cliente PF enviar `cnpjConsulta` com CPF | Média | Médio | Enviar `cpfConsulta` para documento de 11 dígitos + teste |
| R9 | Sweep ficar longo demais (PDF inline) | Média | Médio | Teto de empresas/lote por ronda; mover render ao pool se necessário |
| R10 | Ambiente errado (produção sem flags) | Baixa | Alto | Fail-closed já existente + testes |
| R11 | Deep links/bookmarks antigos (`/nfse/painel`, `?emitter=1`) quebrarem | Média | Baixo | Redirects legados por uma release antes de remover |
| R12 | Certificado do cliente não cobre o CNPJ consultado | Média | Alto | Validação de titular/procuração; erro claro por empresa |
| R13 | Regressão silenciosa fora do módulo (DF-e, arquivos, clientes) | Média | Alto | Gate `npm run verify` completo em todas as fases |
| R14 | Downgrade após F6 corromper o banco | Média | Alto | Release notes explícito + backup pré-migração |

---

## 13. Fora de escopo

- Manifestação/consulta de eventos NFS-e pelo ADN (pode virar fase futura, com o mesmo cursor).
- Unificação física de `nfse_collected_notes` em `dfe_documents` (opção B).
- Emissão em qualquer forma (inclusive "emissão de emergência").
- Migração física do acervo legado em disco (continua legível por
  `parseNfseDirecaoFromPath`).
- Parametrização municipal, perfis, tomadores, alíquotas.
- Procuração eletrônica NFS-e (mantém-se a regra de certificado do cliente; sem mandato).

---

## 14. Decisões em aberto (precisam de confirmação antes da implementação)

| ID | Decisão | Recomendação |
|---|---|---|
| D1 | Arquitetura A × B (§3) | **A** |
| D2 | Momento do drop de tabelas/colunas | Uma release após F5, com backup |
| D3 | Destino de `nfse_tax_settings` e da seção fiscal do cadastro de cliente | Remover com a emissão (coleta não usa); confirmar |
| D4 | Default de `dfeNfseEnabled` no rollout | `false` até F2.5 validada; `true` no final |
| D5 | Importar histórico de `nfse_notes` para `nfse_collected_notes` antes do drop | **Sim** (mantém histórico visível) |
| D6 | Manter `nfse:progress` (progresso ao vivo) | Sim, se o Worker expuser progresso por página; senão remover |
| D7 | Aba "Todos" da Central incluir NFS-e | Não nesta fase (fica só DF-e; NFS-e tem aba própria) |
| D8 | Onde ficam as flags de coleta | Manter em `/nfse/integracao` por ora; avaliar `/settings` depois |
| D9 | Reavaliar a unificação no pipeline DFe (opção B) no futuro | Só depois da estabilização |

---

## 15. Checklist de PR (por fase)

- [ ] `npm run typecheck` sem erros
- [ ] `npm run lint` sem erros
- [ ] `npm run test` verde (contagem ≥ baseline menos os testes de emissão removidos)
- [ ] Suíte DF-e inalterada e verde
- [ ] Suíte de coleta NFS-e verde (`nfse-tomadas`, `nfse-tomadas-cursor`, gate de coletas, acervo)
- [ ] Nenhuma migração antiga editada; nova migração idempotente
- [ ] Nenhuma remoção de infraestrutura compartilhada (§4.5)
- [ ] `grep` sem referências mortas aos canais/telas removidos
- [ ] Docs atualizados (README, `modules/dfe/README.md`, `NFSE_PADRAO_ATUAL.md`, guardrails)
- [ ] Evidência anexada em `docs/evidencias/` quando a fase exigir validação real

---

## 16. Status de execução (09/12/2026)

| Fase | Status |
|---|---|
| F0 | ✅ baseline registrado; ADRs 0019/0020 aceitos |
| F1 | ✅ aba NFS-e somente leitura na Central + `/nfse/coletas`; `/nfse` sem filtro de emissor |
| F2 | ✅ passo NFS-e no Worker + lock único + backoff + saúde (migração aditiva v39) |
| F2.5 | ⏳ validação real em Produção Restrita — requer certificado ICP-Brasil e operador |
| F3 | ✅ frontend de emissão removido (rotas, componentes, shell/janela do emissor) |
| F4 | ✅ backend de emissão removido (serviços, domínio, repos, handlers, worker de status) |
| F5 | ✅ flag de emissor removida do código (tipo `Client`, repositório, UI) |
| F6 | ✅ migração v40: histórico importado, tabelas de emissão removidas, colunas de emissor removidas |
| F7 | ✅ README, README do módulo, padrão/guardrails NFS-e e testes canônicos atualizados |

Gate final: `npm run verify` verde (134 arquivos / 1238 testes), `npm run build` OK.

Decisões do dono (09/12/2026): **D3** = remover os dados tributários do prestador
(migração v41); **D4** = `dfeNfseEnabled` ligado por padrão; item **NFS-e** removido do menu
lateral; consulta NFS-e **global** (todas as empresas) na Central. **D7** = aba "Todos" segue
só DF-e; **D9** = unificação futura no pipeline DF-e.
