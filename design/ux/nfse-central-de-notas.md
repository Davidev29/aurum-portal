# UX Spec: Central de notas (NFS-e)

> **Documento histórico.** Registra a proposta de 6 de dezembro de 2026. A Central de notas
> fiscais hoje é rota de primeiro nível (`/central-notas-fiscais`) e a gestão de coletas
> fica em `/nfse/coletas`. Consulte
> [Padrão atual do módulo NFS-e](../../docs/NFSE_PADRAO_ATUAL.md) para o presente.

**Status:** Proposta de reorganização (avaliação do Time de Design)
**Data:** 06/dez/2026
**Complementa:** `design/ux/nfse-empresas-dashboard.md`, `docs/NFSE_TOMADAS_ENTRADAS_SAIDAS.md`

## 1. Contexto e problema

A coleta de documentos fiscais do módulo NFS-e não busca apenas "notas tomadas":
o ADN Contribuintes distribui **todos** os documentos em que a empresa aparece
como emitente, tomador ou intermediário. O sistema já classifica cada documento
como **entrada** (tomada), **saída** (emitida) ou **indefinida**, e arquiva o
par XML+PDF em pastas separadas (`Entradas/` e `Saidas/`).

O rótulo antigo "Entradas (tomadas)" escondia essa realidade e dava a
impressão de que a tela tratava apenas de notas de entrada. O menu deve ser
renomeado para **Central de notas**, tornando explícito que é o ponto único de
consulta, filtro e visualização de todos os documentos fiscais coletados, com
diferenciação clara de direção.

## 2. Avaliação do Time de Design

### 2.1 Especialista UX (ux-design)

- **Problema de informação:** o filtro atual (Todas / Entradas / Saídas) existe,
  mas o rótulo da aba/menu ("Entradas (tomadas)") contradiz o filtro "Saídas".
  O usuário não entende por que uma aba de "Entradas" lista saídas.
- **Ação:** renomear aba/menu para "Central de notas"; manter os três filtros
  como chips de segmentação; destacar a contagem em cada filtro.
- **Estados vazios:** diferenciar "nenhuma nota coletada" de "nenhuma nota no
  filtro atual" (mensagem contextual).
- **Visualização:** manter tabela com coluna "Direção" (badge com cor + texto),
  coluna "Origem" (SEFIN (API) / Importado) e ações Visualizar / XML / PDF /
  Remover. Adicionar resumo no topo: totais por direção.

### 2.2 Auditor de UX Spec (ux-review)

- **Veredito:** APPROVED com ajustes (renomeação + estados vazios contextuais).
- **Acessibilidade:** filtros como `button` com `aria-pressed`; tabela com
  `caption` descritivo; badges sempre com texto; alvos ≥ 44 px.

### 2.3 Design Engineer (design-taste-frontend)

- Reaproveitar tokens existentes (`pv-panel`, `pv-border`, `pv-accent-solid`).
- Nenhuma nova dependência; manter densidade atual (tabela compacta).
- Micro-interação: chip de filtro ativo com fundo sólido; transição 120 ms.

### 2.4 Auditor de Interface (web-design-guidelines)

- Achados: nenhum crítico. Médio: garantir `aria-label` nos botões de ação
  (XML/PDF) com o nome do arquivo; baixo: tooltip do caminho canônico.
- Correção: manter `title` com o `relativePath` (já implementado).

### 2.5 QA de Browser (playwright-cli)

- Viewports 1440/1024/768/390: tabela com scroll horizontal controlado;
  filtros empilham em 390 px.
- Console limpo (sem `pageerror`).

## 3. Visualização projetada

### 3.1 Menu lateral (emissor)

- Item único: **Central de notas** (ícone `Inbox`), substituindo "Entradas
  (tomadas)".
- "Saídas (emitidas)" permanece como aba separada para notas emitidas pelo
  próprio sistema (com Reemitir), evitando misturar ações de emissão com a
  consulta de documentos coletados.

