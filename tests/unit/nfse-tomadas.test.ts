import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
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
// Chave NFS-e nacional: 50 posições alfanuméricas (nunca normalizar com \D).
const CHAVE_OK = '23044002204839345000194000000000152612700001234567'

/** NFS-e nacional mínima que o DANFSe (NT 008) consegue renderizar. */
function nfseCompleta(chave: string): string {
  return `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><DPS><infDPS><tpAmb>2</tpAmb><dhEmi>2026-11-01T10:00:00-03:00</dhEmi><dCompet>2026-11-01</dCompet><prest><CNPJ>99888777000166</CNPJ></prest><toma><CNPJ>${CNPJ_CLIENTE}</CNPJ></toma><serv><cServ><cTribNac>010101</cTribNac><xDescServ>Servico teste</xDescServ></cServ></serv><valores><vServPrest><vServ>10.00</vServ></vServPrest></valores></infDPS></DPS><nNFSe>15</nNFSe></infNFSe></NFSe>`
}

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
    expect(entrada).toContain('ENTRADA')
    expect(saida).toContain('SAIDA')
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
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-simulada-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Teste', document: CNPJ_CLIENTE })
      const out = await buscarTomadas(db, deps(root), { clientId: cli.id, competencia: '2026-11' })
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
      const xml = nfseCompleta(CHAVE_OK)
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
      expect(row?.xmlRelativePath).toContain('ENTRADA')
      expect(row?.pdfRelativePath).toContain('ENTRADA')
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
      const xml = nfseCompleta(CHAVE_OK)
      const created = await importarArquivo(db, deps(root), {
        clientId: cli.id,
        fileName: 'nota-tomada.xml',
        bytes: Buffer.from(xml, 'utf8'),
      })
      expect(created.situacao).toBe('coletada')
      expect(created.xmlRelativePath).toContain('ENTRADA')
      // Fecha o par: PDF auxiliar mesmo quando só o XML foi importado.
      expect(created.pdfRelativePath).toContain('ENTRADA')
    } finally {
      close()
    }
  })
})

describe('Contadores da aba NFS-e (Central)', () => {
  it('agrega por direção no acervo inteiro e por empresa', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const a = createClient(db, { type: 'PJ', name: 'Empresa A', document: CNPJ_CLIENTE })
      const b = createClient(db, { type: 'PJ', name: 'Empresa B', document: '12345678000195' })
      coletasRepo.upsert(db, { clientId: a.id, chaveAcesso: 'A-1', direcao: 'entrada' })
      coletasRepo.upsert(db, { clientId: a.id, chaveAcesso: 'A-2', direcao: 'saida' })
      coletasRepo.upsert(db, { clientId: b.id, chaveAcesso: 'B-1', direcao: 'indefinida' })

      expect(coletasRepo.countByDirecao(db)).toEqual({
        todas: 3,
        entrada: 1,
        saida: 1,
        indefinida: 1,
      })
      expect(coletasRepo.countByDirecao(db, a.id)).toEqual({
        todas: 2,
        entrada: 1,
        saida: 1,
        indefinida: 0,
      })
      expect(coletasRepo.countByDirecao(db, 'all').todas).toBe(3)
    } finally {
      close()
    }
  })
})
