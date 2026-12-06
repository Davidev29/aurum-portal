import { gzipSync } from 'node:zlib'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

import { createDatabase } from '../../electron/main/db/database'
import { certificates, clients as clientsTable } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import {
  createPfxCertificate,
  getCertificateRow,
  listCertificatesForClient,
  upgradePfxCertificate,
} from '../../electron/main/db/repositories/certificates'
import * as taxSettingsRepo from '../../electron/main/db/repositories/nfse-tax-settings'
import { registerNfseHandlers } from '../../electron/main/nfse/handlers'
import { classificarDirecao } from '../../electron/main/nfse/domain/direcao-policy'
import { buscarTomadas } from '../../electron/main/nfse/application/tomadas-service'
import { createGateway } from '../../electron/main/nfse/infrastructure/sefin-adapter'
import { isPrestadorFiscalCompleto } from '../../shared/nfse-emissao'

type Handler = (input: unknown) => Promise<unknown>

function makeHandlers(
  db: ReturnType<typeof createDatabase>['db'],
  settings: Record<string, unknown> = {},
) {
  const handlers = new Map<string, Handler>()
  registerNfseHandlers({
    handle: (channel: string, _schema: unknown, fn: Handler) => handlers.set(channel, fn),
    db,
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        nfseRealTransportEnabled: false,
        nfseProductionEnabled: false,
        filesRoot: null,
        ...settings,
      }) as never,
    isVaultUnlocked: () => true,
    audit: () => undefined,
    vault: null,
  } as never)
  return handlers
}

describe('Pré-requisito do emissor — regra única (regressão da regex com barra dupla)', () => {
  it('aceita cMun/UF preenchidos e rejeita municipio zerado ou vazio', () => {
    expect(isPrestadorFiscalCompleto('2304400', 'CE')).toBe(true)
    expect(isPrestadorFiscalCompleto('230.440-0', ' ce ')).toBe(true)
    expect(isPrestadorFiscalCompleto('0000000', 'CE')).toBe(false)
    expect(isPrestadorFiscalCompleto('', 'CE')).toBe(false)
    expect(isPrestadorFiscalCompleto('2304400', '')).toBe(false)
  })

  it('habilita o cliente quando dados fiscais e certificado estão completos', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa Habilitada',
        document: '11222333000181',
      })
      taxSettingsRepo.save(db, {
        clientId: client.id,
        prestadorCMun: '2304400',
        prestadorUf: 'CE',
      } as never)
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-teste',
          clientId: client.id,
          label: 'A1 teste',
          holderName: 'Empresa Habilitada',
          documentType: 'CNPJ',
          subjectDn: 'CNPJ=11222333000181',
          issuerDn: 'ICP-Brasil',
          serialHex: '01',
          thumbprintSha1: 'aa'.repeat(20),
          thumbprintSha256: 'bb'.repeat(32),
          validFrom: now,
          validTo: new Date(Date.now() + 86400000).toISOString(),
          source: 'windows',
          installed: false,
          createdAt: now,
          updatedAt: now,
        })
        .run()

      const handlers = makeHandlers(db)
      const result = await handlers.get('nfse:clientsEnabled')!({
        clientId: client.id,
        enabled: true,
        reason: 'teste',
      })
      expect(result).toBeTruthy()
    } finally {
      close()
    }
  })
})

describe('Gate de homologação', () => {
  it('não rebaixa evidência manual ao recomputar checks e trata WARN como bloqueio', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa Homologação',
        document: '11222333000181',
      })
      const handlers = makeHandlers(db)
      const input = { clientId: client.id, scope: 'client' }

      await handlers.get('nfse:homologacao:evaluate')!(input)
      const rows = () =>
        db.all(
          sql`SELECT item_key, status FROM nfse_homologacao_checklist WHERE scope = 'client' AND client_id = ${client.id}`,
        ) as Array<{ item_key: string; status: string }>
      expect(rows()).toHaveLength(8)

      const contrato = 'contrato_swagger_congelado'
      await handlers.get('nfse:homologacao:setEvidence')!({
        ...input,
        itemKey: contrato,
        status: 'pass',
        evidenceRef: 'https://swagger-oficial',
        reason: 'evidência congelada',
        confirmation: 'CIENTE',
      })
      await handlers.get('nfse:homologacao:evaluate')!(input)
      expect(rows().find((r) => r.item_key === contrato)?.status).toBe('pass')

      // Um único WARN mantém o gate bloqueado (antes: get considerava pronto).
      db.run(
        sql`UPDATE nfse_homologacao_checklist SET status = 'pass' WHERE scope = 'client' AND client_id = ${client.id}`,
      )
      db.run(
        sql`UPDATE nfse_homologacao_checklist SET status = 'warn' WHERE scope = 'client' AND client_id = ${client.id} AND item_key = ${contrato}`,
      )
      const bloqueado = (await handlers.get('nfse:homologacao:get')!(input)) as { ready: boolean }
      expect(bloqueado.ready).toBe(false)
      db.run(
        sql`UPDATE nfse_homologacao_checklist SET status = 'pass' WHERE scope = 'client' AND client_id = ${client.id}`,
      )
      const pronto = (await handlers.get('nfse:homologacao:get')!(input)) as { ready: boolean }
      expect(pronto.ready).toBe(true)
    } finally {
      close()
    }
  })

  it('reporta produção sem transporte como bloqueada, nunca como real', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const handlers = makeHandlers(db, {
        nfseProductionEnabled: true,
        nfseRealTransportEnabled: false,
      })
      const status = (await handlers.get('nfse:status')!({})) as {
        simulado: boolean
        producaoBloqueada: boolean
      }
      expect(status.simulado).toBe(false) // fail-closed não é "simulado"
      expect(status.producaoBloqueada).toBe(true)
    } finally {
      close()
    }
  })

  it('exige evidência para marcar um item como PASS', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Empresa Evidência',
        document: '11222333000181',
      })
      const handlers = makeHandlers(db)
      await expect(
        handlers.get('nfse:homologacao:setEvidence')!({
          clientId: client.id,
          scope: 'client',
          itemKey: 'auditoria_cadeia',
          status: 'pass',
          reason: 'sem evidência',
          confirmation: 'CIENTE',
        }),
      ).rejects.toThrow()
    } finally {
      close()
    }
  })
})

