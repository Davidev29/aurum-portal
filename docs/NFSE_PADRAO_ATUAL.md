# Padrão atual — Módulo NFS-e (Notas Fiscais)

> Documento canônico do padrão vigente do módulo de notas fiscais (NFS-e).
> Atualizado em 06/12/2026, após a reorganização da coleta (Central de notas)
> e da estrutura de pastas (`NFS-e/<AAAA>/<COMP>/{ENTRADA|SAIDA}`).
> Complementa: `docs/NFSE_TOMADAS_ENTRADAS_SAIDAS.md`, `docs/adr/0018-nfse-tomadas-entradas-saidas.md`,
> `design/ux/nfse-central-de-notas.md`, `design/ux/nfse-empresas-dashboard.md`.

---

## 1. Escopo e visão geral

O módulo NFS-e trata de **dois fluxos distintos**:

1. **Saídas (emitidas)** — NFS-e prestadas pelo cliente (emissor), geradas
   pelo próprio sistema (`nfse_notes`), com DPS, chave, situação e reemissão.
2. **Central de notas** — acervo de **documentos fiscais coletados** (ADN
   Contribuintes e importação manual), classificados como **entrada**
   (tomada), **saída** (emitida em outra fonte) ou **indefinida**. Exposto
   na UI como "Central de notas" com filtros por direção.

A coleta **busca saídas e entradas** (comportamento correto e desejado), pois
o ADN distribui todos os documentos em que o contribuinte aparece como
emitente, tomador ou intermediário. A UI diferencia a direção de cada nota.

---

## 2. Direção fiscal

Toda NFS-e do acervo canônico carrega uma **direção**:

| Direção (banco) | Significado | Quem é o cliente | Segmento no disco |
|---|---|---|---|
| `saida` | NFS-e **prestada/emitida** | prestador (emissor) | `.../NFS-e/<AAAA>/<COMP>/SAIDA/` |
| `entrada` | NFS-e **tomada/recebida** | tomador | `.../NFS-e/<AAAA>/<COMP>/ENTRADA/` |
| `indefinida` | participação não determinável | — | `.../NFS-e/<AAAA>/<COMP>/ENTRADA/` (lado conservador) |

- Disco usa `SAIDA`/`ENTRADA` (singular, ASCII-safe); rótulos de UI usam
  "Saídas"/"Entradas" (com acento).
- A classificação é feita por `electron/main/nfse/domain/direcao-policy.ts`:
  compara os documentos de `<prest>`/`<toma>` do XML com o documento do
  cliente. **Só afirma entrada/saída com evidência**; caso contrário
  `indefinida` (nunca inventa).

---

## 3. Coleta de documentos fiscais

### 3.1 Busca automatizada — ADN Contribuintes

- Entrada: `nfse:coletas:buscar` (IPC) → `buscarTomadas()` em
  `electron/main/nfse/application/tomadas-service.ts`.
- Portal: `NfseGateway.consultarTomadas` → ADN Contribuintes
  (`GET /contribuintes/DFe/{NSU}`), com paginação por NSU até esgotar o lote
  ou atingir o limite.
- Para cada tomada:
  - `upsert` em `nfse_collected_notes` (`origem='api'`);
  - arquiva o par PDF+XML na pasta correta conforme a direção.
- Ambiente padrão deriva das flags (produção quando `nfseProductionEnabled`
  e `nfseRealTransportEnabled`); homologação caso contrário.
- Sem transporte real: retorna lista vazia + `simulado: true` (fail-closed,
  nunca chave fictícia).

### 3.2 Importação manual

- Entrada: `nfse:coletas:import` → `importarArquivo()`.
- Aceita XML ou PDF.
  - XML com chave de 44 dígitos → `situacao='coletada'`;
  - XML sem chave válida → `situacao='rascunho_nao_fiscal'`;
  - PDF avulso → destinado explicitamente a `ENTRADA`.
- Classifica a direção pelo XML (emitente vs. cliente); PDF assume `entrada`.
- Fecha o par: XML importado sem PDF recebe o DANFSe auxiliar (NT 008).

### 3.3 Classificação (direcao-policy)

- `entrada` / `saida` apenas com evidência documental.
- `indefinida` quando não há evidência suficiente (nunca inventa).
- Indefinidas são arquivadas em `ENTRADA` (lado conservador) mas ficam
  sinalizadas no banco (`direcao='indefinida'`).

---

