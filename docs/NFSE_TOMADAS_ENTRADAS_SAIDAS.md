# NFS-e — Entradas × Saídas e bloco de tomadas

> Documento de coleta. O fim da emissão está nos ADRs 0019/0020 e o padrão vigente em
> `docs/NFSE_PADRAO_ATUAL.md`. Spec de UI histórica: `design/ux/nfse-empresas-dashboard.md`.

## 1. Direção fiscal e acervo em disco

Toda NFS-e do acervo canônico carrega uma **direção**:

| Direção | Significado | Quem é o cliente | Segmento no disco |
|---|---|---|---|
| `saidas` | NFS-e **prestada/emitida** | prestador (emissor) | `.../NFS-e/<AAAA>/<COMP>/SAIDA/` |
| `entradas` | NFS-e **tomada/recebida** | tomador | `.../NFS-e/<AAAA>/<COMP>/ENTRADA/` |

Layout completo:

```text
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.pdf
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.pdf
```

- Disco usa `Saidas` (sem acento, ASCII-safe); rótulos de UI usam `Saídas`.
- Construtor: `buildNfseRelativePath({ ..., direcao })`
  (`electron/main/nfse/infrastructure/canonical-file-store.ts`). Default
  `saidas` por compatibilidade.
- `parseNfseDirecaoFromPath()` identifica a direção de um `relativePath`;
  retorna `null` para o **layout legado** (`NFS-e/ANO/COMPETENCIA/` sem
  segmento), que continua legível. Nada antigo é movido automaticamente.
- Regras herdadas do acervo: staging → rename atômico, `writeUniqueFile`
  (nunca sobrescreve, sufixo ` (2)` em colisão), `relativePath` + `sha256`
  no banco; caminho absoluto nunca cruza o IPC nem a auditoria.

## 2. Bloco de tomadas — `application/tomadas-service.ts`

Centraliza tudo que envolve **notas de serviços tomados** (cliente = tomador):

| Função | Origem | O que faz |
|---|---|---|
| `buscarTomadas(db, deps, { clientId, competencia?, periodoInicio?, periodoFim?, limite?, certificateId?, ambiente? })` | Portal SEFIN via `NfseGateway.consultarTomadas` | Busca automatizada; para cada tomada faz `upsert` em `nfse_collected_notes` (`origem='api'`) e arquiva o par PDF+XML em **Entradas** |
| `importarArquivo(db, deps, { clientId, fileName, bytes })` | Arquivo avulso (diálogo do painel) | Importa XML/PDF para **Entradas** (`origem='import'`); XML com chave válida vira `coletada`, sem chave vira `rascunho_nao_fiscal` |

**Par PDF+XML garantido nas Entradas:**
- XML do portal/importação é o documento fiscal (imutável, nunca fabricado).
- Quando só o XML existe, o DANFSe auxiliar é renderizado localmente
  (`renderDanfsePdf`, NT 008) para fechar o par.
- PDF avulso sem XML é arquivado sozinho — o XML nunca é inventado.
- `deps.gatewayFactory` opcional permite injetar gateway em testes.

**Fail-closed:** módulo desligado, cofre bloqueado ou produção sem
`nfseRealTransportEnabled + nfseProductionEnabled` abortam antes de qualquer
I/O. Sem transporte real, a busca retorna **lista vazia + `simulado: true`**
— nunca chave fictícia.

## 3. Portal — `infrastructure/sefin-adapter.ts`

Novos métodos do `NfseGateway`:

- `consultarTomadas({ tomadorDocumento, competencia?, periodoInicio?, periodoFim?, limite? })`
  → `GET /SefinNacional/tomadas?...` (real) ou lista vazia simulada.
- `obterDocumento(chave, 'xml' | 'pdf')`
  → `GET /SefinNacional/nfse/{chave}/{xml|pdf}` (real) ou 404 simulado.

## 4. Superfície IPC / preload / renderer

Canais (`shared/contracts.ts`, `electron/main/nfse/handlers.ts`):

| Canal | Direção | Descrição |
|---|---|---|
| `nfse:coletas:list` | Entradas | lista tomadas do cliente |
| `nfse:coletas:buscar` | Entradas | busca automatizada na SEFIN |
| `nfse:coletas:import` | Entradas | diálogo + importação de arquivo |
| `nfse:coletas:get` / `nfse:coletas:remove` | Entradas | detalhe / remoção do índice (arquivos canônicos preservados) |
| `nfse:notes:listByClient` | Saídas | lista notas emitidas |
| `nfse:notes:documents` | Saídas | documentos (xml/pdf) de uma nota |

Renderer: `src/lib/nfse-api.ts` (wrappers finos) →
`src/lib/nfse-queries.ts` (`useNfseColetas*`, `useNfseNoteDocuments`,
invalidação `['nfse']`) → `src/app/nfse/painel/page.tsx`.
Download reutiliza `files.explorer.download({ relativePath })` — o
`relativePath` canônico é o único identificador que cruza o IPC.

## 5. UI — painel da empresa

- Abas: **Saídas (emitidas)** e **Central de notas** (shell do emissor
  acompanha os mesmos rótulos).
- Barra de ações: **Buscar tomadas na SEFIN** (automático, mês corrente) +
  **Importar nota tomada (Entradas)**.
- Tabela Entradas: número, emitente, competência, situação, **origem**
  (`SEFIN (API)` / `Importado`), chave + botões **XML / PDF**
  (desabilitados quando o formato ainda não está arquivado) + **Remover**.
- Tabela Saídas: DPS, chave, competência, situação + **XML / PDF** (via
  `nfse:notes:documents`) + Reemitir.
- Rodapé do painel declara os dois segmentos do acervo.

## 6. Auditoria

| Evento | Quando |
|---|---|
| `nfse.tomadas_buscadas` | cada busca (`encontradas/novas/atualizadas/simulado/ambiente/competencia`) |
| `nfse.coleta_imported` | cada importação (`kind/situacao/direcao/parCompleto`) |
| `nfse.coleta_removed` | remoção do índice |

Sem PII além do `clientId`: chaves de acesso circulam por hash quando
aparecem em outros eventos (`nfse.emitted`).

## 7. Legado e migração

- Arquivos no layout antigo (`NFS-e/ANO/...`) **não são movidos** — leitura
  compatível via `parseNfseDirecaoFromPath() → null`.
- Novas emissões gravam em `Saidas`; novas tomadas/importações em `Entradas`.
- Migração física do legado, se um dia desejada, deve ser operação
  explícita com auditoria (fora do escopo).

## 8. Testes

`tests/unit/nfse-tomadas.test.ts` (4 casos, banco `:memory:`):

1. Paths de entradas/saídas diferem; parser detecta a direção; legado → `null`.
2. Busca simulada retorna lista vazia + `simulado: true` sem gravar nada.
3. Busca via API (gateway injetado com `xmlBase64`) grava `origem='api'` com
   XML + PDF auxiliar em `Entradas/11.2026/`.
4. Importação manual de XML com chave de 44 dígitos vira `coletada` com o par
   em `Entradas`.
