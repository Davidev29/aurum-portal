# Padrão atual — Módulo NFS-e (somente coleta)

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Fonte de verdade:**
> `electron/main/nfse/`
>
> **Estado operacional:** coleta em homologação; não use em produção até a
> validação do fluxo real.

Padrão vigente do módulo NFS-e, que apenas coleta documentos do ADN Contribuintes.

> **Nota:** complementa [ADR 0016](adr/0016-nfse-armazenamento-canonico.md),
> [ADR 0018](adr/0018-nfse-tomadas-entradas-saidas.md),
> [ADR 0019](adr/0019-nfse-somente-coleta.md),
> [ADR 0020](adr/0020-nfse-coleta-worker-central.md) e
> [design/ux/nfse-central-de-notas.md](../design/ux/nfse-central-de-notas.md).

---

## 1. Escopo e visão geral

O módulo NFS-e **não emite mais notas**. Ele faz três coisas:

1. **Coleta** documentos fiscais NFS-e do **ADN Contribuintes** (XML) e arquiva o par
   **XML + PDF/DANFSe** no acervo canônico.
2. **Importa** manualmente XML/PDF avulsos.
3. **Consulta** o acervo na **Central de notas fiscais** e o gerencia em
   `/nfse/coletas`.

A coleta traz documentos em que o contribuinte aparece como **emitente, tomador ou
intermediário**; a direção de cada nota é classificada pela participação do cliente no
XML (§3).

---

## 2. Distribuição no ADN Contribuintes

- Rota oficial: `GET {adn}/contribuintes/DFe/{NSU}?cnpjConsulta=<documento>&lote=true`
  (para pessoa física, `cpfConsulta`) com **mTLS ICP-Brasil**.
- Implementação: `NfseGateway.consultarTomadas` em
  `electron/main/nfse/infrastructure/sefin-adapter.ts`.
- Resposta JSON: `LoteDFe[]` (itens com `NSU` e `ArquivoXml`), `UltimoNSU`, `MaiorNSU`,
  `StatusProcessamento`. `E2220/E2230/E2240`/`SEM_DADOS` significam **sem documentos**,
  não erro.
- Itens sem `ArquivoXml` decodificável são ignorados para persistência, mas **contam**
  (`ignoradosSemXml`) e o cursor avança por eles.
- O lote mistura **NFS-e, eventos e DPS/resumos**. Só a NFS-e vira nota:
  `electron/main/nfse/domain/documento-nfse.ts` classifica pela raiz do XML
  (`NFSe`/`CompNfse` + `infNFSe` = nota; `evento`/`procEventoNFSe` = evento;
  `DPS`/`pedRegEvento` = declaração; resto = desconhecido). Eventos são aplicados à
  nota-pai (situação `cancelada`/`substituida`), DPS/resumos são descartados e
  contados (`ignoradosNaoNfse`); nenhum deles entra em `nfse_collected_notes`.
- Chave da nota: exclusivamente `infNFSe/@Id` (`NFS` + 50 posições alfanuméricas);
  `chNFSe` e `ChaveAcesso` do envelope só entram como conferência/fallback.
  Divergência entre eles descarta o item (`ignoradosSemChave`).
- PDF oficial: `obterDocumento(chave, 'pdf')` quando disponível. A API oficial de DANFSe do
  ADN foi desativada em 10/08/2026; o renderer local (NT 008) fecha o par quando o PDF
  oficial não existe.
- Sem transporte real o gateway opera em **modo simulado explícito** (lista vazia +
  `simulado: true`) — nunca inventa chave ou nota.

---

## 3. Cursor NSU e paginação

- Tabela `nfse_nsu_control`: PK `(client_id, ambiente, cnpj_consulta)`; guarda `ult_nsu`,
  `last_sync_at`, `last_error`, `backoff_until`, `error_count`.
- **Dono único:** só `buscarTomadas()` grava o cursor. Worker e botão manual compartilham
  o mesmo lock (`coleta-lock.ts`) por (empresa, ambiente).
- O cursor **nunca regride** e só avança **após a página ser persistida**. Página truncada
  pelo teto avança apenas pelo maior NSU efetivamente consumido.
- Falha de transporte no meio da coleta mantém o cursor na última página boa.
- Teto por coleta: 500 itens por padrão (`limite`), com circuito anti-loop de páginas.

---

## 4. Direção fiscal

