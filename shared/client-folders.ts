/**
 * Arquitetura padrão de pastas semeada no diretório raiz do módulo Arquivos.
 *
 * Os nomes abaixo são segimentos reais no disco (sanitizados no Main) e rótulos
 * pt-BR exibidos ao operador. A razão social do cliente é o próprio `name` do
 * cadastro — é ele que a Brasil API preenche para PJ.
 */

export const CLIENT_FOLDER_NAMES = {
  armazenamento: 'ARMAZENAMENTO',
  departamentos: 'DEPARTAMENTOS',
  fiscal: 'FISCAL',
  contabil: 'CONTABIL',
  pessoal: 'PESSOAL',
  documentacaoEmpresa: 'DOCUMENTAÇÃO DA EMPRESA',
  contratosSociais: 'CONTRATOS SOCIAIS',
  documentacaoSocial: 'DOCUMENTAÇÃO SOCIAL',
  socios: 'sócios',
} as const

export interface ClientFolderNode {
  /** Caminho lógico estável (segmentos separados por '/'). */
  id: string
  /** Nome do segmento gravado no disco. */
  name: string
  /** Rótulo amigável exibido na árvore. */
  label: string
  children?: ClientFolderNode[]
}

/** Árvore canônica; a raiz é a pasta do cliente e não é gravada aqui. */
export const CLIENT_FOLDER_STRUCTURE: ClientFolderNode = {
  id: '',
  name: '',
  label: 'Pasta do cliente',
  children: [
    {
      id: CLIENT_FOLDER_NAMES.armazenamento,
      name: CLIENT_FOLDER_NAMES.armazenamento,
      label: CLIENT_FOLDER_NAMES.armazenamento,
    },
    {
      id: CLIENT_FOLDER_NAMES.departamentos,
      name: CLIENT_FOLDER_NAMES.departamentos,
      label: CLIENT_FOLDER_NAMES.departamentos,
      children: [
        {
          id: `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.fiscal}`,
          name: CLIENT_FOLDER_NAMES.fiscal,
          label: `${CLIENT_FOLDER_NAMES.departamentos} › ${CLIENT_FOLDER_NAMES.fiscal}`,
        },
        {
          id: `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.contabil}`,
          name: CLIENT_FOLDER_NAMES.contabil,
          label: `${CLIENT_FOLDER_NAMES.departamentos} › ${CLIENT_FOLDER_NAMES.contabil}`,
        },
        {
          id: `${CLIENT_FOLDER_NAMES.departamentos}/${CLIENT_FOLDER_NAMES.pessoal}`,
          name: CLIENT_FOLDER_NAMES.pessoal,
          label: `${CLIENT_FOLDER_NAMES.departamentos} › ${CLIENT_FOLDER_NAMES.pessoal}`,
        },
      ],
    },
    {
      id: CLIENT_FOLDER_NAMES.documentacaoEmpresa,
      name: CLIENT_FOLDER_NAMES.documentacaoEmpresa,
      label: CLIENT_FOLDER_NAMES.documentacaoEmpresa,
      children: [
        {
          id: `${CLIENT_FOLDER_NAMES.documentacaoEmpresa}/${CLIENT_FOLDER_NAMES.contratosSociais}`,
          name: CLIENT_FOLDER_NAMES.contratosSociais,
          label: `${CLIENT_FOLDER_NAMES.documentacaoEmpresa} › ${CLIENT_FOLDER_NAMES.contratosSociais}`,
        },
      ],
    },
    {
      id: CLIENT_FOLDER_NAMES.documentacaoSocial,
      name: CLIENT_FOLDER_NAMES.documentacaoSocial,
      label: CLIENT_FOLDER_NAMES.documentacaoSocial,
      children: [
        {
          id: `${CLIENT_FOLDER_NAMES.documentacaoSocial}/${CLIENT_FOLDER_NAMES.socios}`,
          name: CLIENT_FOLDER_NAMES.socios,
          label: `${CLIENT_FOLDER_NAMES.documentacaoSocial} › ${CLIENT_FOLDER_NAMES.socios}`,
        },
      ],
    },
  ],
}