## 4. Arquivamento canônico

### 4.1 Layout de pastas (padrão atual)

```
<filesRoot>\<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\{ENTRADA|SAIDA}\NFS-E N° <numero>.{xml|pdf}
```

Exemplos:
```
…\NFS-e\2026\06.2026\SAIDA\NFS-E N° 49.xml
…\NFS-e\2026\06.2026\SAIDA\NFS-E N° 49.pdf
…\NFS-e\2026\12.2026\ENTRADA\NFS-E N° tomada-020371018033.xml
…\NFS-e\2026\12.2026\ENTRADA\NFS-E N° tomada-020371018033.pdf
```

- `filesRoot` é a pasta raiz configurada nas configurações do módulo de
  arquivos.
- Disco usa `ENTRADA`/`SAIDA` (singular, ASCII-safe); UI usa "Entradas"/
  "Saídas".
- Construtor: `buildNfseRelativePath({ ..., direcao })` em
  `electron/main/nfse/infrastructure/canonical-file-store.ts`. Default
  `saidas` por compatibilidade.
- `parseNfseDirecaoFromPath()` identifica a direção a partir do
  `relativePath`; retorna `null` para o **layout legado**
  (`NFS-e/<AAAA>/<COMP>/` sem segmento de direção), que continua legível.
  Reconhece também o layout anterior (`Entradas`/`Saidas` no topo) para
  compatibilidade.

### 4.2 Par XML + PDF

- XML é o documento fiscal (imutável, nunca fabricado).
- Quando só o XML existe, o DANFSe auxiliar é renderizado localmente
  (`renderDanfsePdf`, NT 008) para fechar o par.
- PDF avulso sem XML é arquivado sozinho — o XML nunca é inventado.
- `pdfOrigem` distingue `oficial` (portal/ADN) de `auxiliar` (local).

### 4.3 PDF oficial vs. auxiliar

- O sistema tenta primeiro o **DANFSe oficial do ADN**
  (`obterDocumento(chave, 'pdf')`).
- Na indisponibilidade (esperada hoje), cai no renderer local (NT 008), que
  gera o DANFSe no layout padrão nacional (A4, chave, QR Code, emitente/
  tomador, serviço, valores, IBS/CBS, protocolo).
- PDFs auxiliares antigos ("em branco") são regenerados sob demanda via
  `nfse:coletas:regenerarPdf`.

### 4.4 Integridade e segurança

- Staging → rename atômico; `writeUniqueFile` (nunca sobrescreve, sufixo
  ` (2)` em colisão).
- `relativePath` + `sha256` persistidos no banco; caminho absoluto nunca
  cruza o IPC nem a auditoria.
- `resolveVerified()` valida o caminho antes de qualquer leitura.

---

## 5. Central de notas (UI)

### 5.1 Menu e navegação

- Menu lateral do emissor: item **Central de notas** (ícone `Inbox`),
  substituindo o antigo "Entradas (tomadas)".
- Aba `Saídas (emitidas)` permanece separada para notas emitidas pelo
  próprio sistema (com Reemitir).

### 5.2 Filtros e tabela

- Filtros (chips): **Todas (N)**, **Entradas (E)**, **Saídas (S)**, com
  contagens dinâmicas.
- Tabela: Número, Emitente, Competência, Direção (badge com texto),
  Situação, Origem (`SEFIN (API)` / `Importado`), Chave, ações.
- Badge de direção:
  - `Saída (emitida)` (warning)
  - `Entrada (tomada)` (success)
  - `Indefinida` (secondary)

### 5.3 Ações

- **Visualizar** — prévia PDF (iframe) ou XML (texto), via
  `files:explorer:read` auditado.
- **XML** / **PDF** — download do acervo.
- **Remover** — remove do índice (arquivos canônicos preservados).
- Buscar no ADN + Importar (barra de ações).

### 5.4 Estados vazios

- Acervo vazio: "Nenhuma nota na central" + CTAs Buscar no ADN / Importar.
- Filtro sem resultado: "Nenhuma nota de entrada/saída neste filtro."

### 5.5 Resumo (Visão geral)

- StatCard "Central de notas" = total coletado, hint
  "E entrada(s) · S saída(s)".

---

## 6. Banco de dados

### 6.1 `nfse_collected_notes`