| Direção | Significado | Quem é o cliente | Pasta |
|---|---|---|---|
| `entrada` | NFS-e tomada/recebida | tomador | `.../ENTRADA/` |
| `saida` | NFS-e prestada (cliente é o prestador) | prestador | `.../SAIDA/` |
| `indefinida` | participação não determinável ("Sem direção") | — | `.../ENTRADA/` (conservador) |

- Classificação por `electron/main/nfse/domain/direcao-policy.ts`, comparando
  `<prest>`/`<toma>` do XML com o documento do cliente. **Só afirma com evidência.**
- `saida` **não significa** “emitida pelo sistema”: após o fim da emissão, significa
  “prestada pelo cliente”, venha ela do ADN ou de importação.

---

## 5. Acervo canônico

```
<filesRoot>\<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\{ENTRADA|SAIDA}\NFS-E N° <numero>.{xml|pdf}
```

- Staging → rename atômico; `writeUniqueFile` nunca sobrescreve (sufixo ` (2)`).
- `relativePath` + `sha256` persistidos em `nfse_collected_notes`; caminho absoluto nunca
  cruza o IPC.
- XML é o documento fiscal imutável; PDF é oficial (ADN) ou auxiliar (NT 008 local) e
  `pdf_origem` registra qual.
- Layouts legados continuam legíveis (`parseNfseDirecaoFromPath → null`); nada antigo é
  movido automaticamente.

---

## 6. Banco de dados

| Tabela | Papel |
|---|---|
| `nfse_collected_notes` | Acervo indexado: chave, número, competência, emitente, valor, situação, XML/PDF relativos + hashes, direção, origem (`api`/`import`), `pdf_origem`, `tipo_documento` (`nfse`/`evento`/`outro`/`indeterminado`; NULL = legado não classificado) |
| `nfse_events` | Eventos da NFS-e (v48): chave referenciada, Id do evento, tipo, sequência, descrição, data, efeito (`cancelada`/`substituida`/NULL), status (`pendente`/`aplicado`/`ignorado`), NSU, XML relativo + hash. Dedupe por `(cliente, dedupe_key)` |
| `nfse_nsu_control` | Cursor NSU + backoff por (cliente, ambiente, CNPJ consultado) |

As tabelas de emissão e os dados tributários do prestador foram removidos nas
migrações **v40** e **v41**. A v40 importou o histórico de notas emitidas para
`nfse_collected_notes` (mesmos arquivos do disco, direção `saida`) e removeu as colunas de
emissor de `clients`; a v41 removeu `nfse_tax_settings` (D3).

---

## 7. Worker DF-e

- Passo NFS-e ao fim de cada ronda do sweep (`electron/main/dfe/dfe-integrity-worker.ts`
  → `runNfseColetaRound` em `electron/main/nfse/application/coleta-worker.ts`).
- Gate fail-closed: `dfeModuleEnabled && dfeNfseEnabled && nfseModuleEnabled &&
  nfseRealTransportEnabled` (+ cofre desbloqueado); produção exige também
  `nfseProductionEnabled`. Desde 09/dez/2026 as flags de transporte real e produção vêm
  **ligadas por padrão** (decisão do dono: coletar todas as empresas sem habilitação
  manual); continuam valendo como kill-switch em `/nfse/integracao`.
- TODAS as empresas ativas com documento são percorridas por ronda (sem teto de 25).
  Empresa sem certificado A1 com PFX é **pulada sem backoff** (entra assim que o
  certificado for vinculado).
- Cooldown de 60 min por empresa; backoff de 1 h → 6 h → 24 h em falha; teto de 500
  documentos por empresa/ronda.
- Falha de uma empresa nunca derruba as outras nem a ronda DF-e.
- No início da ronda e ao fim de cada coleta, a normalização do acervo legado
  (`acervo-normalizacao.ts`) lê até 50 XMLs pendentes e grava `tipo_documento`:
  eventos saem da listagem/contadores, são indexados em `nfse_events` e aplicam a
  situação na nota-pai quando ela existe; XML ilegível fica `indeterminado`
  (visível, nunca escondido).
- Eventos pendentes são reconciliados no início da ronda e ao fim de cada coleta
  (`eventos-nfse.ts`): evento que chegou antes da nota atualiza o status assim que
  a nota aparece, sem depender de nova consulta ao ADN.
- Auditoria `nfse.tomadas_buscadas` (sem PII, chaves via hash) com contadores de
  eventos aplicados/pendentes/ignorados, não-NFS-e descartados e normalização do
  acervo.

