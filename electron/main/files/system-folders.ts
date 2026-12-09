/**
 * Diretórios internos criados diretamente na raiz escolhida pelo usuário.
 * Eles permanecem na mesma raiz, mas não fazem parte da árvore visível nem
 * dos fluxos de organização/importação de documentos.
 */
export const SYSTEM_ROOT_DIRS = new Set(['staging', '.quarantine', '.robot-templates', 'dfe-inbox'])

export function isSystemRootPath(relativePath: string): boolean {
  const firstSegment = relativePath.split(/[\\/]/, 1)[0] ?? ''
  return SYSTEM_ROOT_DIRS.has(firstSegment.toLowerCase())
}

/**
 * Raízes de armazenamento interno: as pastas de sistema da raiz visível mais
 * `dfe`, onde o storage fiscal grava os XMLs recebidos (ver dfe-storage.ts).
 */
const INTERNAL_STORAGE_ROOT_DIRS = new Set([...SYSTEM_ROOT_DIRS, 'dfe'])

/**
 * Pastas internas que podem aparecer em QUALQUER nível da árvore: a
 * quarentena e os templates de robô são aninhados dentro de pastas de cliente
 * (ex.: `cliente-a\.quarantine\doc.pdf`), então o filtro por primeiro segmento
 * sozinho não os pegaria.
 */
const NESTED_INTERNAL_DIRS = new Set(['.quarantine', '.robot-templates'])

/**
 * Pastas de storage que o watcher nunca deve tratar como documentos recebidos.
 * O storage interno (staging, quarentena, templates de robô, inbox e arquivo
 * fiscal do DFe) é escrito pelo próprio app: enfileirá-lo como documento
 * geraria um ciclo de realimentação (job de extração, auditoria e eventos ao
 * renderer) e faria o chokidar observar milhares de arquivos internos.
 * As raízes de storage são filtradas pelo PRIMEIRO SEGMENTO do caminho,
 * case-insensitive: um arquivo como `dfe-relatorio.xml` na raiz continua
 * sendo um documento comum. Já `.quarantine`/`.robot-templates` são
 * ignorados em qualquer segmento (regra antiga mantida).
 */
export function isInternalStoragePath(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]/)
  const firstSegment = segments[0] ?? ''
  if (INTERNAL_STORAGE_ROOT_DIRS.has(firstSegment.toLowerCase())) return true
  return segments.some((segment) => NESTED_INTERNAL_DIRS.has(segment.toLowerCase()))
}
