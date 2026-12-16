# NFS-e — Entradas × Saídas e coleta de documentos

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Fonte de verdade:**
> `electron/main/nfse/`
>
> Documento de coleta. O fim da emissão está registrado no
> [ADR 0019](adr/0019-nfse-somente-coleta.md) e o padrão vigente em
> [NFSE_PADRAO_ATUAL.md](NFSE_PADRAO_ATUAL.md).

A coleta do ADN Contribuintes arquiva cada NFS-e no acervo canônico por direção
fiscal, sem emitir notas.

## 1. Direção fiscal e acervo em disco

Toda NFS-e do acervo canônico carrega uma **direção**:

| Direção | Significado | Quem é o cliente | Segmento no disco |
|---|---|---|---|
| `saidas` | NFS-e **prestada** pelo cliente | prestador | `.../NFS-e/<AAAA>/<COMP>/SAIDA/` |
| `entradas` | NFS-e **tomada/recebida** | tomador | `.../NFS-e/<AAAA>/<COMP>/ENTRADA/` |
| `indefinida` | participação não determinável ("Sem direção") | — | `.../ENTRADA/` (conservador) |

`saidas` não significa "emitida pelo sistema": a emissão foi descontinuada
(ADR 0019); significa "prestada pelo cliente", venha do ADN ou de importação.

Layout completo:

```text
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.pdf
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.pdf
```

- O disco usa `ENTRADA`/`SAIDA` (ASCII); rótulos de UI usam `Entradas`/`Saídas`.
- Construtor: `buildNfseRelativePath({ ..., direcao })`
  (`electron/main/nfse/infrastructure/canonical-file-store.ts`).
- `parseNfseDirecaoFromPath()` identifica a direção de um `relativePath` e
  retorna `null` para o **layout legado** (`NFS-e/ANO/COMPETENCIA/` sem
  segmento), que continua legível. Nada antigo é movido automaticamente.
- Regras herdadas do acervo: staging → rename atômico, `writeUniqueFile`
  (nunca sobrescreve, sufixo ` (2)` em colisão), `relativePath` + `sha256`
  no banco; caminho absoluto nunca cruza o IPC nem a auditoria.

## 2. Coleta — `application/tomadas-service.ts`

Centraliza a busca e a importação de NFS-e do acervo:

| Função | Origem | O que faz |
|---|---|---|
| `buscarTomadas(db, deps, { clientId, competencia?, periodoInicio?, periodoFim?, limite?, certificateId?, nsu?, ambiente? })` | ADN Contribuintes via `NfseGateway.consultarTomadas` | Busca por NSU com cursor persistido; classifica a direção pela participação do cliente no XML, arquiva o par XML+PDF e faz `upsert` em `nfse_collected_notes` (`origem='api'`) |
| `importarArquivo(db, deps, { clientId, fileName, bytes })` | Arquivo avulso (diálogo do painel) | Importa XML/PDF para o acervo (`origem='import'`); XML só entra se for NFS-e com chave de 50 posições (`coletada`). Evento aplica na nota-pai existente ou é recusado; DPS/resumo/XML desconhecido é recusado. PDF avulso vira `rascunho_nao_fiscal` |

**Par PDF+XML:**

- XML do portal/importação é o documento fiscal (imutável, nunca fabricado).
- Quando só o XML existe, o DANFSe auxiliar é renderizado localmente
  (`renderDanfsePdf`, NT 008) para fechar o par; `pdf_origem` registra
  `oficial` ou `auxiliar`. O renderer é **fail-closed**: XML que não é NFS-e
  (evento, DPS, ilegível) nunca gera PDF de prévia.
- PDF avulso sem XML é arquivado sozinho — o XML nunca é inventado.
- `deps.gatewayFactory` opcional permite injetar gateway em testes.

**Fail-closed:** módulo desligado, cofre bloqueado ou produção sem
`nfseRealTransportEnabled + nfseProductionEnabled` abortam antes de qualquer
I/O. Sem transporte real, a busca retorna **lista vazia + `simulado: true`** —
nunca chave fictícia.

## 3. Portal — `infrastructure/sefin-adapter.ts`