### 7.1 Eventos e situação da nota

- O evento é um documento próprio: `EVT` + chave + `tpEvento` + sequência no Id,
  `chNFSe` no pedido. Ele **nunca** é gravado como nota.
- Efeito por allowlist: `101101`, `105104` e `305101` → `cancelada`;
  `105102` → `substituida`; manifestações, análise fiscal (`101103`) e
  indeferimento (`105105`) são informativos e não mudam a situação.
- `cancelada` é terminal: nenhum evento posterior nem re-coleta regride o
  estado. `substituida` cede lugar a `cancelada`.
- Sem nota-pai, o evento fica `pendente` em `nfse_events` (XML arquivado em
  `.../{ENTRADA|SAIDA}/EVENTOS/`) e é reaplicado quando a nota chegar, for
  re-coletada ou reimportada. Status visível na Central pelo selo da nota.

---

## 8. Superfícies

| Superfície | Papel |
|---|---|
| `/central-notas-fiscais?tipo=nfse` | Consulta **somente leitura** de TODAS as empresas (sem seleção obrigatória): tabela, contadores Todas/Entradas/Saídas/Sem direção, prévia, download XML/PDF. Eventos e outros documentos não aparecem |
| `/nfse` | Redireciona para a Central (aba NFS-e) — a tela de cards de empresas foi removida em 09/dez/2026 |
| `/nfse/coletas` | Gestão: seletor de empresa embutido, buscar no ADN, importar, remover do índice, regenerar PDF, saúde do cursor |
| `/nfse/integracao` | Flags: módulo, transporte real, produção (kill-switches) |
| `/clients` (+ detalhe) | Cadastro do cliente (sem flag de emissor e sem dados tributários do prestador) |

A janela exclusiva do emissor (`?emitter=1`, `nfse:window:open`) foi removida.

---

## 9. Configurações

| Flag | Default | Efeito |
|---|---|---|
| `nfseModuleEnabled` | `true` | Liga o módulo NFS-e (coleta) |
| `dfeNfseEnabled` | `true` | Kill-switch do passo NFS-e no Worker |
| `nfseRealTransportEnabled` | `true` | mTLS real com o PFX do cofre (desligar = simulado explícito em homologação e fail-closed em produção) |
| `nfseProductionEnabled` | `true` | Segunda trava de produção (exige transporte real) |

As duas últimas vêm ligadas por padrão desde 09/dez/2026 (decisão do dono: consultar todas
as empresas sem habilitação manual) e continuam existindo como kill-switch. Bancos
existentes foram alinhados pela migração v42.

---

## 10. Testes e verificação

- `tests/unit/nfse-tomadas.test.ts` — busca/importação, paths, PDF auxiliar.
- `tests/unit/nfse-tomadas-cursor.test.ts` — cursor NSU, paginação, sem-xml, adapter ADN.
- `tests/unit/nfse-gate-e-coletas.test.ts` — coleta ADN, certificado, direção, realocação.
- `tests/unit/nfse-coleta-worker.test.ts` — passo do Worker (flags, lock, backoff, cooldown).
- `tests/unit/nfse-canonical-acervo-guardrail.test.ts` — acervo canônico.
- `tests/unit/nfse-legado-migration.test.ts` — migração v40.
- `tests/unit/nfse-documento-nfse.test.ts` — classificador de documento (nota x evento x DPS).
- `tests/unit/nfse-eventos-coleta.test.ts` — eventos não viram nota, colisão legada e normalização.
- `tests/unit/fiscal-coletas.test.ts` — helpers da listagem (não-notas fora de contadores/filtros).
- `npm run verify` (typecheck + lint + format + suíte completa) é o gate.

---

## 11. Arquivos-chave