### 3.2 Tela "Central de notas"

```
┌──────────────────────────────────────────────────────────────────────┐
│ Central de notas · documentos fiscais coletados (ADN/importação)     │
│ [Todas (N)] [Entradas (E)] [Saídas (S)]            NSU [____] Buscar│
│ Importar   Visualizar                                                │
├──────────────────────────────────────────────────────────────────────┤
│ Número │ Emitente │ Competência │ Direção │ Situação │ Origem │ Chave │ Ações │
│  …     │  …       │  11/2026    │ Entrada │ coletada │ API    │ …     │ Ver/XML/PDF/Remover │
└──────────────────────────────────────────────────────────────────────┘
Resumo: E entradas · S saídas · I indefinidas
Acervo: Saídas em …/Saidas · Entradas em …/Entradas
```

- **Filtros** (chips): Todas (N), Entradas (E), Saídas (S). Contagens dinâmicas.
- **Coluna Direção**: badge colorido com texto ("Entrada (tomada)",
  "Saída (emitida)", "Indefinida").
- **Coluna Origem**: "SEFIN (API)" ou "Importado".
- **Ações**: Visualizar (abre prévia PDF/XML), XML, PDF, Remover do índice.
- **Estados vazios:**
  - Sem nenhuma nota: "Nenhuma nota na central" + CTAs Buscar no ADN / Importar.
  - Com notas mas filtro sem resultado: "Nenhuma nota {entrada|saída} neste filtro."

### 3.3 Resumo no painel (Visão geral)

- StatCard "Central de notas" com valor = total coletado e hint
  "E entrada(s) · S saída(s)".

## 4. Organização local (pastas)

O acervo canônico já separa por direção fiscal, com XML e PDF lado a lado:

```
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\ENTRADA\NFS-E N° <numero>.pdf
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.xml
<Cliente>\DEPARTAMENTOS\FISCAL\NFS-e\<AAAA>\<MM.AAAA>\SAIDA\NFS-E N° <numero>.pdf
```

- Disco usa `Saidas` (ASCII-safe); UI usa "Saídas".
- `buildNfseRelativePath({ ..., direcao })` escolhe o segmento; default `saidas`.
- `parseNfseDirecaoFromPath()` identifica a direção; `null` = layout legado
  (não movido automaticamente).
- Classificação (`direcao-policy.ts`) só afirma entrada/saída com evidência;
  senão `indefinida` (nunca inventa). Indefinidas vão para `Entradas`
  (lado conservador) mas ficam sinalizadas no banco.
- PDF oficial do ADN é tentado primeiro; na indisponibilidade, o DANFSe auxiliar
  (renderer NT 008) fecha o par e fica marcado `pdfOrigem = 'auxiliar'`.
- Nunca sobrescreve (`writeUniqueFile`, sufixo ` (2)` em colisão); `relativePath`
  + `sha256` persistidos; caminho absoluto não cruza IPC/auditoria.

## 5. Critérios de aceite

- [ ] Menu "Entradas (tomadas)" renomeado para "Central de notas".
- [ ] Filtros Todas / Entradas / Saídas funcionam com contagens dinâmicas.
- [ ] Coluna Direção exibe badge com texto (entrada/saída/indefinida).
- [ ] XML e PDF são arquivados em `Entradas/` ou `Saidas/` conforme classificação.
- [ ] PDF oficial preferido; auxiliar (NT 008) fecha o par quando necessário.
- [ ] Estados vazios contextuais (sem notas vs. filtro vazio).
- [ ] Sem `pageerror` nos viewports 1440/1024/768/390.

## 6. N/A justificados

- `art-bible`, `map-systems`, `asset-spec` (projeto não é jogo): N/A.
- `design-system` (DESIGN.md completo) já existe na raiz; apenas atualizar a
  seção de notas se necessário.
