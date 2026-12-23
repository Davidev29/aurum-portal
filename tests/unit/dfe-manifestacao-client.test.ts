import { describe, expect, it } from 'vitest'
import { enviarManifestacao } from '../../electron/main/dfe/dfe-manifestacao-client'

/**
 * B2: a resposta da manifestação é lida com teto em bytes (stream), nunca
 * `res.text()` sem limite.
 */

const CNPJ = '11222333000181'
const CHAVE = '35261211222333000181550010000005011000000100'

describe('manifestação DF-e — limites de resposta', () => {
  it('lê a resposta pelo stream com teto, sem chamar res.text()', async () => {
    const corpo =
      '<retEnvEvento><retEvento><infEvento><cStat>135</cStat><xMotivo>Evento registrado e vinculado</xMotivo></infEvento></retEvento></retEnvEvento>'
    const fakeRes = {
      ok: true,
      status: 200,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(corpo))
          controller.close()
        },
      }),
      text: () => {
        throw new Error('res.text() sem teto foi usado')
      },
      arrayBuffer: () => {
        throw new Error('res.arrayBuffer() sem teto foi usado')
      },
    } as unknown as Response
    const fetchImpl = (async () => fakeRes) as unknown as typeof fetch
    const res = await enviarManifestacao(
      'https://exemplo',
      { cnpj: CNPJ, chaveAcesso: CHAVE, tpEvento: '210210' },
      fetchImpl,
    )
    expect(res.cStat).toBe('135')
  })
})
