import { describe, expect, it } from 'vitest'
import { estimateEtaSeconds, nsuProgressPct } from '../../src/lib/dfe-sync-store'
import { buildDfeSubDir } from '../../electron/main/dfe/dfe-sync'
import { buildNfseRelativePath } from '../../electron/main/nfse/infrastructure/canonical-file-store'

describe('progresso real da coleta (NSU)', () => {
  it('porcentagem é o cursor de verdade, não heurística', () => {
    expect(nsuProgressPct('000000000000000', '000000000000050', '000000000000100')).toBe(50)
    expect(nsuProgressPct('000000000000100', '000000000000100', '000000000000100')).toBeNull()
    expect(nsuProgressPct(undefined, '1', '2')).toBeNull()
  })

  it('ETA vem da taxa observada e zera ao concluir', () => {
    // 50 NSU em 100 s → faltam 50 → ~100 s.
    expect(
      estimateEtaSeconds({
        startedAtMs: 0,
        nowMs: 100_000,
        startNsu: '0',
        ultNsu: '50',
        maxNsu: '100',
      }),
    ).toBe(100)
    expect(
      estimateEtaSeconds({
        startedAtMs: 0,
        nowMs: 100_000,
        startNsu: '0',
        ultNsu: '100',
        maxNsu: '100',
      }),
    ).toBe(0)
    // Sem avanço ainda não há taxa: ETA desconhecido, nunca inventado.
    expect(
      estimateEtaSeconds({
        startedAtMs: 0,
        nowMs: 100_000,
        startNsu: '0',
        ultNsu: '0',
        maxNsu: '100',
      }),
    ).toBeNull()
  })
})

describe('arquivamento no padrão do dono', () => {
  it('DF-e: EMPRESA\\DEPARTAMENTOS\\DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\MODELO\\DIRECAO\\TIPO', () => {
    const dir = buildDfeSubDir('Empresa X', '55', '2026-11-05', '123', 'XML', 'ENTRADA')
    expect(dir).toBe(
      'Empresa X\\\\DEPARTAMENTOS\\\\DEPARTAMENTO FISCAL\\\\NOTAS FISCAIS\\\\NF 55\\\\ENTRADA\\\\XML',
    )
  })

  it('NFS-e segue a mesma árvore, com ano/competência dentro da direção', () => {
    const rel = buildNfseRelativePath({
      clientFolder: 'Empresa X',
      competencia: '2026-11',
      numero: 77,
      extension: 'pdf',
      direcao: 'saidas',
    })
    expect(rel).toContain('DEPARTAMENTO FISCAL\\NOTAS FISCAIS\\NFS-e\\SAIDA')
    expect(rel).toContain('NFS-E N° 77.pdf')
  })
})
