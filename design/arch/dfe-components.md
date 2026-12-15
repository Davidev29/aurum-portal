# Architecture: DF-e tabs (NFe / NFCe / CTe / MDFe)

> **Documento histórico.** Registra a proposta de 6 de dezembro de 2026. As abas DF-e
> existem hoje em `src/components/dfe/`, dentro da Central em `/central-notas-fiscais`;
> caminhos e modelos deste documento não são os atuais. Consulte
> [Módulo DF-e](../../knowledge/modulo-dfe.md) para o presente.

**Status:** Proposed (frontend-only, no implementation yet)
**Data:** 06/dez/2026
**Contexto:** `src/app/nfse/painel/page.tsx` (tab bar existente)
**Escopo:** componentes de aba para documentos fiscais eletrônicos (DF-e) distintos da NFS-e.
**Garantia:** nenhum arquivo/comportamento de NFS-e é alterado. Todas as adições abaixo são
aditivas e usam namespace próprio (`dfe` / `['dfe']`).

---

## 1. Objetivo

Adicionar abas de consulta para NFe, NFCe, CTe e MDFe no painel da empresa, reaproveitando
o padrão visual/tabela inline já usado por `notas` e `coletas`, sem tocar na lógica de NFS-e
(emissão, coleta, dashboard, perfis, tomadores, configurações).

Cada aba é um componente autônomo que:

- possui **estado próprio** de filtros e paginação;
- só busca dados quando está **ativa** (lazy loading);
- renderiza uma tabela inline (ou o componente compartilhado `DfeDocumentsTable`);
- não altera caches/chaves de NFS-e.

---

## 2. Layout de arquivos (novos)

```
src/
  components/nfse/
    aba-nfe.tsx                # Aba NFe (modelo 55)
    aba-nfce.tsx               # Aba NFCe (modelo 65)
    aba-cte.tsx                # Aba CTe (modelo 57)
    aba-mdfe.tsx               # Aba MDFe (modelo 58)
    dfe-documents-table.tsx    # Tabela compartilhada (apresentacional)
  lib/
    dfe-types.ts               # Tipos compartilhados de DF-e
  lib/nfse-queries.ts         # + hooks DF-e (aditivo)
  lib/nfse-api.ts             # + wrappers DF-e (aditivo)
electron/preload/index.ts      # + namespace dfe (aditivo)
shared/contracts.ts           # + canais dfe:* (aditivo)
```

> `src/app/nfse/painel/page.tsx` recebe apenas novos slots de renderização e novas
> entradas de tab; nenhuma branch de NFS-e existente é modificada.

---

## 3. Tipos compartilhados (`src/lib/dfe-types.ts`)

```ts
export type DfeDocumentKind = 'nfe' | 'nfce' | 'cte' | 'mdfe'

export interface DfeDocument {
  id: string
  kind: DfeDocumentKind
  numero: string | null
  serie: string | null
  chaveAcesso: string
  dataEmissao: string | null
  emitenteNome: string | null
  emitenteDocumento: string | null
  destinatarioNome: string | null
  destinatarioDocumento: string | null
  valorTotalCentavos: number | null
  situacao: string | null
  direcao?: 'entrada' | 'saida' | 'indefinida'
  xmlRelativePath: string | null
  pdfRelativePath: string | null
  createdAt: string
}

export interface DfeFilterState {
  search: string
  dataInicio: string | null
  dataFim: string | null
  situacao: string | null
  direcao: 'todas' | 'entrada' | 'saida'
  emitente: string | null
}

export interface DfeListParams {
  clientId: string
  kind: DfeDocumentKind
  page: number            // 1-based
  pageSize: number        // 10 | 25 | 50
  sort: { field: string; direction: 'asc' | 'desc' }
  filters: DfeFilterState
}

export interface DfeListResult {
  items: DfeDocument[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface DfeDocumentsListInput extends DfeListParams {}
```

---

## 4. Componentes de aba

### 4.1 Props comuns

Todas as abas compartilham a mesma interface:

```ts
export interface AbaDfeProps {
  clientId: string
  isActive: boolean
  emitterMode?: boolean
}
```

Assinatura:

```ts
export default function AbaNfe(props: AbaDfeProps): JSX.Element
export default function AbaNfce(props: AbaDfeProps): JSX.Element
export default function AbaCte(props: AbaDfeProps): JSX.Element
export default function AbaMdfe(props: AbaDfeProps): JSX.Element
```

