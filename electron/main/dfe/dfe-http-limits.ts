import { gunzipSync } from 'node:zlib'

/**
 * Limites de bytes para tudo que entra por HTTP e para descompressão no DF-e.
 *
 * Respostas de SEFAZ/portal são lidas em streaming com teto: um servidor
 * comprometido (ou uma resposta corrompida) não pode esgotar a memória do
 * processo principal. O teto por XML é o mesmo do armazenamento (50 MB); o
 * envelope SOAP e páginas HTML do portal ganham folga.
 */
export const DFE_MAX_XML_BYTES = 50 * 1024 * 1024
export const DFE_MAX_HTTP_BYTES = 128 * 1024 * 1024
export const DFE_MAX_PORTAL_BYTES = 32 * 1024 * 1024
/**
 * Teto AGREGADO de conteúdo descomprimido por resposta de distribuição. Um
 * docZip tem teto próprio (50 MB), mas uma resposta com vários docZips poderia
 * inflar sem limite somado; este é o orçamento total da resposta.
 */
export const DFE_MAX_INFLATE_AGREGADO_BYTES = DFE_MAX_HTTP_BYTES

export class DfeResponseTooLargeError extends Error {
  constructor(public readonly limite: number) {
    super(`resposta excede o limite de ${limite} bytes`)
    this.name = 'DfeResponseTooLargeError'
  }
}

type RespostaComCorpo = {
  body?: ReadableStream<Uint8Array> | null
  arrayBuffer?: () => Promise<ArrayBuffer>
  text?: () => Promise<string>
}

/**
 * Lê o corpo da resposta respeitando um teto em bytes.
 *
 * Prefere o stream (nunca acumula além do teto + um chunk); fakes de teste sem
 * `body` caem para `arrayBuffer()`/`text()` com a conferência do teto depois.
 */
export async function readResponseBytes(res: RespostaComCorpo, maxBytes: number): Promise<Buffer> {
  const body = res.body
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader()
    const chunks: Buffer[] = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new DfeResponseTooLargeError(maxBytes)
        }
        chunks.push(Buffer.from(value))
      }
    } finally {
      try {
        reader.releaseLock()
      } catch {
        /* leitor já liberado */
      }
    }
    return Buffer.concat(chunks)
  }
  if (typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length > maxBytes) throw new DfeResponseTooLargeError(maxBytes)
    return buf
  }
  if (typeof res.text === 'function') {
    const texto = await res.text()
    const buf = Buffer.from(texto, 'utf8')
    if (buf.length > maxBytes) throw new DfeResponseTooLargeError(maxBytes)
    return buf
  }
  return Buffer.alloc(0)
}

export async function readResponseText(res: RespostaComCorpo, maxBytes: number): Promise<string> {
  return (await readResponseBytes(res, maxBytes)).toString('utf8')
}

/**
 * gunzip com teto de saída. Sem `maxOutputLength` um gzip bomb de poucos KB
 * expande para gigabytes e derruba o processo.
 */
export function gunzipComLimite(data: Buffer, maxBytes: number): Buffer {
  return gunzipSync(data, { maxOutputLength: maxBytes })
}
