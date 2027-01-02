import { gzipSync } from 'node:zlib'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import {
  createPfxCertificate,
  getCertificateRow,
  listCertificatesForClient,
  upgradePfxCertificate,
} from '../../electron/main/db/repositories/certificates'
import { classificarDirecao } from '../../electron/main/nfse/domain/direcao-policy'
import { buscarTomadas } from '../../electron/main/nfse/application/tomadas-service'
import { createGateway } from '../../electron/main/nfse/infrastructure/sefin-adapter'

describe('Coleta de NFS-e de entrada via ADN Contribuintes', () => {
  it('busca /contribuintes/DFe/{NSU} e converte o XML gzipado do lote', async () => {
    const chave = '12345678901234567890123456789012345678901234567890'
    const xml = `<NFSe><infNFSe><chNFSe>${chave}</chNFSe><dhEmi>2026-11-03T10:00:00-03:00</dhEmi><xNome>Prestadora</xNome><CNPJ>99988877766655</CNPJ><vServ>100.00</vServ><nNFSe>42</nNFSe></infNFSe></NFSe>`
    let urlChamada = ''
    const gateway = createGateway('homologacao', async (url, init) => {
      urlChamada = String(url)
      expect(init?.method).toBe('GET')
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            StatusProcessamento: 'DOCUMENTOS_LOCALIZADOS',
            UltimoNSU: 7,
            MaiorNSU: 7,
            LoteDFe: [
              {
                NSU: 7,
                ChaveAcesso: chave,
                ArquivoXml: gzipSync(Buffer.from(xml, 'utf8')).toString('base64'),
              },
            ],
          }),
      } as unknown as Response
    })
    const out = await gateway.consultarTomadas({ tomadorDocumento: '11222333000181', nsu: 0 })
    expect(urlChamada).toContain('/contribuintes/DFe/0?')
    expect(urlChamada).toContain('cnpjConsulta=11222333000181')
    expect(out.tomadas).toHaveLength(1)
    expect(out.tomadas[0]?.chaveAcesso).toBe(chave)
    expect(out.tomadas[0]?.competencia).toBe('2026-11')
    expect(out.tomadas[0]?.valorCentavos).toBe(10000)
    expect(Buffer.from(out.tomadas[0]?.xmlBase64 ?? '', 'base64').toString('utf8')).toContain(
      '<chNFSe>',
    )
  })

  it('percorre páginas por NSU até esgotar o lote', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-nsu-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Tomadora NSU',
        document: '11222333000181',
      })
      const chaves = ['1'.repeat(50), '2'.repeat(50)]
      const gatewayFactory = () => ({
        consultarTomadas: async (filtro: { nsu?: number | string }) => {
          const pagina = Number(filtro.nsu ?? 0)
          if (pagina >= 2) return { status: 200, tomadas: [], raw: { simulado: false } }
          return {
            status: 200,
            tomadas: [
              {
                chaveAcesso: chaves[pagina]!,
                numero: String(pagina + 1),
                competencia: '2026-11',
                xmlBase64: Buffer.from(
                  '<NFSe><infNFSe><vServ>10</vServ></infNFSe></NFSe>',
                  'utf8',
                ).toString('base64'),
              },
            ],
            raw: { simulado: false, ultimoNSU: pagina + 1 },
          }
        },
      })
      const out = await buscarTomadas(
        db,
        {
          getSettings: () => ({ nfseModuleEnabled: true, filesRoot: { path: root } }) as never,
          isVaultUnlocked: () => true,
          audit: () => undefined,
          gatewayFactory,
        },
        { clientId: client.id, nsu: 0, limite: 10 },
      )
      expect(out.encontradas).toBe(2)
      expect(out.novas).toBe(2)
      expect(out.tomadas).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('resolve o certificado e o ambiente automaticamente com as flags ligadas', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-cert-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Tomadora Produção',
        document: '11222333000181',
      })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-pfx',
          clientId: client.id,
          label: 'A1 com PFX',
          holderName: 'Tomadora Produção',
          documentType: 'CNPJ',
          subjectDn: 'CNPJ=11222333000181',
          issuerDn: 'ICP-Brasil',
          serialHex: '01',
          thumbprintSha1: 'cc'.repeat(20),
          thumbprintSha256: 'dd'.repeat(32),
          validFrom: now,
          validTo: new Date(Date.now() + 86400000).toISOString(),
          source: 'pfx',
          pfxEnc: 'pfx-cifrado',
          pfxPasswordEnc: 'senha-cifrada',
          installed: false,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      let ambienteVisto = ''
      const gatewayFactory = (ambiente: string) => {
        ambienteVisto = ambiente
        return {
          consultarTomadas: async () => ({ status: 200, tomadas: [], raw: { simulado: false } }),
        }
      }
      const out = await buscarTomadas(
        db,
        {
          getSettings: () =>
            ({
              nfseModuleEnabled: true,
              nfseRealTransportEnabled: true,
              nfseProductionEnabled: true,
              filesRoot: { path: root },
            }) as never,
          isVaultUnlocked: () => true,
          audit: () => undefined,
          vault: { openPfx: () => Buffer.from('pfx'), openPfxPassword: () => 'senha' },
          gatewayFactory,
        },
        { clientId: client.id },
      )
      expect(ambienteVisto).toBe('producao')
      expect(out.ambiente).toBe('producao')
      expect(out.certificateId).toBe('cert-pfx')
      expect(out.certificateLabel).toBe('A1 com PFX')
      expect(out.simulado).toBe(false)
    } finally {
      close()
    }
  })

  it('falha com mensagem clara quando transporte real está ligado sem PFX', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-sem-pfx-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Tomadora Sem PFX',
        document: '11222333000181',
      })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-windows',
          clientId: client.id,
          label: 'A1 do Windows',
          holderName: 'Tomadora Sem PFX',
          documentType: 'CNPJ',
          subjectDn: 'CNPJ=11222333000181',
          issuerDn: 'ICP-Brasil',
          serialHex: '01',
          thumbprintSha1: 'ee'.repeat(20),
          thumbprintSha256: 'ff'.repeat(32),
          validFrom: now,
          validTo: new Date(Date.now() + 86400000).toISOString(),
          source: 'windows',
          installed: true,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      await expect(
        buscarTomadas(
          db,
          {
            getSettings: () =>
              ({
                nfseModuleEnabled: true,
                nfseRealTransportEnabled: true,
                nfseProductionEnabled: false,
                filesRoot: { path: root },
              }) as never,
            isVaultUnlocked: () => true,
            audit: () => undefined,
            vault: null,
          },
          { clientId: client.id },
        ),
      ).rejects.toThrow(/PFX/)
    } finally {
      close()
    }
  })

  it('produção sem material mTLS falha fechado (nunca simula) mesmo com certificateId explícito', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-mtls-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Tomadora Sem Material',
        document: '11222333000181',
      })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-windows-only',
          clientId: client.id,
          label: 'A1 do Windows',
          holderName: 'Tomadora Sem Material',
          documentType: 'CNPJ',
          subjectDn: 'CNPJ=11222333000181',
          issuerDn: 'ICP-Brasil',
          serialHex: '02',
          thumbprintSha1: 'ab'.repeat(20),
          thumbprintSha256: 'cd'.repeat(32),
          validFrom: now,
          validTo: new Date(Date.now() + 86400000).toISOString(),
          source: 'windows',
          installed: true,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      await expect(
        buscarTomadas(
          db,
          {
            getSettings: () =>
              ({
                nfseModuleEnabled: true,
                nfseRealTransportEnabled: true,
                nfseProductionEnabled: true,
                filesRoot: { path: root },
              }) as never,
            isVaultUnlocked: () => true,
            audit: () => undefined,
            vault: null,
          },
          { clientId: client.id, certificateId: 'cert-windows-only' },
        ),
      ).rejects.toThrow(/material mTLS/)
    } finally {
      close()
    }
  })
})

