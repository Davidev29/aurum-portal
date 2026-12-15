# UX Spec: Central DF-e — abas NF-e / NFC-e / CT-e / MDF-e

> **Documento histórico.** Registra a proposta de 6 de dezembro de 2026. A Central atual
> vive em `/central-notas-fiscais` e usa o parâmetro `tipo`, não a aba `coletas` do painel
> NFS-e nem o parâmetro `subview`. Consulte [Módulo DF-e](../../knowledge/modulo-dfe.md) e
> [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Status:** Proposta de extensão (avaliação do Time de Design)
**Data:** 06/dez/2026
**Complementa:** `design/ux/nfse-central-de-notas.md`, `design/ux/nfse-empresas-dashboard.md`
**Escopo:** NÃO modificar a aba NFS-e ("Central de notas") existente; adicionar
abas para os demais documentos fiscais eletrônicos (DF-e) dentro da mesma
Central. Somente design/UX — sem código.

---

## 1. Contexto e problema

A Central de notas hoje cobre apenas NFS-e coletadas via ADN/importação. A
mesma infraestrutura (busca por NSU, importação de XML/PDF, acervo canônico em
`DEPARTAMENTOS/FISCAL/...`, preview interno, download, remoção do índice)
precisa ser estendida para os demais DF-e em que a empresa aparece como
emitente/destinatário/transportador:

- **NF-e** (modelo 55) — mercadorias, com manifestação do destinatário.
- **NFC-e** (modelo 65) — consumidor final.
- **CT-e** (modelo 57) — transporte de cargas.
- **MDF-e** (modelo 58) — manifesto de documentos fiscais.

A aba NFS-e permanece **intocada** (colunas, filtros, badges e ações atuais).

---

## 2. Estrutura de abas (inner tab bar da Central)

A aba externa `Central de notas` do painel **não muda**. Dentro dela, abaixo do
cabeçalho de ações da Central, passa a existir uma **barra de abas interna**
(`role="tablist"`, `aria-label="Tipo de documento fiscal"`) com as DF-e:

| Ordem | Id interno | Rótulo da aba | Ícone sugerido (lucide) |
|---|---|---|---|
| 1 | `nfse` | NFS-e (existente) | `Receipt` |
| 2 | `nfe` | NF-e | `Package` |
| 3 | `nfce` | NFC-e | `ShoppingBag` |
| 4 | `cte` | CT-e | `Truck` |
| 5 | `mdfe` | MDF-e | `FileStack` |

- A aba `nfse` é a **default** e permanece idêntica ao comportamento atual
  (filtros Todas/Entradas/Saídas, tabela atual, preview, download, remover).
- A aba ativa é sincronizada com `subview` (query param) para deep-link
  (`?view=coletas&subview=nfe`), reaproveitando `setSearchParams`/`useSearchParam`
  já usados no painel.
- Em viewport 390 px, as abas internas **empilham em 2 linhas** (flex-wrap) e
  cada botão tem alvo ≥ 44 px; chip ativo com fundo sólido `pv-accent-solid`,
  transição 120 ms (padrão existente).

> Justificativa da ordem: documentos de maior volume/frequência primeiro
> (NF-e, NFC-e), depois transporte (CT-e, MDF-e). NFS-e fica em primeiro por
> ser o documento nativo do módulo e a aba default.

---

## 3. Colunas por tipo

Todas as tabelas seguem o padrão visual da tabela da Central NFS-e:
`overflow-hidden rounded-[var(--pv-radius)] border ... bg-[var(--pv-panel)]`,
cabeçalho `text-xs text-[var(--pv-muted)]`, linhas `pv-row-hover`,
scroll horizontal controlado em viewports estreitos.

### 3.1 NFS-e (existente — NÃO modificar)

`Número | Emitente | Competência | Direção | Situação | Origem | Chave | Ações`
(já implementado; mantido como está).

### 3.2 NF-e

`Data | Emitente | Chave 44 | Valor | Status Manifestação | Ações`

- **Data**: data de emissão (`dhEmi`), formato `DD/MM/AAAA` (pt-BR).
- **Emitente**: razão social + CNPJ mascarado (linha secundária, `text-xs muted`).
- **Chave 44**: fonte mono, exibir completa em tooltip e truncada
  (`12 primeiros…últimos 4`) na célula; copiar ao clicar (ícone `Copy`).
- **Valor**: `vNF` formatado BRL (`Intl.NumberFormat`).
- **Status Manifestação**: badge de manifestação do destinatário (ver §6).
- **Ações**: Visualizar (PDF/XML), XML, PDF, Manifestar, Remover do índice.

### 3.3 NFC-e

`Data | Emitente | Chave | Valor | Consumidor | Status`

- **Data**: `dhEmi`.
- **Emitente**: razão social (CNPJ mascarado em tooltip).
- **Chave**: 44 dígitos (mesmo padrão de cópia/truncamento).
- **Valor**: `vNF` BRL.
- **Consumidor**: CPF/CNPJ mascarado ou "Não identificado" (badge `outline`
  quando ausente); nome do consumidor quando informado.
- **Status**: situação da NFC-e (Autorizada/Cancelada/Denegada/Inutilizada).
- **Ações**: Visualizar, XML, PDF (DANFE NFC-e), Remover.

### 3.4 CT-e

`Data | Emitente | Chave | Remetente → Destinatário | Valor Frete | Status`

- **Data**: `dhEmi`.
- **Emitente**: transportadora (razão + CNPJ).
- **Chave**: 44 dígitos.
- **Remetente → Destinatário**: duas linhas compactas
  (`Remetente: …` / `Dest.: …`), com CNPJ mascarado; seta `→` entre elas.
- **Valor Frete**: `vTPrest` BRL.
- **Status**: situação do CT-e (Autorizado/Cancelado/Denegado).
- **Ações**: Visualizar, XML, PDF (DACTE), Remover.

### 3.5 MDF-e

`Data | Emitente | Chave | Veículo | Qtd CT-e | Status`

- **Data**: `dhEmi`.
- **Emitente**: transportadora (razão + CNPJ).
- **Chave**: 44 dígitos.
- **Veículo**: placa (principal) + RNTRC em linha secundária; quando múltiplos
  veículos, exibir `+N` com tooltip listando todos.
- **Qtd CT-e**: número de documentos vinculados (CT-e), inteiro; clicável
  abre o drawer com a lista de CT-e do manifesto.
- **Status**: situação do MDF-e (Aberto/Encerrado/Cancelado).
- **Ações**: Visualizar, XML, PDF (DAMDFE), Encerrar/Cancelar (quando aplicável),
  Remover.

---

## 4. Filtros por tipo

Cada aba tem sua própria barra de filtros **abaixo** da inner tab bar, no mesmo
padrão da barra da Central NFS-e (chips `button` com `aria-pressed` + inputs).
Os filtros são **locais à aba ativa** (estado não compartilhado entre abas).

### 4.1 Filtros comuns (todas as abas)

- **Período**: `Data inicial` / `Data final` (inputs `type="date"`), default =
  mês corrente; atalhos rápidos: "Este mês", "Últimos 30 dias", "Este ano".
- **Busca livre**: campo `Buscar` (chave, emitente, número) com debounce 300 ms.
- **Emitente**: select com empresas/emitentes distintos da aba (ou "Todos").
- **Valor**: `Mín.` / `Máx.` (inputs numéricos, BRL).
- **Ordenação**: Data (desc default), Valor, Emitente — toggle asc/desc.
- **Limpar filtros** (ghost button) visível quando algum filtro ativo.

### 4.2 NF-e (específicos)

- **Manifestação**: chips `Todas | Ciência | Confirmação | Desconhecimento | Não realizado`
  (multi-seleção permitida; default "Todas").
- **Situação da NF-e**: Autorizada / Cancelada / Denegada / Inutilizada.
- **Direção**: Emitida (saída) / Recebida (entrada) / Todas — reaproveita o
  padrão de direção da NFS-e quando a empresa aparece como emitente.

### 4.3 NFC-e (específicos)

- **Consumidor**: select `Identificado (CPF/CNPJ) | Não identificado | Todos`.
- **Situação**: Autorizada / Cancelada / Inutilizada.

### 4.4 CT-e (específicos)

- **Remetente/Destinatário**: busca por nome/CNPJ (input texto, debounce).
- **Situação**: Autorizado / Cancelado / Denegado.

### 4.5 MDF-e (específicos)

- **Veículo (placa)**: input texto (placa, normalizada uppercase).
- **Situação**: Aberto / Encerrado / Cancelado.
- **Qtd CT-e mínima**: input numérico.

### 4.6 Ações globais da Central (mantidas)

Barra superior (já existente) com: **Buscar no ADN** (por NSU, por tipo),
**Importar arquivo** (XML/PDF), **Exportar lote**. Para as novas abas, o botão
"Buscar no ADN" consulta o endpoint correspondente ao tipo ativo (NF-e/NFC-e/
CT-e/MDF-e) e arquiva no segmento de pasta próprio (`NF-e/`, `NFC-e/`,
`CT-e/`, `MDF-e/`) sob `DEPARTAMENTOS/FISCAL/`.

---

## 5. Estados vazios

Padrão `EmptyState` existente (ícone 6x6, título, descrição, ação). Cada aba
tem **dois** estados vazios contextuais (padrão NFS-e):

1. **Sem documentos do tipo** (coleção vazia):
   - Título: `Nenhuma {tipo} na central`
   - Descrição: orientação de busca/importação + caminho do acervo.
   - Ação: botões `Buscar no ADN` + `Importar arquivo`.
2. **Com documentos mas filtro sem resultado**:
   - Título: `Nenhuma {tipo} neste filtro`
   - Descrição: `Ajuste os filtros ou limpe-os para ver todas as {tipo}.`
   - Ação: `Limpar filtros`.

Textos por tipo:

| Tipo | Ícone | Título (vazio) | Descrição (vazio) |
|---|---|---|---|
| NF-e | `Package` | Nenhuma NF-e na central | Busque documentos fiscais no ADN Contribuintes por NSU (API oficial) ou importe XML/PDF. Cada NF-e é arquivada em `DEPARTAMENTOS/FISCAL/NF-e/`. |
| NFC-e | `ShoppingBag` | Nenhuma NFC-e na central | Busque NFC-e no ADN ou importe XML/PDF. Arquivadas em `DEPARTAMENTOS/FISCAL/NFC-e/`. |
| CT-e | `Truck` | Nenhum CT-e na central | Busque CT-e no ADN ou importe XML/PDF. Arquivadas em `DEPARTAMENTOS/FISCAL/CT-e/`. |
| MDF-e | `FileStack` | Nenhum MDF-e na central | Busque MDF-e no ADN ou importe XML/PDF. Arquivadas em `DEPARTAMENTOS/FISCAL/MDF-e/`. |

Filtro vazio: `Nenhuma {tipo} neste filtro` (ex.: "Nenhuma NF-e neste filtro").

---

## 6. Badge colors (status)

Usar o componente `Badge` existente com as variantes disponíveis
(`default`, `secondary`, `success`, `warning`, `danger`, `info`, `teal`, `outline`).
Badges **sempre com texto** (nunca só cor) — acessibilidade.

### 6.1 Status de situação (NFC-e / CT-e / MDF-e)

| Situação | Variante | Texto exibido |
|---|---|---|
| Autorizada / Aberto (MDF-e) | `success` | Autorizada / Aberto |
| Cancelada | `danger` | Cancelada |
| Denegada | `danger` | Denegada |
| Inutilizada | `secondary` | Inutilizada |
| Encerrado (MDF-e) | `info` | Encerrado |

### 6.2 Status de Manifestação (NF-e) — coluna "Status Manifestação"

| Manifestação | Variante | Texto |
|---|---|---|
| Não manifestada (pendente) | `warning` | Pendente |
| Ciência da Operação | `info` | Ciência |
| Confirmação da Operação | `success` | Confirmada |
| Desconhecimento da Operação | `danger` | Desconhecida |
| Operação não Realizada | `secondary` | Não realizada |
| Manifestação expirada/erro | `danger` | Erro |

### 6.3 Badges auxiliares

- **Origem**: `SEFIN (API)` → `outline` (texto "SEFIN (API)"); `Importado` →
  `outline` (texto "Importado"). (Padrão NFS-e.)
- **PDF origem** (tooltip, não badge): oficial vs auxiliar.
- **Consumidor identificado** (NFC-e): `teal` com texto "Identificado";
  ausente → `outline` "Não identificado".
- **Direção** (quando aplicável): mesmo padrão NFS-e
  (entrada `success` "Entrada (tomada)", saída `warning` "Saída (emitida)",
  indefinida `secondary` "Indefinida").

---

## 7. Drawer/modal de detalhe

Reaproveitar o padrão `Dialog` existente (Radix) com `DialogContent`:

- Abertura: clique na linha ou no botão "Visualizar"/"Detalhes".
- Tamanho: `max-w-4xl` (desktop) / `w-[calc(100vw-2rem)]` (mobile),
  `max-h-[90vh]`, scroll interno (`pv-scroll`).
- Estrutura:
  1. `DialogHeader` com `DialogTitle` = `{Número/Chave curta} · {Tipo} · {Status}`.
  2. `DialogDescription` com aviso de acervo canônico + origem (oficial/auxiliar)
     + truncamento de prévia (>10 MB).
  3. Corpo em **duas colunas** (lg) / empilhado (mobile):
     - **Esquerda**: prévia do documento (PDF via `iframe` src object URL, ou
       XML em `<pre>` mono, como em `visualizarColeta`). Altura `h-[60vh]`.
     - **Direita**: painel de metadados (`dl`/`dt`/`dd`, padrão Versões de perfil):
       - Chave de acesso (44) com botão copiar.
       - Emitente (nome + CNPJ).
       - Destinatário/Tomador (quando aplicável).
       - Data de emissão, competência.
       - Valor total (BRL) e, por tipo: valor do frete (CT-e), Qtd CT-e (MDF-e),
         consumidor (NFC-e), manifestação (NF-e).
       - Situação + badge.
       - Origem (SEFIN (API)/Importado), NSU (quando via ADN).
       - Caminho canônico (`relativePath`) com tooltip.
  4. `DialogFooter`: ações `XML`, `PDF`, `Manifestar` (NF-e), `Remover do índice`,
     `Fechar` (secondary).
- Para NF-e, o botão **Manifestar** abre um sub-dialog (ConfirmDialog ou Dialog
  com select) para escolher o tipo de manifestação (Ciência / Confirmação /
  Desconhecimento / Não realizado) + justificativa opcional; após sucesso,
  `toast.success` e atualização otimista do badge.
- Para MDF-e, botão **Encerrar/Cancelar** abre `ConfirmDialog` com confirmação
  e motivo.
- Fechar: `onOpenChange` limpa estado de preview (`setPreview…(null)`),
  revoga object URL (`URL.revokeObjectURL`), padrão existente.
- Sempre mostrar `aria-label` nos botões de ação com nome do arquivo
  (`title` com `relativePath`).

---

## 8. Lazy loading rules

- **Por aba**: dados de cada tipo são buscados **somente quando a aba é ativada**
  (query hook com `enabled: activeSubview === tipo`). NFS-e continua usando os
  hooks existentes (`useNfseColetas`) sem alteração.
- **Cache**: manter em cache (React Query) por `clientId + tipo + filtros` com
  `staleTime` de 60 s; revalidar ao focar a janela; invalidar após
  importação/busca no ADN/remoção.
- **Skeleton**: enquanto carrega, renderizar `ScreenSkeleton variant="table"`
  (padrão do painel) no lugar da tabela; não bloquear a troca de abas.
- **Prefetch leve**: ao hover (desktop) sobre o botão da aba, prefetch dos
  primeiros 25 registros (opcional, desativado em mobile/reduced-motion).
- **Virtualização**: listas > 200 linhas usam virtual scroll (`pv-scroll` +
  windowing) para manter 60 fps; caso contrário, renderização normal.
- **Preview sob demanda**: PDF/XML só são lidos (`explorer.read`) quando o
  usuário clica em Visualizar; bytes em base64 não ficam em cache global.
- **Imagens/ícones**: lucide tree-shaken, sem novas dependências.

---

## 9. Permission gating

- **Visualização** (listar/visualizar/download): qualquer usuário com acesso ao
  cliente (role `viewer` ou superior) e cliente com módulo fiscal habilitado.
- **Importar arquivo / Buscar no ADN**: role `operator` ou superior; requer
  certificado A1 vinculado ao cliente para busca real (modo simulado exibe
  `toast.warning`, padrão existente).
- **Manifestar (NF-e)**: role `operator` ou superior + certificado A1; ação
  desabilitada (com tooltip "Requer certificado A1") quando ausente.
- **Encerrar/Cancelar (MDF-e, CT-e)**: role `admin` ou superior.
- **Remover do índice**: role `operator` ou superior; arquivos canônicos
  preservados (padrão existente).
- **Emissor (janela exclusiva)**: abas internas da Central ficam visíveis
  (leitura + ações permitidas pelo role); ações de emissão (Reemitir) seguem
  nas abas próprias (Saídas), não na Central.
- **Gating de módulo**: se o cliente não tem o tipo habilitado (ex.: não é
  transportadora → CT-e/MDF-e), a aba aparece desabilitada com tooltip
  "Módulo não habilitado para este cliente" e badge `outline` "Indisponível";
  não esconder a aba (descobribilidade).
- Permissões checadas no renderer via hook existente (ex.: `useIsEmitter`/
  role context) e reforçadas no main process (IPC).

---

## 10. Paginação

- **Padrão**: paginação **server-side** por cursor (`nextCursor`) com
  `pageSize` default **25** (select: 25 / 50 / 100).
- Controles no rodapé da tabela: `Anterior`, indicador `Página X de Y`,
  `Próxima`, select de tamanho; alvos ≥ 44 px.
- **Contagem total** exibida no cabeçalho da aba (`N documento(s)`), igual ao
  padrão de contagens dinâmicas da NFS-e (`Todas (N)`).
- Filtros alteram a query e **resetam para a página 1**.
- **Scroll infinito** como alternativa opcional em mobile (390 px): botão
  "Carregar mais" em vez de paginação numerada; decisão final na implementação
  conforme usabilidade.
- Ordenação estável por `data desc, id` para evitar saltos entre páginas.

---

## 11. Acessibilidade

- Abas internas: `role="tablist"`, `role="tab"`, `aria-selected`, foco visível,
  navegação por teclado (←/→, Home/End), alvos ≥ 44 px (padrão existente).
- Tabela: `caption` descritivo por tipo (`"NF-e coletadas — {cliente}"`),
  `scope="col"` nos `th`.
- Badges sempre com texto.
- Botões de ação com `aria-label` incluindo nome do arquivo; `title` com
  `relativePath`.
- `prefers-reduced-motion`: desliga transições de chip/aba e animações de pulso.
- Estados vazios anunciados via `role="status"` (live region) quando a lista
  muda após filtro.

---

## 12. Critérios de aceite

- [ ] Aba NFS-e ("Central de notas") permanece inalterada (colunas, filtros,
      badges, ações).
- [ ] Inner tab bar exibe NFS-e | NF-e | NFC-e | CT-e | MDF-e na ordem
      proposta, com deep-link via `subview`.
- [ ] Cada aba renderiza sua tabela com as colunas especificadas (§3).
- [ ] Filtros comuns + específicos por tipo funcionam com contagens dinâmicas.
- [ ] Estados vazios contextuais (sem documentos vs. filtro vazio) por tipo.
- [ ] Badge colors conforme §6 (situação + manifestação).
- [ ] Drawer de detalhe com preview PDF/XML e metadados; ações XML/PDF/
      Manifestar/Encerrar conforme tipo.
- [ ] Lazy loading: dados buscados apenas na aba ativa; skeleton durante carga.
- [ ] Permission gating aplicado (visualizar/importar/manifestar/remover).
- [ ] Paginação server-side com pageSize 25/50/100 e reset ao filtrar.
- [ ] Sem `pageerror` nos viewports 1440/1024/768/390; tabelas com scroll
      horizontal controlado.
- [ ] Nenhuma nova dependência; reaproveita tokens `pv-*`, `EmptyState`,
      `Dialog`, `toast`, `Badge`, `Button`.

---

## 13. N/A justificados

- `art-bible`, `map-systems`, `asset-spec` (projeto não é jogo): N/A.
- `design-system` (DESIGN.md completo) já existe na raiz; apenas atualizar a
  seção de notas se necessário.
- Backend/schema (novas tabelas/queries para NF-e etc.) fora do escopo deste
  spec de UX; a ser definido em ADR/épico próprio.