| Arquivo | Responsabilidade |
|---|---|
| `electron/main/nfse/application/tomadas-service.ts` | `buscarTomadas`, `importarArquivo`, `regenerarPdfColeta`, `resolverAmbienteNfse` |
| `electron/main/nfse/application/coleta-worker.ts` | Passo NFS-e do Worker DF-e |
| `electron/main/nfse/application/coleta-lock.ts` | Lock único por empresa/ambiente |
| `electron/main/nfse/infrastructure/sefin-adapter.ts` | ADN Contribuintes + mTLS + DANFSe oficial |
| `electron/main/nfse/infrastructure/canonical-file-store.ts` | Caminho canônico e escrita única |
| `electron/main/nfse/infrastructure/nfse-nsu-control.ts` | Cursor NSU |
| `electron/main/nfse/domain/direcao-policy.ts` | Classificação de direção |
| `electron/main/nfse/infrastructure/danfse-renderer.ts` (+ `danfse-nacional/**`) | DANFSe auxiliar (NT 008) |
| `electron/main/nfse/handlers.ts` | Canais `nfse:coletas:*` e `nfse:status` |
| `electron/main/db/repositories/nfse-collected-notes.ts` | Repositório do acervo |
| `src/components/nfse/nfse-coletas-manage-panel.tsx` | Gestão das coletas |
| `src/components/central/nfse-coletas-read-panel.tsx` | Aba NFS-e da Central (leitura) |

---

## 12. Fluxo operacional fim a fim (o fluxo validado)

### 12.1 Coleta automática (Worker DF-e)

```
sweep DF-e (main)
  └─ runNfseColetaRound
       ├─ gate: dfeModuleEnabled && dfeNfseEnabled && nfseModuleEnabled
       │        && nfseRealTransportEnabled && cofre desbloqueado
       ├─ para cada empresa ativa:
       │    ├─ lock (empresa, ambiente) ocupado? → pula
       │    ├─ backoff vigente? → pula
       │    ├─ cooldown de 60 min desde lastSyncAt? → pula
       │    └─ buscarTomadas({ clientId, limite })
       │         ├─ resolve certificado A1 (PFX do cofre)
       │         ├─ mTLS ADN: GET /contribuintes/DFe/{NSU}
       │         │   ?cnpjConsulta=<CNPJ> | cpfConsulta=<CPF>&lote=true
       │         ├─ LoteDFe: NSU + ArquivoXml (base64)
       │         ├─ classifica direção (prestador/tomador × cliente)
       │         ├─ arquiva XML + PDF (oficial ADN → auxiliar NT 008)
       │         ├─ upsert nfse_collected_notes
       │         ├─ cursor nfse_nsu_control SÓ após persistir a página
       │         └─ auditoria nfse.tomadas_buscadas (origem=worker)
       ├─ sucesso: lastSyncAt, zera backoff
       ├─ erro: backoff 1h → 6h → 24h (isolado por empresa)
       └─ novas/atualizadas > 0 → broadcast nfse:changed
```

Regras: produção exige `nfseProductionEnabled && nfseRealTransportEnabled`; o cursor
nunca regride; falha de uma empresa não afeta as demais.

### 12.2 Coleta manual (mesma implementação, mesmo lock)

```
Central → aba NFS-e → Gerenciar (/nfse/coletas?clientId=…)
  ├─ Buscar no ADN   → nfse:coletas:buscar → withColeta(lock) → buscarTomadas
  ├─ Importar        → nfse:coletas:import  → arquiva XML/PDF e fecha o par
  ├─ Remover         → nfse:coletas:remove  → remove do índice (arquivos ficam)
  └─ Regenerar PDF   → nfse:coletas:regenerarPdf → DANFSe auxiliar NT 008
```

### 12.3 Consulta (somente leitura)

```
Central → aba NFS-e (default TODAS as empresas; seletor apenas filtra)
  ├─ nfse:coletas:list ({ clientId? } → listByClient | listAll com clientName)
  ├─ filtros Todas / Entradas / Saídas / Indefinidas
  ├─ prévia: files:explorer:read   (sem regenerar nada)
  └─ download: files:explorer:download (XML / PDF)
```

### 12.4 Matriz de flags

| Cenário | Coleta automática | Coleta manual |
|---|---|---|
| `nfseModuleEnabled=false` | não | não (UNAVAILABLE) |
| `dfeNfseEnabled=false` | não | sim |
| `nfseRealTransportEnabled=false` | não (nada a buscar) | sim, modo simulado explícito |
| `nfseProductionEnabled=false` | homologação | homologação |
| transporte real + produção | produção (mTLS) | produção (mTLS) |

### 12.5 Comportamento em falha

- Sem certificado/PFX com transporte real: erro claro por empresa, backoff; demais seguem.
- HTTP/transporte no meio da coleta: cursor fica na última página persistida.
- Lote sem documentos (`E2220/E2230/E2240`/`SEM_DADOS`): fim da ronda, sem erro.
- Item sem XML: não persiste documento, mas o cursor avança (contado em `ignoradosSemXml`).