describe('Reimportação de PFX duplicado', () => {
  const THUMB = 'A1'.repeat(32)
  const parsed = {
    holderName: 'SIGMA SERVICOS CONTABEIS LTDA',
    document: '11222333000181',
    documentType: 'CNPJ' as const,
    subjectDn: 'CNPJ=11222333000181',
    issuerDn: 'ICP-Brasil',
    serialHex: '01',
    thumbprintSha1: 'B2'.repeat(20),
    thumbprintSha256: THUMB,
    validFrom: '2026-01-01T00:00:00.000Z',
    validTo: '2027-01-01T00:00:00.000Z',
    isExpired: false,
    certificateCount: 1,
    hasPrivateKey: true,
  }
  const vault = {
    sealPfx: (id: string, _pfx: Buffer, password: string) => ({
      pfxEnc: `pfx-cifrado:${id}`,
      passwordEnc: `senha-cifrada:${password}`,
    }),
  } as never

  function certificadoSemPfx(db: ReturnType<typeof createDatabase>['db'], clientId: string) {
    const now = new Date().toISOString()
    db.insert(certificates)
      .values({
        id: 'cert-windows',
        clientId,
        label: 'SIGMA (Windows)',
        holderName: parsed.holderName,
        document: parsed.document,
        documentType: 'CNPJ',
        subjectDn: parsed.subjectDn,
        issuerDn: parsed.issuerDn,
        serialHex: parsed.serialHex,
        thumbprintSha1: parsed.thumbprintSha1,
        thumbprintSha256: THUMB,
        validFrom: parsed.validFrom,
        validTo: parsed.validTo,
        source: 'windows',
        installed: true,
        createdAt: now,
        updatedAt: now,
      })
      .run()
  }

  it('promove certificado existente sem PFX para source=pfx com material cifrado', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'SIGMA SERVICOS CONTABEIS LTDA',
        document: '11222333000181',
      })
      certificadoSemPfx(db, client.id)
      const { row } = upgradePfxCertificate(db, vault, getCertificateRow(db, 'cert-windows'), {
        parsed,
        pfx: Buffer.from('pfx'),
        password: 'senha',
        clientId: client.id,
        consent: true,
        install: false,
        installed: true,
      })
      expect(row.id).toBe('cert-windows')
      expect(row.source).toBe('pfx')
      expect(row.pfxEnc).toContain('pfx-cifrado')
      expect(row.pfxPasswordEnc).toContain('senha-cifrada')
      expect(listCertificatesForClient(db, client.id)[0]?.hasPfx).toBe(true)
    } finally {
      close()
    }
  })

  it('reimportar o mesmo thumbprint não lança CONFLICT e atualiza o material', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'SIGMA SERVICOS CONTABEIS LTDA',
        document: '11222333000181',
      })
      certificadoSemPfx(db, client.id)
      const { row } = createPfxCertificate(db, vault, {
        parsed,
        pfx: Buffer.from('pfx'),
        password: 'senha',
        clientId: client.id,
        consent: true,
        install: false,
        installed: true,
      })
      expect(row.id).toBe('cert-windows')
      expect(row.pfxEnc).toBeTruthy()
    } finally {
      close()
    }
  })
})