### 4.2 Estado de cada aba (ownership local)

Cada aba é dona do seu próprio estado; nada é levantado para `page.tsx`:

| Estado | Tipo | Dono |
|---|---|---|
| `filters` | `DfeFilterState` | aba |
| `page` | `number` | aba |
| `pageSize` | `10 \| 25 \| 50` | aba |
| `sort` | `{ field; direction }` | aba |
| `preview` | `DfeDocument \| null` | aba |
| `previewData` | `{ mime; bytesBase64; truncated; name } \| null` | aba |
| `isSyncing` | `boolean` | aba (mutation local) |

Regras:

- Mudança de filtro reseta `page = 1`.
- Mudança de `pageSize` reseta `page = 1`.
- Estado é descartado ao desmontar (aba inativa). Se for desejável persistir,
  usar `searchParams`/`localStorage` **dentro da aba**, sem tocar em `page.tsx`.
- A aba não escreve no estado global do painel.

### 4.3 Lazy loading

- `page.tsx` renderiza a aba apenas quando `tab === '<id>'`.
- Cada aba chama o hook de listagem com `enabled: isActive && Boolean(clientId)`.
- Código-split via `React.lazy`/`next/dynamic` para não aumentar o bundle inicial:

```ts
const AbaNfe = dynamic(() => import('@/components/nfse/aba-nfe'), { ssr: false })
```

- Nenhum fetch ocorre enquanto `isActive === false`.
- `keepPreviousData` mantém a última página visível durante refetch (sem flicker).
- Prefetch em hover é **opcional** e desligado por padrão (para respeitar o lazy).

### 4.4 Responsabilidades internas de cada aba

1. Montar barra de filtros (search, período, situação, direção, emitente).
2. Chamar `useDfeDocuments(clientId, kind, params, isActive)`.
3. Renderizar `DfeDocumentsTable` (ou tabela inline equivalente).
4. Tratar preview/download de XML/PDF (reusando `filesApi().explorer`).
5. Exibir estados vazios contextuais:
   - sem documentos: "Nenhum documento ...";
   - com documentos mas filtro vazio: "Nenhum documento ... neste filtro".
6. Exibir paginação (Anterior/Próxima + contagem total).

### 4.5 Diferenças por tipo (colunas)

| Aba | Colunas extras sugeridas |
|---|---|
| NFe | Número, Série, Emitente, Destinatário, Data, Valor, Situação, Chave, Ações |
| NFCe | Número, Série, Emitente, Data, Valor, Situação, Chave, Ações |
| CTe | Número, Série, Emitente, Tomador, Data, Valor, Situação, Chave, Ações |
| MDFe | Número, Série, Emitente, Data, Situação, Chave, Ações |

A tabela compartilhada recebe `showDestinatario`, `showTomador`, etc. via props
booleanas; colunas comuns (Número, Data, Valor, Situação, Chave, Ações) são fixas.

---

## 5. Tabela compartilhada (`dfe-documents-table.tsx`)

Componente apresentacional, sem estado de dados:

```ts
export interface DfeDocumentsTableProps {
  kind: DfeDocumentKind
  rows: DfeDocument[]
  isLoading: boolean
  isError?: boolean
  errorMessage?: string
  onRetry?: () => void
  onPreview: (row: DfeDocument) => void
  onDownloadXml: (row: DfeDocument) => void
  onDownloadPdf: (row: DfeDocument) => void
  onRemove?: (row: DfeDocument) => void
  showDestinatario?: boolean
  showTomador?: boolean
  hasFilters?: boolean
  emptyTitle?: string
  emptyDescription?: string
}
```

Regras:

- Reusa tokens existentes (`pv-panel`, `pv-border`, `pv-row-hover`, etc.).
- Mantém densidade de tabela compacta (padrão inline atual).
- Botões de ação com `aria-label` incluindo o número/chave do documento.
- Scroll horizontal controlado em viewports pequenos (sem quebrar layout).
- Estados: loading (skeleton), error (retry), empty (contextual via `hasFilters`).

> Alternativa aceitável: cada aba pode manter tabela 100% inline (como `notas`/`coletas`
> hoje) e importar apenas os tipos. A tabela compartilhada é recomendada a partir da
> segunda aba implementada para evitar duplicação.

