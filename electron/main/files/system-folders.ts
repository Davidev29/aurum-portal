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

/** Pastas de storage que o watcher nunca deve tratar como documentos recebidos. */
export function isInternalStoragePath(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]/)
    .some((segment) => ['.quarantine', '.robot-templates'].includes(segment.toLowerCase()))
}