Colunas relevantes:
- `id`, `client_id`, `chave_acesso`, `numero`, `competencia`,
  `emitente_nome`, `emitente_documento`, `valor_centavos`, `situacao`,
  `xml_relative_path`, `pdf_relative_path`, `xml_sha256`, `pdf_sha256`,
  `origem` (`api` | `import`), `direcao` (`entrada` | `saida` |
  `indefinida`), `pdf_origem` (`oficial` | `auxiliar` | null),
  `created_at`, `updated_at`.

### 6.2 `nfse_notes` (Saídas emitidas)

Notas emitidas pelo sistema (DPS, chave, situação, protocolo). Documentos
físicos via `nfse_note_documents` (quando presentes).

### 6.3 `nfse_note_documents`

`id`, `note_id`, `kind` (`xml` | `pdf`), `relative_path`, `sha256`,
`canonicalized`, timestamps.

---

## 7. Auditoria

| Evento | Quando |
|---|---|
| `nfse.tomadas_buscadas` | cada busca ADN (`encontradas/novas/atualizadas/simulado/ambiente/competencia/direcoes`) |
| `nfse.coleta_imported` | cada importação (`kind/situacao/direcao/parCompleto`) |
| `nfse.coleta_removed` | remoção do índice |
| `nfse.coleta_pdf_regenerated` | regeneração de PDF auxiliar |

Sem PII além do `clientId`; chaves de acesso circulam por hash em outros
eventos.

---

## 8. Legado e migração

- Arquivos no layout antigo (`NFS-e/Entradas/...`, `NFS-e/Saidas/...` ou
  `NFS-e/<AAAA>/<COMP>/` sem segmento) **não são movidos automaticamente**
  pelo código; a migração física é operação explícita (já executada no
  acervo de dev).
- Leitura compatível via `parseNfseDirecaoFromPath() → null` para o layout
  mais antigo (sem segmento de direção).
- Novas emissões gravam em `SAIDA`; novas tomadas/importações em
  `ENTRADA` (ou `SAIDA` conforme classificação).

---

## 9. Testes e verificação

- `tests/unit/nfse-tomadas.test.ts` — acervo separado, busca/importação,
  paths, PDF auxiliar.
- `tests/unit/nfse-gate-e-coletas.test.ts` — classificação entrada/saída/
  indefinida, arquivamento em pastas distintas, realocação, PDF oficial.
- `tests/e2e/nfse-emissor-visual.spec.ts` — navegação da Central de notas
  sem `pageerror`.

Verificações atuais: typecheck OK, lint 0 erros, 114 arquivos / 1174 testes
passando, build OK.

---

## 10. Critérios de aceite

- [x] Menu "Entradas (tomadas)" renomeado para "Central de notas".
- [x] Filtros Todas / Entradas / Saídas com contagens dinâmicas.
- [x] Coluna Direção com badge textual (entrada/saída/indefinida).
- [x] XML e PDF arquivados em `ENTRADA/` ou `SAIDA/` conforme classificação.
- [x] PDF oficial preferido; auxiliar (NT 008) fecha o par quando necessário.
- [x] Estados vazios contextuais.
- [x] Sem `pageerror` nos viewports 1440/1024/768/390.
- [x] Acervo de dev migrado para o novo layout (94 arquivos, 0 órfãos).

---

## 11. Arquivos-chave

| Arquivo | Responsabilidade |
|---|---|
| `electron/main/nfse/infrastructure/canonical-file-store.ts` | `buildNfseRelativePath`, `parseNfseDirecaoFromPath`, `NFSE_DIRECAO_FOLDER` |
| `electron/main/nfse/domain/direcao-policy.ts` | classificação entrada/saída/indefinida |
| `electron/main/nfse/application/tomadas-service.ts` | `buscarTomadas`, `importarArquivo`, `regenerarPdfColeta` |
| `electron/main/nfse/infrastructure/sefin-adapter.ts` | ADN Contribuintes, `obterDocumento` |
| `electron/main/nfse/handlers.ts` | canais IPC `nfse:coletas:*` |
| `src/app/nfse/painel/page.tsx` | UI da Central de notas |
| `src/components/nfse/nfse-emitter-shell.tsx` | menu lateral (Central de notas) |
| `src/lib/nfse-queries.ts` / `src/lib/nfse-api.ts` | wrappers e queries |
| `electron/main/db/repositories/nfse-collected-notes.ts` | repositório do acervo |
| `electron/main/nfse/infrastructure/danfse-renderer*` | DANFSe auxiliar (NT 008) |