- `consultarTomadas({ tomadorDocumento, competencia?, periodoInicio?, periodoFim?, limite? })`
  → `GET {adn}/contribuintes/DFe/{NSU}?cnpjConsulta=<CNPJ>|cpfConsulta=<CPF>&lote=true`
  (real, com mTLS) ou lista vazia simulada.
- `obterDocumento(chave, 'xml' | 'pdf')`
  → documento do ADN (real) ou 404 simulado.
- O `LoteDFe` mistura NFS-e, eventos e DPS. O XML é classificado por
  `domain/documento-nfse.ts`: só NFS-e vira tomada; eventos vão para
  `eventos[]` (persistidos em `nfse_events`, XML em `EVENTOS/` e aplicados à
  nota-pai; sem nota-pai ficam pendentes) e DPS/resumo são contados em
  `ignoradosNaoNfse`.
- O endpoint antigo `/SefinNacional/tomadas` não existe mais na documentação
  oficial e foi substituído pelo ADN Contribuintes.

## 4. Superfície IPC / preload / renderer

Canais (`shared/contracts.ts`, `electron/main/nfse/handlers.ts`):

| Canal | Descrição |
|---|---|
| `nfse:coletas:list` | lista o acervo (por cliente ou de todos) |
| `nfse:coletas:buscar` / `buscarTodas` | busca automatizada no ADN |
| `nfse:coletas:import` | diálogo + importação de arquivo |
| `nfse:coletas:get` / `remove` | detalhe / remoção do índice (arquivos canônicos preservados) |
| `nfse:coletas:regenerarPdf` | regenera o DANFSe auxiliar |
| `nfse:coletas:health` / `counts` | saúde do cursor e contadores por direção |
| `nfse:status` | estado do módulo e das flags |

Renderer: `src/lib/nfse-api.ts` (wrappers finos) → `src/lib/nfse-queries.ts`
(`useNfseColetas*`, invalidação `['nfse']`). Download reutiliza
`files.explorer.download({ relativePath })` — o `relativePath` canônico é o
único identificador que cruza o IPC.

## 5. UI

- `/central-notas-fiscais?tipo=nfse` — consulta **somente leitura** do acervo de
  todas as empresas: tabela, contadores Todas/Entradas/Saídas/Indefinidas,
  prévia e download XML/PDF.
- `/nfse/coletas` — gestão: seletor de empresa, buscar no ADN, importar,
  remover do índice, regenerar PDF e saúde do cursor.
- `/nfse` redireciona para a Central (aba NFS-e).
- `/nfse/integracao` expõe as flags do módulo.

## 6. Auditoria

| Evento | Quando |
|---|---|
| `nfse.tomadas_buscadas` | cada busca (`encontradas/novas/atualizadas/simulado/ambiente/competencia`) |
| `nfse.coleta_imported` | cada importação (`kind/situacao/direcao/parCompleto`) |
| `nfse.coleta_removed` | remoção do índice |

Sem PII além do `clientId`: chaves de acesso circulam por hash quando
aparecem em eventos.

## 7. Legado e migração

- Arquivos no layout antigo (`NFS-e/ANO/...`) **não são movidos** — leitura
  compatível via `parseNfseDirecaoFromPath() → null`.
- As tabelas de emissão e os dados tributários do prestador foram removidos nas
  migrações v40 e v41 ([ADR 0019](adr/0019-nfse-somente-coleta.md)).
- A janela e as telas exclusivas do emissor foram removidas; o histórico de
  notas emitidas foi importado para `nfse_collected_notes` como direção
  `saida`.

## 8. Testes

- `tests/unit/nfse-tomadas.test.ts` — busca/importação, paths, PDF auxiliar.
- `tests/unit/nfse-tomadas-cursor.test.ts` — cursor NSU, paginação, sem-xml, adapter ADN.
- `tests/unit/nfse-gate-e-coletas.test.ts` — coleta ADN, certificado, direção, realocação.
- `tests/unit/nfse-coleta-worker.test.ts` — passo do Worker (flags, lock, backoff, cooldown).
- `tests/unit/nfse-canonical-acervo-guardrail.test.ts` — acervo canônico.
- `tests/unit/nfse-legado-migration.test.ts` — migração v40.