---

## 6. Hooks de query (`src/lib/nfse-queries.ts`, aditivo)

### 6.1 Chaves

```ts
export const dfeQueryKeys = {
  all: ['dfe'] as const,
  documents: (clientId: string, kind: DfeDocumentKind, params: unknown) =>
    ['dfe', 'documents', clientId, kind, params ?? {}] as const,
  document: (id: string) => ['dfe', 'document', id] as const,
}
```

> Chaves `['dfe']` são **separadas** de `['nfse']`: invalidação de DF-e não
> invalida caches de NFS-e e vice-versa.

### 6.2 Hooks de leitura

```ts
export function useDfeDocuments(
  clientId: string | null,
  kind: DfeDocumentKind,
  params: Omit<DfeListParams, 'clientId' | 'kind'>,
  enabled: boolean,
): ReturnType<typeof useQuery<DfeListResult>>

export function useDfeDocument(id: string | null): ReturnType<typeof useQuery<DfeDocument>>
```

Comportamento:

- `enabled: Boolean(clientId && enabled)`.
- `staleTime: PANEL_STALE` (30s), `gcTime: GC_LONG`, `placeholderData: keepPreviousData`.
- `queryFn` delega a `nfseApi`-wrapper `dfeDocumentsList`.

Conveniência por tipo (opcional, melhora DX):

```ts
export const useDfeNfeDocuments  = (clientId, params, enabled) => useDfeDocuments(clientId, 'nfe',  params, enabled)
export const useDfeNfceDocuments = (clientId, params, enabled) => useDfeDocuments(clientId, 'nfce', params, enabled)
export const useDfeCteDocuments  = (clientId, params, enabled) => useDfeDocuments(clientId, 'cte',  params, enabled)
export const useDfeMdfeDocuments = (clientId, params, enabled) => useDfeDocuments(clientId, 'mdfe', params, enabled)
```

### 6.3 Mutations

```ts
export function useDfeSync()        // dispara sincronização/importação por tipo
export function useDfeRemove()       // remove do índice (arquivos canônicos preservados)
```

- `onSuccess`: invalida `['dfe', 'documents', clientId, kind]` (e opcionalmente `['dfe']`).
- **Não** chama `invalidateNfse`.

---

## 7. Wrappers de API (`src/lib/nfse-api.ts`, aditivo)

Adicionar helper separado (não altera `nfseApi()`):

```ts
export function dfeApi() {
  const api = aurumBitPortal()
  if (!api.dfe) throw new Error('Modulo DF-e indisponivel no preload')
  return api.dfe
}

export const dfeDocumentsList = (input: DfeDocumentsListInput) =>
  dfeApi().documents.list(input)

export const dfeDocumentGet = (id: string) =>
  dfeApi().documents.get(id)

export const dfeDocumentsSync = (input: {
  clientId: string
  kind: DfeDocumentKind
  competencia?: string
  periodoInicio?: string
  periodoFim?: string
  nsu?: number
  certificateId?: string
  ambiente?: 'homologacao' | 'producao'
}) => dfeApi().documents.sync(input)
```

---

## 8. Preload (`electron/preload/index.ts`, aditivo)

Adicionar namespace `dfe` (irmão de `nfse`, não dentro dele):

```ts
dfe: {
  documents: {
    list: (input) => call('dfe:documents:list', input),
    get: (id) => call('dfe:documents:get', { id }),
    sync: (input) => call('dfe:documents:sync', input),
  },
},
```

Eventos opcionais (se sync for assíncrono):

```ts
onDfeChanged: (callback) => subscribe('dfe:changed', callback),
onDfeProgress: (callback) => subscribe('dfe:progress', callback),
```

---

## 9. Contratos e IPC (`shared/contracts.ts`, aditivo)

### 9.1 Canais

```ts
dfe: {
  documents: {
    list: 'dfe:documents:list',
    get: 'dfe:documents:get',
    sync: 'dfe:documents:sync',
  },
}
```

### 9.2 Interface `AurumBitPortalApi`

Adicionar (irmã de `nfse`):

```ts
dfe: {
  documents: {
    list: (input: DfeDocumentsListInput) => Promise<DfeListResult>
    get: (id: string) => Promise<DfeDocument>
    sync: (input: DfeSyncInput) => Promise<DfeSyncResult>
  }
}
```

