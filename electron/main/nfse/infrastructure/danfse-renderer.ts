import { AppError } from '../../errors'
import { classificarDocumentoNfseXml } from '../domain/documento-nfse'

// Vendored: gera o DANFSe v2.0 idêntico ao portal nacional (NT 008/2026).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const danfseNacional = require('./danfse-nacional') as {
  gerarDanfse: (xml: unknown, opts?: Record<string, unknown>) => Promise<Buffer>
}

/**
 * DANFSe do padrão nacional (NT 008) a partir do XML da NFS-e.
 *
 * Fail-closed: NÃO existe fallback que desenhe o XML cru como se fosse DANFSe.
 * Evento/DPS/XML ilegível lança erro e o chamador decide (nunca arquiva uma
 * prévia falsa no acervo).
 */
export async function renderDanfsePdf(input: Record<string, unknown>): Promise<Buffer> {
  const xml = typeof input.xml === 'string' ? input.xml : ''
  const documento = classificarDocumentoNfseXml(xml)
  if (documento.tipo !== 'nfse') {
    throw new AppError(
      'VALIDATION',
      `XML não é uma NFS-e (${documento.raiz || documento.tipo}): DANFSe não se aplica.`,
    )
  }
  const note = (input.note ?? {}) as Record<string, unknown>
  const situacaoRaw = String(note.situacao ?? '').toLowerCase()
  const situacao =
    situacaoRaw === 'cancelada' || situacaoRaw === 'canceled'
      ? 'cancelada'
      : situacaoRaw === 'substituida' || situacaoRaw === 'substituted'
        ? 'substituida'
        : 'normal'

  try {
    return await danfseNacional.gerarDanfse(xml, { situacao })
  } catch (err) {
    throw new AppError(
      'VALIDATION',
      `XML de NFS-e não pôde ser renderizado no DANFSe (NT 008): ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }
}