describe('Direção fiscal das notas coletadas (ADN)', () => {
  const CLIENTE = '11222333000181'
  const OUTRO = '04252011000110'

  it('classifica como saída quando o cliente é o prestador no XML', () => {
    const xml = `<NFSe><infNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma></infNFSe></NFSe>`
    expect(
      classificarDirecao(CLIENTE, {
        emitenteDocumento: null,
        xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
      }),
    ).toBe('saida')
  })

  it('classifica como entrada quando o cliente é o tomador no XML', () => {
    const xml = `<NFSe><infNFSe><prest><CNPJ>${OUTRO}</CNPJ></prest><toma><CNPJ>${CLIENTE}</CNPJ></toma></infNFSe></NFSe>`
    expect(
      classificarDirecao(CLIENTE, {
        emitenteDocumento: null,
        xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
      }),
    ).toBe('entrada')
  })

  it('não inventa direção sem evidência', () => {
    expect(classificarDirecao(CLIENTE, { emitenteDocumento: null, xmlBase64: null })).toBe(
      'indefinida',
    )
  })

  it('arquiva entrada/saída em pastas distintas e gera o DANFSe local (API oficial descontinuada)', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-direcao-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, {
        type: 'PJ',
        name: 'Empresa Direção',
        document: CLIENTE,
      })
      const chaveEntrada = '1'.repeat(50)
      const chaveSaida = '2'.repeat(50)
      const xmlEntrada = `<NFSe><infNFSe><chNFSe>${chaveEntrada}</chNFSe><prest><CNPJ>${OUTRO}</CNPJ></prest><toma><CNPJ>${CLIENTE}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFSe>`
      const xmlSaida = `<NFSe><infNFSe><chNFSe>${chaveSaida}</chNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFSe>`
      const pdfOficial = Buffer.from('%PDF-1.4\nDANFSE OFICIAL ADN\n%%EOF')

      const gatewayFactory = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: chaveEntrada,
              numero: '101',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xmlEntrada, 'utf8').toString('base64'),
              pdfBase64: pdfOficial.toString('base64'),
            },
            {
              chaveAcesso: chaveSaida,
              numero: '202',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xmlSaida, 'utf8').toString('base64'),
              pdfBase64: pdfOficial.toString('base64'),
            },
          ],
          raw: { simulado: false },
        }),
        obterDocumento: async () => ({
          status: 200,
          bytesBase64: pdfOficial.toString('base64'),
          raw: null,
        }),
      })

      const out = await buscarTomadas(
        db,
        {
          getSettings: () => ({ nfseModuleEnabled: true, filesRoot: { path: root } }) as never,
          isVaultUnlocked: () => true,
          audit: () => undefined,
          vault: null,
          gatewayFactory,
        },
        { clientId: cliente.id, competencia: '2026-11' },
      )

      expect(out.direcoes).toEqual({ entrada: 1, saida: 1, indefinida: 0 })
      const entrada = out.tomadas.find((t) => t.chaveAcesso === chaveEntrada)
      const saida = out.tomadas.find((t) => t.chaveAcesso === chaveSaida)
      expect(entrada?.direcao).toBe('entrada')
      expect(saida?.direcao).toBe('saida')
      expect(entrada?.xmlRelativePath).toContain('ENTRADA')
      expect(saida?.xmlRelativePath).toContain('SAIDA')
      // NT SE/CGNFS-e 008/2026: sem API de DANFSe — PDF gerado localmente.
      expect(entrada?.pdfOrigem).toBe('auxiliar')
      expect(saida?.pdfOrigem).toBe('auxiliar')
    } finally {
      close()
    }
  })

  it('realoca nota já classificada como entrada quando a direção correta é saída', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-realocacao-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, {
        type: 'PJ',
        name: 'Empresa Realocação',
        document: CLIENTE,
      })
      const chave = '3'.repeat(50)
      const xml = `<NFSe><infNFSe><chNFSe>${chave}</chNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFSe>`
      const existente = coletasRepo.upsert(db, {
        clientId: cliente.id,
        chaveAcesso: chave,
        numero: '303',
        competencia: '2026-11',
        direcao: 'entrada',
        xmlRelativePath: `Empresa Realocação\\DEPARTAMENTOS\\FISCAL\\NFS-e\\2026\\11.2026\\ENTRADA\\NFS-E N° 303.xml`,
      })
      expect(existente.direcao).toBe('entrada')

      const gatewayFactory = () => ({
        consultarTomadas: async () => ({
          status: 200,
          tomadas: [
            {
              chaveAcesso: chave,
              numero: '303',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
            },
          ],
          raw: { simulado: false },
        }),
      })
      await buscarTomadas(
        db,
        {
          getSettings: () => ({ nfseModuleEnabled: true, filesRoot: { path: root } }) as never,
          isVaultUnlocked: () => true,
          audit: () => undefined,
          vault: null,
          gatewayFactory,
        },
        { clientId: cliente.id, competencia: '2026-11' },
      )
      const atualizado = coletasRepo.getByChave(db, cliente.id, chave)
      expect(atualizado?.direcao).toBe('saida')
      expect(atualizado?.xmlRelativePath).toContain('SAIDA')
    } finally {
      close()
    }
  })
})
