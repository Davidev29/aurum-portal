import { mkdtempSync } from 'node:fs'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import * as nsuControlRepo from '../../electron/main/nfse/infrastructure/nfse-nsu-control'
import { recuperarArquivosFaltantes } from '../../electron/main/nfse/application/tomadas-service'
import { buildNfseRelativePath } from '../../electron/main/nfse/infrastructure/canonical-file-store'

const CNPJ_CLIENTE = '11222333000181'
const CHAVE_OK = '23044002204839345000194000000000152612700001234567'

function nfseCompleta(chave: string): string {
  return `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><DPS><infDPS><tpAmb>2</tpAmb><dhEmi>2026-11-01T10:00:00-03:00</dhEmi><dCompet>2026-11-01</dCompet><prest><CNPJ>99888777000166</CNPJ></prest><toma><CNPJ>${CNPJ_CLIENTE}</CNPJ></toma><serv><cServ><cTribNac>010101</cTribNac><xDescServ>Servico teste</xDescServ></cServ></serv><valores><vServPrest><vServ>10.00</vServ></vServPrest></valores></infDPS></DPS><nNFSe>15</nNFSe></infNFSe></NFSe>`
}

function deps(
  root?: string,
  gatewayFactory?: () => {
    consultarTomadas: (filtro: any) => Promise<any>
    obterDocumento?: (chave: string, formato: 'xml' | 'pdf') => Promise<any>
  },
) {
  return {
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        filesRoot: root
          ? {
              path: root,
              canonicalPath: root,
              rootId: 'root-test',
              validatedAt: new Date().toISOString(),
            }
          : undefined,
      }) as never,
    isVaultUnlocked: () => true,
    audit: () => undefined,
    ...(gatewayFactory ? { gatewayFactory } : {}),
  }
}

