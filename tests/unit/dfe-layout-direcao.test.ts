import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDfeSubDir } from '../../electron/main/dfe/dfe-sync'
import { derivePdfRelativePath } from '../../electron/main/dfe/dfe-pdf-queue'
import { legacyDfePathWithoutDirecao } from '../../electron/main/dfe/dfe-worker-protocol'

const win = (p: string): string => path.win32.normalize(p)

/**
 * Guardrail do layout de arquivamento DF-e (padrão do dono, 2027-01-02):
 * EMPRESA\DEPARTAMENTOS\DEPARTAMENTO FISCAL\NOTAS FISCAIS\<MODELO>\<DIRECAO>\<XML|PDF>,
 * e o PDF irmão herda o mesmo segmento de direção.
 */
describe('layout DF-e por direção (ENTRADA/SAIDA)', () => {
  it('monta XML/PDF dentro da direção, na árvore de notas fiscais', () => {
    const xmlEntrada = buildDfeSubDir(
      'CLIENTE',
      '55',
      '2026-12-07T10:00:00-03:00',
      '123',
      'XML',
      'ENTRADA',
    )
    expect(win(xmlEntrada)).toBe(
      'CLIENTE\\DEPARTAMENTOS\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NF 55\\ENTRADA\\XML',
    )
    const pdfSaida = buildDfeSubDir(
      'CLIENTE',
      '55',
      '2026-12-07T10:00:00-03:00',
      '123',
      'PDF',
      'SAIDA',
    )
    expect(win(pdfSaida)).toBe(
      'CLIENTE\\DEPARTAMENTOS\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NF 55\\SAIDA\\PDF',
    )
  })

  it('mantém o rótulo de modelo por serviço', () => {
    expect(win(buildDfeSubDir('C', '57', '2026-01-02', '1', 'XML', 'ENTRADA'))).toContain(
      '\\CT-e 57\\',
    )
    expect(win(buildDfeSubDir('C', '58', '2026-01-02', '1', 'XML', 'SAIDA'))).toContain(
      '\\MDF-e 58\\',
    )
  })

  it('o PDF derivado do XML preserva a direção', () => {
    const xml =
      'CLIENTE\\DEPARTAMENTOS\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NF 55\\ENTRADA\\XML\\NF N°123.xml'
    expect(win(derivePdfRelativePath(xml))).toBe(
      'CLIENTE\\DEPARTAMENTOS\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NF 55\\ENTRADA\\PDF\\NF N°123.pdf',
    )
  })

  it('reconhece o layout anterior sem direção (migração)', () => {
    expect(legacyDfePathWithoutDirecao('C:\\raiz\\2026-12\\ENTRADA\\XML\\a.xml')).toBe(
      'C:\\raiz\\2026-12\\XML\\a.xml',
    )
    expect(legacyDfePathWithoutDirecao('C:\\raiz\\2026-12\\SAIDA\\PDF\\a.pdf')).toBe(
      'C:\\raiz\\2026-12\\PDF\\a.pdf',
    )
    expect(legacyDfePathWithoutDirecao('C:\\raiz\\2026-12\\XML\\a.xml')).toBeNull()
  })
})
