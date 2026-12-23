import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  DfeResponseTooLargeError,
  gunzipComLimite,
  readResponseBytes,
  readResponseText,
} from '../../electron/main/dfe/dfe-http-limits'

/**
 * Tetos de bytes: leitura HTTP nunca acumula além do limite e inflate tem
 * `maxOutputLength` (gzip bomb não expande sem teto).
 */

describe('limites de HTTP/inflate do DF-e', () => {
  it('lê resposta dentro do teto (stream e fake sem body)', async () => {
    const viaStream = await readResponseText(new Response('conteudo'), 1024)
    expect(viaStream).toBe('conteudo')
    const fake = { text: async () => 'conteudo' }
    expect(await readResponseText(fake, 1024)).toBe('conteudo')
  })

  it('aborta resposta acima do teto sem bufferizar o excedente', async () => {
    await expect(readResponseBytes(new Response('x'.repeat(4096)), 128)).rejects.toBeInstanceOf(
      DfeResponseTooLargeError,
    )
    const fake = { text: async () => 'x'.repeat(4096) }
    await expect(readResponseBytes(fake, 128)).rejects.toBeInstanceOf(DfeResponseTooLargeError)
  })

  it('gunzip com teto recusa gzip bomb e aceita conteúdo pequeno', () => {
    const pequeno = gzipSync(Buffer.from('<xml/>'))
    expect(gunzipComLimite(pequeno, 1024).toString('utf8')).toBe('<xml/>')
    const bomb = gzipSync(Buffer.alloc(64 * 1024, 0x41))
    expect(() => gunzipComLimite(bomb, 1024)).toThrow()
  })
})