/** Todos os nós (inclusive os pais) como segmentos relativos à pasta do cliente. */
export function clientFolderSegments(node: ClientFolderNode = CLIENT_FOLDER_STRUCTURE): string[][] {
  const result: string[][] = []
  const visit = (current: ClientFolderNode, parents: string[]): void => {
    if (current.name) {
      const segments = [...parents, current.name]
      result.push(segments)
      for (const child of current.children ?? []) visit(child, segments)
    } else {
      for (const child of current.children ?? []) visit(child, parents)
    }
  }
  visit(node, [])
  return result
}

/** Pastas onde o operador pode anexar documentos manualmente (nós sem filhos). */
export function clientAttachableNodes(
  node: ClientFolderNode = CLIENT_FOLDER_STRUCTURE,
): ClientFolderNode[] {
  const result: ClientFolderNode[] = []
  const visit = (current: ClientFolderNode): void => {
    if (!current.name) {
      for (const child of current.children ?? []) visit(child)
      return
    }
    if (!current.children?.length) result.push(current)
    for (const child of current.children ?? []) visit(child)
  }
  visit(node)
  return result
}

/** Cliente conferido na prévia de troca de diretório raiz. */
export interface RootPreviewClient {
  clientId: string
  clientName: string
  mappedFolder: string
  foundFolder: string | null
  status: 'match' | 'adopt' | 'missing' | 'collision'
  fileCount: number
  folderCount: number
}

export interface RootPreview {
  path: string
  canonicalPath: string | null
  valid: boolean
  reason?: string
  clients: RootPreviewClient[]
  collisions: Array<{ name: string; clientIds: string[] }>
  untracked: string[]
  totalFiles: number
}

/** Entrada real do disco no explorador — nunca contém caminho absoluto. */
export interface ExplorerEntry {
  name: string
  relativePath: string
  kind: 'dir' | 'file'
  sizeBytes: number | null
  /** ISO da última modificação; null quando indisponível. */
  modifiedAt: string | null
  /** Extensão minúscula sem ponto (pdf, txt, …); null para pastas. */
  extension: string | null
  fileId: string | null
  clientId: string | null
  status: string | null
  canCreateFolder: boolean
  canPaste: boolean
  canRename: boolean
  canDelete: boolean
}

/** Consulta do explorador: busca textual + filtro por tipo + ordenação. */
export interface ExplorerListQuery {
  dir: string
  query?: string
  kind?: 'all' | 'dir' | 'file'
  sortBy?: 'name' | 'size' | 'modified' | 'kind'
  sortOrder?: 'asc' | 'desc'
}

export type ClientFolderKind = 'default' | 'partner'

export interface ClientFolderInfo {
  /** Relativo à raiz dos arquivos, com '\' do Windows. */
  relativePath: string
  /** Relativo à pasta do cliente, com '\' do Windows. */
  relativeToClient: string
  label: string
  kind: ClientFolderKind
  /** Preenchido somente em pastas de sócio. */
  partnerId: string | null
}

export interface ClientFoldersView {
  clientId: string
  /** Pasta do cliente já sanitizada, relativa à raiz. */
  clientFolder: string
  folders: ClientFolderInfo[]
}

export interface ClientFoldersSeedReport {
  clients: number
  created: number
  alreadyPresent: number
  renamed: number
  skipped: number
}

/** Evento emitido pelo Main enquanto a arquitetura está sendo semeada. */
export interface ClientFoldersProgressEvent {
  phase: 'start' | 'client' | 'done' | 'error'
  clientId: string | null
  clientName: string | null
  /** Pasta do cliente já alocada, relativa à raiz. */
  clientFolder: string | null
  /** Índice (1-based) do cliente atual. */
  current: number
  total: number
  /** Pastas criadas para o cliente atual. */
  foldersCreated: number
  /** Total acumulado de pastas criadas. */
  created: number
  message?: string
}

/** Árvore de um cliente pronta para exibição no explorador. */
export interface ClientFoldersTreeItem extends ClientFoldersView {
  clientName: string
  status: 'active' | 'archived'
}

export const EMPTY_FOLDER_SEED_REPORT: ClientFoldersSeedReport = {
  clients: 0,
  created: 0,
  alreadyPresent: 0,
  renamed: 0,
  skipped: 0,
}
