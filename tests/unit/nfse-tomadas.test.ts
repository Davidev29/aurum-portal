import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient, setNfseEmissionEnabled } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import {
  buildNfseRelativePath,
  parseNfseDirecaoFromPath,
} from '../../electron/main/nfse/infrastructure/canonical-file-store'
import {
  buscarTomadas,
  importarArquivo,
} from '../../electron/main/nfse/application/tomadas-service'

const CNPJ_CLIENTE = '11222333000181'
const CHAVE_OK = '12345678901234567890123456789012345678901234'

function deps(filesRoot?: string) {
  return {
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        filesRoot: filesRoot
          ? {
              path: filesRoot,
              canonicalPath: filesRoot,
              rootId: 'root-test',
              validatedAt: new Date().toISOString(),
            }
          : undefined,
      }) as never,
    isVaultUnlocked: () => true,
    audit: () => undefined,
  }
}

describe('NFS-e Entradas x Saídas — acervo separado', () => {
  it('gera caminhos distintos para entradas (tomadas) e saídas (emitidas)', () => {
    const entrada = buildNfseRelativePath({
      clientFolder: 'Empresa Demo',
      competencia: '2026-11',
      numero: 123,
      extension: 'xml',
      direcao: 'entradas',
    })
    const saida = buildNfseRelativePath({
      clientFolder: 'Empresa Demo',
      competencia: '2026-11',
      numero: 123,
      extension: 'xml',
      direcao: 'saidas',
    })
    expect(entrada).toContain('Entradas')
    expect(saida).toContain('Saidas')
    expect(entrada).not.toBe(saida)
    expect(parseNfseDirecaoFromPath(entrada)).toBe('entradas')
    expect(parseNfseDirecaoFromPath(saida)).toBe('saidas')
    // Legado (sem segmento de direção) continua legível.
    expect(
      parseNfseDirecaoFromPath(
        'Empresa\\DEPARTAMENTOS\\FISCAL\\NFS-e\\2026\\11.2026\\NFS-E N° 1.xml',
      ),
    ).toBeNull()
  })
})

describe('Bloco de tomadas — buscar + PDF/XML nas Entradas', () => {
  it('busca simulada não inventa nota fiscal (lista vazia + simulado)', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Teste', document: CNPJ_CLIENTE })
      setNfseEmissionEnabled(db, cli.id, true, 'piloto', 'aprovador-1')
      const out = await buscarTomadas(db, deps(), { clientId: cli.id, competencia: '2026-11' })
      expect(out.simulado).toBe(true)
      expect(out.encontradas).toBe(0)
      expect(out.novas).toBe(0)
      expect(coletasRepo.listByClient(db, cli.id)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('busca via API arquiva o par PDF+XML nas Entradas e diferencia origem=api', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-entradas-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora API', document: CNPJ_CLIENTE })
      setNfseEmissionEnabled(db, cli.id, true, 'piloto', 'aprovador-1')
      const xml = `<DPS><chave>${CHAVE_OK}</chave><dCompet>2026-11-01</dCompet></DPS>`
      const fakeGateway = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: CHAVE_OK,
              numero: '98765',
              competencia: '2026-11',
              emitenteNome: 'Prestador API',
              situacao: 'coletada',
              xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
              pdfBase64: null,
            },
          ],
          raw: { simulado: false },
        }),
      })
      const out = await buscarTomadas(
        db,
        { ...deps(root), gatewayFactory: fakeGateway },
        {
          clientId: cli.id,
          competencia: '2026-11',
        },
      )
      expect(out.simulado).toBe(false)
      expect(out.novas).toBe(1)
      const [row] = coletasRepo.listByClient(db, cli.id)
      expect(row?.origem).toBe('api')
      // Par disponível: XML do portal + PDF auxiliar gerado localmente.
      expect(row?.xmlRelativePath).toContain('Entradas')
      expect(row?.pdfRelativePath).toContain('Entradas')
      expect(row?.xmlRelativePath).toContain('11.2026')
    } finally {
      close()
    }
  })

  it('importação manual de XML gera o PDF auxiliar e arquiva tudo em Entradas', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-import-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Import', document: CNPJ_CLIENTE })
      setNfseEmissionEnabled(db, cli.id, true, 'piloto', 'aprovador-1')
      const xml = `<DPS><chave>${CHAVE_OK}</chave><dCompet>2026-11-01</dCompet></DPS>`
      const created = await importarArquivo(db, deps(root), {
        clientId: cli.id,
        fileName: 'nota-tomada.xml',
        bytes: Buffer.from(xml, 'utf8'),
      })
      expect(created.situacao).toBe('coletada')
      expect(created.xmlRelativePath).toContain('Entradas')
      // Fecha o par: PDF auxiliar mesmo quando só o XML foi importado.
      expect(created.pdfRelativePath).toContain('Entradas')
    } finally {
      close()
    }
  })
})