### 9.3 IPC handlers (main)

A serem implementados no main (fora do escopo deste doc de frontend) sob os canais
`dfe:documents:list`, `dfe:documents:get`, `dfe:documents:sync`. A UI apenas consome.

Download de XML/PDF reusa o canal existente `files:explorer:download`/`read`
(já exposto via `filesApi().explorer`), sem novo canal.

---

## 10. Integração em `src/app/nfse/painel/page.tsx` (aditiva)

1. Adicionar entradas de tab (apenas novas, sem alterar as existentes):

```ts
const TABS = [
  // ... existentes inalterados ...
  { id: 'nfe',  label: 'NFe' },
  { id: 'nfce', label: 'NFCe' },
  { id: 'cte',  label: 'CTe' },
  { id: 'mdfe', label: 'MDFe' },
] as const
```

2. Carregar abas com lazy loading:

```ts
const AbaNfe  = dynamic(() => import('@/components/nfse/aba-nfe'),  { ssr: false })
const AbaNfce = dynamic(() => import('@/components/nfse/aba-nfce'), { ssr: false })
const AbaCte  = dynamic(() => import('@/components/nfse/aba-cte'),  { ssr: false })
const AbaMdfe = dynamic(() => import('@/components/nfse/aba-mdfe'), { ssr: false })
```

3. Renderizar slots (novos, ao lado dos existentes):

```tsx
{tab === 'nfe'  ? <AbaNfe  clientId={clientId} isActive={tab === 'nfe'}  emitterMode={emitter} /> : null}
{tab === 'nfce' ? <AbaNfce clientId={clientId} isActive={tab === 'nfce'} emitterMode={emitter} /> : null}
{tab === 'cte'  ? <AbaCte  clientId={clientId} isActive={tab === 'cte'}  emitterMode={emitter} /> : null}
{tab === 'mdfe' ? <AbaMdfe clientId={clientId} isActive={tab === 'mdfe'} emitterMode={emitter} /> : null}
```

4. Nenhuma branch existente de NFS-e (`overview`, `notas`, `coletas`, `perfis`,
   `tomadores`, `relatorios`, `configuracoes`) é modificada.

---

## 11. Regras de cache e invalidação

- Leituras usam `enabled` lazy; nunca buscam em aba inativa.
- Mutações DF-e invalidam apenas `['dfe', ...]`.
- `invalidateNfse` não é chamado por fluxos DF-e.
- `gcTime` longo permite voltar à aba sem refetch imediato (dentro do stale).
- Download/preview não invalida lista.

---

## 12. Acessibilidade e performance

- Tab buttons com `role="tab"`, `aria-selected`.
- Tabela com `caption` descritivo por tipo.
- Botões de ação com `aria-label` + `title` com caminho relativo.
- Paginação com `aria-live="polite"` no contador.
- Evitar re-render global: estado local na aba; tabela memoizada (`React.memo`)
  quando props forem estáveis.
- Virtualização não necessária para páginas de 10–50 linhas.

---

## 13. Critérios de aceite

- [ ] Abas NFe/NFCe/CTe/MDFe aparecem no painel sem quebrar abas NFS-e existentes.
- [ ] Nenhuma requisição DF-e ocorre com a aba inativa.
- [ ] Cada aba mantém filtros/paginação próprios ao alternar abas.
- [ ] Tabela exibe loading, empty (sem dados) e empty (filtro sem resultado).
- [ ] XML/PDF de um documento DF-e podem ser visualizados/baixados.
- [ ] Caches `['nfse']` permanecem inalterados após operações DF-e (verificado em testes).
- [ ] Sem `pageerror` nos viewports 1440/1024/768/390.

---

## 14. Fora de escopo (este documento)

- Implementação de handlers main/IPC para `dfe:documents:*`.
- Geração/validação de XML DF-e (NFe/NFCe/CTe/MDFe).
- Sincronização real com SEFAZ/ADN.
- Alterações em `src/components/nfse/*` existentes de NFS-e.

---

## 15. N/A justificados

- `art-bible`, `map-systems`, `asset-spec`: projeto não é jogo.
- `design-system`: tokens existentes reutilizados; nenhuma nova dependência.
- `localization`: textos em pt-BR fixos, sem i18n neste módulo.
