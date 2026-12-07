import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  readStoredXml,
  saveRawXml,
  xmlContentMatchesChave,
} from '../../electron/main/dfe/dfe-storage'

const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261122334455000166570010000007891000007890'

function procXml(chave: string, marker: string): string {
  return `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${chave}"><ide><nNF>1234</nNF></ide><infAdic><infCpl>${marker}</infCpl></infAdic></infNFe></NFe></nfeProc>`
}

describe('DF-e storage — disponibilidade e colisão de nome estruturado', () => {
  it('xmlContentMatchesChave detecta arquivo de outra nota', () => {
    expect(xmlContentMatchesChave(procXml(CHAVE_A, 'A'), CHAVE_A)).toBe(true)
    expect(xmlContentMatchesChave(procXml(CHAVE_A, 'A'), CHAVE_B)).toBe(false)
    expect(xmlContentMatchesChave('<resNFe><vNF>1</vNF></resNFe>', CHAVE_A)).toBe(true)
  })

  it('mesmo nome NF estruturado não serve XML alheio nem perde a segunda nota', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-storage-colisao-'))
    const companyId = 'empresa1'
    const subDir = path.join(
      'CLIENTE ALPHA',
      'DEPARTAMENTOS',
      'FISCAL',
      'NF 55',
      '2026',
      '2026-12',
      'XML',
    )
    const fileName = 'NF N°1234.xml'

    const storedA = await saveRawXml(root, companyId, CHAVE_A, procXml(CHAVE_A, 'NOTA_A'), {
      subDir,
      fileName,
    })
    const storedB = await saveRawXml(root, companyId, CHAVE_B, procXml(CHAVE_B, 'NOTA_B'), {
      subDir,
      fileName,
    })

    // B foi desviado para o nome canônico pela chave (sem sobrescrever A)
    expect(storedB.relativePath).toContain(`${CHAVE_B}.xml`)
    expect(readFileSync(path.join(root, storedA.relativePath), 'utf8')).toContain('NOTA_A')
    expect(readFileSync(path.join(root, storedB.relativePath), 'utf8')).toContain('NOTA_B')

    // Leitura de B pelo caminho estruturado (que hoje aponta para A) encontra B
    const readB = await readStoredXml(root, companyId, CHAVE_B, storedA.relativePath)
    expect(readB).toContain('NOTA_B')

    // Leitura comum pelo caminho gravado continua íntegra
    const readA = await readStoredXml(root, companyId, CHAVE_A, storedA.relativePath)
    expect(readA).toContain('NOTA_A')
  })

  it('encontra XML estruturado mesmo com xmlPath nulo (legado)', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-storage-legado-'))
    const companyId = 'empresa2'
    const subDir = path.join(
      'CLIENTE BETA',
      'DEPARTAMENTOS',
      'FISCAL',
      'NF 55',
      '2026',
      '2026-12',
      'XML',
    )
    await saveRawXml(root, companyId, CHAVE_A, procXml(CHAVE_A, 'LEGADO_A'), {
      subDir,
      fileName: 'NF N°1234.xml',
    })
    const found = await readStoredXml(root, companyId, CHAVE_A, null)
    expect(found).toContain('LEGADO_A')
  })
})