describe('Coleta de NFS-e de entrada via ADN Contribuintes', () => {
  it('busca /contribuintes/DFe/{NSU} e converte o XML gzipado do lote', async () => {
    const chave = '12345678901234567890123456789012345678901234'
    const xml = `<NFS><infNFSe><chNFSe>${chave}</chNFSe><dhEmi>2026-11-03T10:00:00-03:00</dhEmi><xNome>Prestadora</xNome><CNPJ>99988877766655</CNPJ><vServ>100.00</vServ><nNFSe>42</nNFSe></infNFSe></NFS>`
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
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, {
        type: 'PJ',
        name: 'Tomadora NSU',
        document: '11222333000181',
      })
      const chaves = ['1'.repeat(44), '2'.repeat(44)]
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
                xmlBase64: Buffer.from('<NFS><vServ>10</vServ></NFS>', 'utf8').toString('base64'),
              },
            ],
            raw: { simulado: false, ultimoNSU: pagina + 1 },
          }
        },
      })
      const out = await buscarTomadas(
        db,
        {
          getSettings: () => ({ nfseModuleEnabled: true, filesRoot: null }) as never,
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
              filesRoot: null,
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
                filesRoot: null,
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

  it('diagnóstico aponta bloqueio quando a flag está ligada sem material mTLS', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      createClient(db, {
        type: 'PJ',
        name: 'Tomadora Diagnóstico',
        document: '11222333000181',
      })
      const handlers = makeHandlers(db, {
        nfseRealTransportEnabled: true,
        nfseProductionEnabled: true,
      })
      const clientId = db.select().from(clientsTable).all()[0]!.id
      const diag = (await handlers.get('nfse:diagnostico:get')!({ clientId })) as {
        blockers: Array<{ code: string }>
        transport: { materialDisponivel: boolean }
      }
      expect(diag.blockers.some((b) => b.code === 'CERT_PFX_MISSING')).toBe(true)
      expect(diag.transport.materialDisponivel).toBe(false)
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
    const xml = `<NFS><infNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma></infNFSe></NFS>`
    expect(
      classificarDirecao(CLIENTE, {
        emitenteDocumento: null,
        xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
      }),
    ).toBe('saida')
  })

  it('classifica como entrada quando o cliente é o tomador no XML', () => {
    const xml = `<NFS><infNFSe><prest><CNPJ>${OUTRO}</CNPJ></prest><toma><CNPJ>${CLIENTE}</CNPJ></toma></infNFSe></NFS>`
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

  it('arquiva entrada/saída em pastas distintas e usa o DANFSe oficial do ADN', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-direcao-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, {
        type: 'PJ',
        name: 'Empresa Direção',
        document: CLIENTE,
      })
      const chaveEntrada = '1'.repeat(44)
      const chaveSaida = '2'.repeat(44)
      const xmlEntrada = `<NFS><infNFSe><chNFSe>${chaveEntrada}</chNFSe><prest><CNPJ>${OUTRO}</CNPJ></prest><toma><CNPJ>${CLIENTE}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFS>`
      const xmlSaida = `<NFS><infNFSe><chNFSe>${chaveSaida}</chNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFS>`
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
            },
            {
              chaveAcesso: chaveSaida,
              numero: '202',
              competencia: '2026-11',
              xmlBase64: Buffer.from(xmlSaida, 'utf8').toString('base64'),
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
          getSettings: () =>
            ({ nfseModuleEnabled: true, filesRoot: { path: root } }) as never,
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
      expect(entrada?.xmlRelativePath).toContain('Entradas')
      expect(saida?.xmlRelativePath).toContain('Saidas')
      expect(entrada?.pdfOrigem).toBe('oficial')
      expect(saida?.pdfOrigem).toBe('oficial')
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
      const chave = '3'.repeat(44)
      const xml = `<NFS><infNFSe><chNFSe>${chave}</chNFSe><prest><CNPJ>${CLIENTE}</CNPJ></prest><toma><CNPJ>${OUTRO}</CNPJ></toma><dCompet>2026-11-01</dCompet></infNFSe></NFS>`
      const existente = coletasRepo.upsert(db, {
        clientId: cliente.id,
        chaveAcesso: chave,
        numero: '303',
        competencia: '2026-11',
        direcao: 'entrada',
        xmlRelativePath: `Empresa Realocação\\DEPARTAMENTOS\\FISCAL\\NFS-e\\Entradas\\2026\\11.2026\\NFS-E N° 303.xml`,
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
      expect(atualizado?.xmlRelativePath).toContain('Saidas')
    } finally {
      close()
    }
  })
})
