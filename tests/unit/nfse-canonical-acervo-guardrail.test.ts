import { describe, expect, it } from 'vitest'
import {
  NFSE_DIRECAO_FOLDER,
  NFSE_DIRECAO_LABEL,
  buildNfseRelativePath,
  parseNfseDirecaoFromPath,
} from '../../electron/main/nfse/infrastructure/canonical-file-store'

describe('Guardrail — acervo canônico NFS-e (layout central de notas)', () => {
  it('NFSE_DIRECAO_FOLDER usa segmentos ASCII no final do caminho (ENTRADA/SAIDA)', () => {
    expect(NFSE_DIRECAO_FOLDER.entradas).toBe('ENTRADA')
    expect(NFSE_DIRECAO_FOLDER.saidas).toBe('SAIDA')
  })

  it('NFSE_DIRECAO_LABEL mantém rótulos acentuados para UI', () => {
    expect(NFSE_DIRECAO_LABEL.entradas).toBe('Entradas')
    expect(NFSE_DIRECAO_LABEL.saidas).toBe('Saídas')
  })

  it('buildNfseRelativePath gera NOTAS FISCAIS/NFS-e/<ENTRADA|SAIDA>/<AAAA>/<MM.AAAA>/', () => {
    const entrada = buildNfseRelativePath({
      clientFolder: 'Empresa X',
      competencia: '2026-11',
      numero: '123',
      extension: 'xml',
      direcao: 'entradas',
    })
    const saida = buildNfseRelativePath({
      clientFolder: 'Empresa X',
      competencia: '2026-11',
      numero: '123',
      extension: 'xml',
      direcao: 'saidas',
    })
    expect(entrada).toContain('DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NFS-e\\ENTRADA\\2026\\11.2026\\')
    expect(saida).toContain('DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NFS-e\\SAIDA\\2026\\11.2026\\')
    expect(entrada).not.toBe(saida)
  })

  it('buildNfseRelativePath default é saidas (compatibilidade legado)', () => {
    const p = buildNfseRelativePath({
      clientFolder: 'Empresa X',
      competencia: '2026-11',
      numero: '1',
      extension: 'pdf',
    })
    expect(p).toContain('\\SAIDA\\')
  })

  it('parseNfseDirecaoFromPath detecta novo layout (ENTRADA/SAIDA)', () => {
    expect(
      parseNfseDirecaoFromPath(
        'Empresa\\DEPARTAMENTOS\\FISCAL\\NFS-e\\2026\\11.2026\\ENTRADA\\NFS-E N° 1.xml',
      ),
    ).toBe('entradas')
    expect(
      parseNfseDirecaoFromPath(
        'Empresa\\DEPARTAMENTOS\\FISCAL\\NFS-e\\2026\\11.2026\\SAIDA\\NFS-E N° 1.xml',
      ),
    ).toBe('saidas')
  })

  it('parseNfseDirecaoFromPath mantém compatibilidade com layout legado (Entradas/Saidas)', () => {
    expect(parseNfseDirecaoFromPath('Empresa\\NFS-e\\Entradas\\2026\\11.2026\\x.xml')).toBe(
      'entradas',
    )
    expect(parseNfseDirecaoFromPath('Empresa\\NFS-e\\Saidas\\2026\\11.2026\\x.xml')).toBe('saidas')
  })

  it('parseNfseDirecaoFromPath retorna null quando não há segmento de direção', () => {
    expect(parseNfseDirecaoFromPath('Empresa\\NFS-e\\2026\\11.2026\\NFS-E N° 1.xml')).toBeNull()
    expect(parseNfseDirecaoFromPath(null)).toBeNull()
    expect(parseNfseDirecaoFromPath(undefined)).toBeNull()
  })
})