describe('Recuperação de arquivos NFS-e (sem mover cursor)', () => {
  it('falha explicitamente sem pasta de arquivos', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora', document: CNPJ_CLIENTE })
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      await expect(recuperarArquivosFaltantes(db, deps(), { clientId: cli.id })).rejects.toThrow(
        /Pasta de arquivos/,
      )
    } finally {
      close()
    }
  })

  it('recupera XML/PDF ausentes repaginando o ADN e preserva o cursor', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-recup-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Recup', document: CNPJ_CLIENTE })
      const cnpj = CNPJ_CLIENTE
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      nsuControlRepo.upsert(db, {
        clientId: cli.id,
        cnpjConsulta: cnpj,
        ambiente: 'homologacao',
        ultNsu: '7',
        lastSyncAt: '2026-12-01T00:00:00.000Z',
        lastError: null,
        backoffUntil: null,
        errorCount: 0,
      })
      const cursorAntes = nsuControlRepo.get(db, cli.id, cnpj, 'homologacao')

      const xml = nfseCompleta(CHAVE_OK)
      const gatewayFactory = () => ({
        consultarTomadas: async (filtro: { nsu?: number | string }) => {
          const nsu = Number(filtro.nsu ?? 0)
          if (nsu > 0) return { status: 200, tomadas: [], raw: { simulado: false, semDados: true } }
          return {
            status: 200,
            tomadas: [
              {
                chaveAcesso: CHAVE_OK,
                numero: '15',
                competencia: '2026-11',
                emitenteNome: 'Prestador API',
                situacao: 'coletada',
                xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
                pdfBase64: null,
              },
            ],
            raw: { simulado: false, ultimoNSU: 9 },
          }
        },
      })

      const audit = vi.fn()
      const out = await recuperarArquivosFaltantes(
        db,
        { ...deps(root, gatewayFactory), audit },
        { clientId: cli.id },
      )

      expect(out.pendentesIniciais).toBe(1)
      expect(out.xmlRecuperados).toBe(1)
      expect(out.pdfRecuperados).toBe(1)
      expect(out.restantes).toBe(0)
      expect(out.falhas).toBe(0)
      expect(out.simulado).toBe(false)

      const nota = coletasRepo.getByChave(db, cli.id, CHAVE_OK)
      expect(nota?.xmlRelativePath).toBeTruthy()
      expect(nota?.pdfRelativePath).toBeTruthy()
      expect(existsSync(path.join(root, nota!.xmlRelativePath!))).toBe(true)
      expect(existsSync(path.join(root, nota!.pdfRelativePath!))).toBe(true)
      expect(nota?.pdfOrigem).toBe('auxiliar')

      const cursorDepois = nsuControlRepo.get(db, cli.id, cnpj, 'homologacao')
      expect(cursorDepois?.ultNsu).toBe(cursorAntes?.ultNsu)
      expect(cursorDepois?.lastSyncAt).toBe(cursorAntes?.lastSyncAt)

      expect(audit).toHaveBeenCalledWith(
        'nfse.arquivos_recuperados',
        'client',
        cli.id,
        expect.objectContaining({ xmlRecuperados: 1, pdfRecuperados: 1 }),
      )
    } finally {
      close()
    }
  })

  it('recupera o PDF gerando o DANFSe local (API oficial do ADN descontinuada)', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-recup-oficial-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Oficial', document: CNPJ_CLIENTE })
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      const xml = nfseCompleta(CHAVE_OK)
      const pdfOficial = Buffer.from('%PDF-1.4\nOFICIAL\n%%EOF')
      const gatewayFactory = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: CHAVE_OK,
              numero: '15',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
              pdfBase64: null,
            },
          ],
          raw: { simulado: false, ultimoNSU: 9 },
        }),
        obterDocumento: async () => ({
          status: 200,
          bytesBase64: pdfOficial.toString('base64'),
          raw: null,
        }),
      })
      const out = await recuperarArquivosFaltantes(db, deps(root, gatewayFactory), {
        clientId: cli.id,
      })
      expect(out.pdfRecuperados).toBe(1)
      const nota = coletasRepo.getByChave(db, cli.id, CHAVE_OK)
      expect(nota?.pdfOrigem).toBe('auxiliar')
      expect(existsSync(path.join(root, nota!.pdfRelativePath!))).toBe(true)
    } finally {
      close()
    }
  })

  it('detecta arquivo ausente no disco mesmo com caminho preenchido', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-recup-disco-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Disco', document: CNPJ_CLIENTE })
      const relativoXml = buildNfseRelativePath({
        clientFolder: cli.name,
        competencia: '2026-11',
        numero: '15',
        extension: 'xml',
        direcao: 'entradas',
      })
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
        xmlRelativePath: relativoXml,
      })
      const xml = nfseCompleta(CHAVE_OK)
      const gatewayFactory = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: CHAVE_OK,
              numero: '15',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
              pdfBase64: null,
            },
          ],
          raw: { simulado: false, ultimoNSU: 9 },
        }),
      })
      const out = await recuperarArquivosFaltantes(db, deps(root, gatewayFactory), {
        clientId: cli.id,
      })
      expect(out.pendentesIniciais).toBe(1)
      expect(out.xmlRecuperados).toBe(1)
      const nota = coletasRepo.getByChave(db, cli.id, CHAVE_OK)
      expect(existsSync(path.join(root, nota!.xmlRelativePath!))).toBe(true)
    } finally {
      close()
    }
  })

  it('não chama o ADN quando não há pendências', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-recup-vazio-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Tomadora Vazia', document: CNPJ_CLIENTE })
      // Nota completa no disco.
      const relativoXml = buildNfseRelativePath({
        clientFolder: cli.name,
        competencia: '2026-11',
        numero: '15',
        extension: 'xml',
        direcao: 'entradas',
      })
      const relativoPdf = buildNfseRelativePath({
        clientFolder: cli.name,
        competencia: '2026-11',
        numero: '15',
        extension: 'pdf',
        direcao: 'entradas',
      })
      const { storeCanonicalFile } =
        await import('../../electron/main/nfse/infrastructure/canonical-file-store')
      await storeCanonicalFile(root, relativoXml, Buffer.from('<NFSe/>', 'utf8'))
      await storeCanonicalFile(root, relativoPdf, Buffer.from('%PDF-1.4', 'utf8'))
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
        xmlRelativePath: relativoXml,
        pdfRelativePath: relativoPdf,
      })

      const gatewayFactory = vi.fn(() => ({
        consultarTomadas: async () => ({ status: 200, tomadas: [], raw: { simulado: false } }),
      }))
      const out = await recuperarArquivosFaltantes(db, deps(root, gatewayFactory), {
        clientId: cli.id,
      })
      expect(out.pendentesIniciais).toBe(0)
      expect(out.restantes).toBe(0)
      expect(gatewayFactory).not.toHaveBeenCalled()
    } finally {
      close()
    }
  })

  it('não cria nota nova nem mexe em nota já completa quando o ADN a retorna', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-recup-completa-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, {
        type: 'PJ',
        name: 'Tomadora Completa',
        document: CNPJ_CLIENTE,
      })
      const chaveCompleta = '2'.repeat(50)
      const relativoXml = buildNfseRelativePath({
        clientFolder: cli.name,
        competencia: '2026-11',
        numero: '2',
        extension: 'xml',
        direcao: 'entradas',
      })
      const relativoPdf = buildNfseRelativePath({
        clientFolder: cli.name,
        competencia: '2026-11',
        numero: '2',
        extension: 'pdf',
        direcao: 'entradas',
      })
      const { storeCanonicalFile } =
        await import('../../electron/main/nfse/infrastructure/canonical-file-store')
      await storeCanonicalFile(root, relativoXml, Buffer.from('<NFSe/>', 'utf8'))
      await storeCanonicalFile(root, relativoPdf, Buffer.from('%PDF-1.4', 'utf8'))
      const completa = coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: chaveCompleta,
        numero: '2',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
        xmlRelativePath: relativoXml,
        pdfRelativePath: relativoPdf,
      })
      const antesUpdatedAt = completa.updatedAt

      // Nota-alvo (sem arquivo).
      coletasRepo.upsert(db, {
        clientId: cli.id,
        chaveAcesso: CHAVE_OK,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })

      const xml = nfseCompleta(CHAVE_OK)
      const gatewayFactory = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: CHAVE_OK,
              numero: '15',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
              pdfBase64: null,
            },
            {
              chaveAcesso: chaveCompleta,
              numero: '2',
              competencia: '2026-11',
              xmlBase64: Buffer.from('<NFSe/>', 'utf8').toString('base64'),
              pdfBase64: null,
            },
          ],
          raw: { simulado: false, ultimoNSU: 9 },
        }),
      })
      const out = await recuperarArquivosFaltantes(db, deps(root, gatewayFactory), {
        clientId: cli.id,
      })
      expect(out.pendentesIniciais).toBe(1)
      expect(out.xmlRecuperados).toBe(1)
      // Nota completa não foi tocada.
      const depois = coletasRepo.getByChave(db, cli.id, chaveCompleta)
      expect(depois?.updatedAt).toBe(antesUpdatedAt)
      expect(coletasRepo.listByClient(db, cli.id)).toHaveLength(2)
    } finally {
      close()
    }
  })
})
