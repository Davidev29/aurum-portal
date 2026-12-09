import { filesApi } from './files-api'

/**
 * Acesso aos arquivos do acervo canônico a partir do renderer.
 *
 * O único identificador que cruza o IPC é o `relativePath` canônico (nunca o
 * caminho absoluto). Estes helpers são neutros: servem à gestão de coletas
 * NFS-e e à Central de notas (somente leitura), sem conhecer regra de negócio.
 */

function explorerOrThrow() {
  const explorer = filesApi().explorer
  if (!explorer) throw new Error('Módulo de arquivos indisponível nesta janela.')
  return explorer
}

export interface ArquivoRelativoLido {
  name: string
  mime: string
  bytesBase64: string
  truncated: boolean
}

/** Lê um arquivo do acervo para prévia (sem escrever nada). */
export async function lerArquivoRelativo(relativePath: string): Promise<ArquivoRelativoLido> {
  const result = await explorerOrThrow().read({ relativePath })
  return {
    name: result.name,
    mime: result.mime,
    bytesBase64: result.bytesBase64,
    truncated: result.truncated,
  }
}

/** Baixa um arquivo do acervo via diálogo nativo do Electron. */
export async function baixarArquivoRelativo(
  relativePath: string,
): Promise<{ name: string; mime: string }> {
  const result = await explorerOrThrow().download({ relativePath })
  const bytes = Uint8Array.from(atob(result.bytesBase64), (ch) => ch.charCodeAt(0))
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: result.mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = result.name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
  return { name: result.name, mime: result.mime }
}
