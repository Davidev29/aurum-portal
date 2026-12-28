import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import { buscarTomadas } from '../../electron/main/nfse/application/tomadas-service'
import {
  SefinNacionalAdapter,
  type TomadaConsultada,
  type TomadasFiltro,
} from '../../electron/main/nfse/infrastructure/sefin-adapter'
import * as nsuControlRepo from '../../electron/main/nfse/infrastructure/nfse-nsu-control'

const CNPJ = '11222333000181'

function chave(i: number): string {
  // Chave NFS-e nacional: 50 posições alfanuméricas.
  return String(i).padStart(50, '0')
}

function itemTomada(i: number, opts: { nsu?: number; semXml?: boolean } = {}): TomadaConsultada {
  const xml = `<NFSe><infNFSe><chNFSe>${chave(i)}</chNFSe><dCompet>2026-11-01</dCompet><vServ>10.00</vServ></infNFSe></NFSe>`
  return {
    chaveAcesso: chave(i),
    ...(opts.nsu !== undefined ? { nsu: opts.nsu } : {}),
    numero: String(i),
    competencia: '2026-11',
    emitenteNome: `Prestador ${i}`,
    situacao: 'coletada',
    xmlBase64: opts.semXml ? null : Buffer.from(xml, 'utf8').toString('base64'),
    pdfBase64: Buffer.from('%PDF-fake', 'utf8').toString('base64'),
  }
}

interface PaginaMock {
  tomadas: TomadaConsultada[]
  ultimoNSU?: number
  ignoradosSemXml?: number
  semDados?: boolean
}

interface ChamadaMock {
  nsu: number
  limite?: number
  cnpjConsulta?: string
}

/** Gateway fake roteado pelo NSU inicial de cada página (mapa mutável entre coletas). */
function gatewayFromPages(pages: Record<number, PaginaMock>, calls: ChamadaMock[]) {
  return () => ({
    consultarTomadas: async (filtro: TomadasFiltro) => {
      const nsu = Number(filtro.nsu ?? 0)
      calls.push({ nsu, limite: filtro.limite, cnpjConsulta: filtro.cnpjConsulta })
      const pagina = pages[nsu]
      if (!pagina) {
        return {
          status: 200,
          tomadas: [] as TomadaConsultada[],
          raw: { simulado: false, semDados: true },
        }
      }
      return {
        status: 200,
        tomadas: pagina.tomadas,
        raw: {
          simulado: false,
          ...(pagina.ultimoNSU !== undefined ? { ultimoNSU: pagina.ultimoNSU } : {}),
          ...(pagina.ignoradosSemXml !== undefined
            ? { ignoradosSemXml: pagina.ignoradosSemXml }
            : {}),
          ...(pagina.semDados ? { semDados: true } : {}),
        },
      }
    },
  })
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'nfse-cursor-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'Tomadora Cursor', document: CNPJ })
  const now = new Date().toISOString()
  db.insert(certificates)
    .values({
      id: 'cert-cursor',
      clientId: client.id,
      label: 'A1 Cursor',
      holderName: 'Tomadora Cursor',
      documentType: 'CNPJ',
      subjectDn: `CNPJ=${CNPJ}`,
      issuerDn: 'ICP-Brasil',
      serialHex: '01',
      thumbprintSha1: 'aa'.repeat(20),
      thumbprintSha256: 'bb'.repeat(32),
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
  const deps = (gatewayFactory: ReturnType<typeof gatewayFromPages>) => ({
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        nfseRealTransportEnabled: true,
        nfseProductionEnabled: true,
        filesRoot: { path: root, canonicalPath: root, rootId: 'root-test', validatedAt: now },
      }) as never,
    isVaultUnlocked: () => true,
    audit: () => undefined,
    vault: { openPfx: () => Buffer.from('pfx'), openPfxPassword: () => 'senha' },
    gatewayFactory,
  })
  return { db, close, client, deps }
}

describe('NFS-e tomadas — cursor NSU persistido (v37)', () => {
  it('(a) 1ª coleta pagina 2 páginas até semDados e persiste o cursor', async () => {
    const { db, close, client, deps } = setup()
    try {
      const calls: ChamadaMock[] = []
      const pages: Record<number, PaginaMock> = {
        0: { tomadas: [itemTomada(1), itemTomada(2)], ultimoNSU: 2 },
        2: { tomadas: [itemTomada(3), itemTomada(4)], ultimoNSU: 4 },
      }
      const out = await buscarTomadas(db, deps(gatewayFromPages(pages, calls)), {
        clientId: client.id,
        competencia: '2026-11',
      })
      expect(calls.map((c) => c.nsu)).toEqual([0, 2, 4])
      expect(out.encontradas).toBe(4)
      expect(out.novas).toBe(4)
      expect(out.nsuInicial).toBe(0)
      expect(out.nsuFinal).toBe(4)
      expect(out.hasMore).toBe(false)
      expect(out.direcaoContagens).toEqual(out.direcoes)
      const cursor = nsuControlRepo.get(db, client.id, CNPJ)
      expect(cursor?.ambiente).toBe('producao')
      expect(cursor?.ultNsu).toBe('4')
      expect(cursor?.lastSyncAt).toBeTruthy()
      expect(cursor?.lastError).toBeNull()
    } finally {
      close()
    }
  })

  it('(b) 2ª coleta parte do cursor persistido e ignora o NSU manual da tela', async () => {
    const { db, close, client, deps } = setup()
    try {
      const calls: ChamadaMock[] = []
      const pages: Record<number, PaginaMock> = {
        0: { tomadas: [itemTomada(1)], ultimoNSU: 1 },
      }
      const factory = gatewayFromPages(pages, calls)
      const first = await buscarTomadas(db, deps(factory), {
        clientId: client.id,
        competencia: '2026-11',
      })
      expect(first.nsuFinal).toBe(1)

      pages[1] = { tomadas: [itemTomada(2)], ultimoNSU: 2 }
      calls.length = 0
      const second = await buscarTomadas(db, deps(factory), {
        clientId: client.id,
        competencia: '2026-11',
        nsu: 999, // manual: deve ser ignorado havendo cursor
      })
      expect(calls[0]?.nsu).toBe(1)
      expect(second.nsuInicial).toBe(1)
      expect(second.nsuFinal).toBe(2)
      expect(second.novas).toBe(1)
      expect(nsuControlRepo.get(db, client.id, CNPJ)?.ultNsu).toBe('2')
    } finally {
      close()
    }
  })

  it('(c) teto não é mais 50: >50 itens em múltiplas páginas até semDados (default 500)', async () => {
    const { db, close, client, deps } = setup()
    try {
      const calls: ChamadaMock[] = []
      const faixa = (de: number, ate: number) =>
        Array.from({ length: ate - de + 1 }, (_, k) => itemTomada(de + k))
      const pages: Record<number, PaginaMock> = {
        0: { tomadas: faixa(1, 30), ultimoNSU: 30 },
        30: { tomadas: faixa(31, 60), ultimoNSU: 60 },
        60: { tomadas: faixa(61, 75), ultimoNSU: 75 },
      }
      const out = await buscarTomadas(db, deps(gatewayFromPages(pages, calls)), {
        clientId: client.id,
        competencia: '2026-11',
        // sem `limite`: default do serviço deve ser 500, não 50
      })
      expect(calls.map((c) => c.nsu)).toEqual([0, 30, 60, 75])
      expect(out.encontradas).toBe(75)
      expect(out.novas).toBe(75)
      expect(out.tomadas).toHaveLength(75)
      expect(out.nsuFinal).toBe(75)
      expect(out.hasMore).toBe(false)
      expect(nsuControlRepo.get(db, client.id, CNPJ)?.ultNsu).toBe('75')
    } finally {
      close()
    }
    // 75 itens persistidos em lote: sob a suíte inteira (pool paralelo) este
    // caso encosta no teto global de 5s — timeout explícito de estabilidade.
  }, 30_000)

  it('(d) item sem ArquivoXml conta ignoradosSemXml, não persiste documento e o cursor avança por ele', async () => {
    const { db, close, client, deps } = setup()
    try {
      const calls: ChamadaMock[] = []
      const pages: Record<number, PaginaMock> = {
        0: {
          tomadas: [itemTomada(1, { nsu: 7 }), itemTomada(2, { nsu: 8, semXml: true })],
          ultimoNSU: 8,
        },
      }
      const out = await buscarTomadas(db, deps(gatewayFromPages(pages, calls)), {
        clientId: client.id,
        competencia: '2026-11',
      })
      expect(out.ignoradosSemXml).toBe(1)
      expect(out.encontradas).toBe(2)
      expect(out.novas).toBe(1)
      expect(coletasRepo.listByClient(db, client.id)).toHaveLength(1)
      expect(coletasRepo.getByChave(db, client.id, chave(2))).toBeNull()
      expect(out.nsuFinal).toBe(8)
      expect(nsuControlRepo.get(db, client.id, CNPJ)?.ultNsu).toBe('8')
    } finally {
      close()
    }
  })

  it('(d2) adapter real: LoteDFe sem ArquivoXml é filtrado, contado no raw e NSU por item é exposto', async () => {
    const xml = `<NFSe><infNFSe><chNFSe>${chave(11)}</chNFSe><dCompet>2026-11-01</dCompet><vServ>10.00</vServ></infNFSe></NFSe>`
    const body = {
      UltimoNSU: 9,
      LoteDFe: [
        { NSU: 8, ChaveAcesso: chave(11), ArquivoXml: Buffer.from(xml, 'utf8').toString('base64') },
        { NSU: 9 },
      ],
    }
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    })) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('homologacao', fetchImpl)
    const res = await adapter.consultarTomadas({
      tomadorDocumento: CNPJ,
      cnpjConsulta: CNPJ,
      nsu: 0,
    })
    expect(res.tomadas).toHaveLength(1)
    expect(res.tomadas[0]?.nsu).toBe(8)
    expect(res.raw).toMatchObject({ ignoradosSemXml: 1, ultimoNSU: 9 })
  })

  it('(d3) adapter real: pessoa física consulta com cpfConsulta (nunca cnpjConsulta)', async () => {
    let urlChamada = ''
    const fetchImpl = (async (url: string | URL | Request) => {
      urlChamada = String(url)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ StatusProcessamento: 'SEM_DADOS' }),
      }
    }) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('homologacao', fetchImpl)
    await adapter.consultarTomadas({
      tomadorDocumento: '12345678901',
      cnpjConsulta: '12345678901',
      nsu: 0,
    })
    expect(urlChamada).toContain('cpfConsulta=12345678901')
    expect(urlChamada).not.toContain('cnpjConsulta=')
  })

  it('(d4) adapter real: 404 sem LoteDFe é fim do lote mesmo com código não previsto', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 404,
      text: async () => JSON.stringify({ Codigo: 'E9999', Mensagem: 'NSU inexistente' }),
    })) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('producao', fetchImpl)
    const res = await adapter.consultarTomadas({
      tomadorDocumento: CNPJ,
      cnpjConsulta: CNPJ,
      nsu: 201,
    })
    expect(res.status).toBe(200)
    expect(res.tomadas).toHaveLength(0)
    expect(res.raw).toMatchObject({
      semDados: true,
      httpStatusOriginal: 404,
      codigo: 'E9999',
    })
  })

  it('(d6) adapter real: 200 com corpo não-JSON não vira "sem documentos"', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => '<html><body>Login</body></html>',
    })) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('producao', fetchImpl)
    const res = await adapter.consultarTomadas({
      tomadorDocumento: CNPJ,
      cnpjConsulta: CNPJ,
      nsu: 201,
    })
    expect(res.status).toBe(502)
    expect(res.tomadas).toHaveLength(0)
    expect(res.raw).toMatchObject({ motivo: 'resposta-nao-json' })
  })

  it('(d5) adapter real: 404 com LoteDFe vazio também é fim do lote', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 404,
      text: async () =>
        JSON.stringify({ LoteDFe: [], Mensagem: 'Nenhum documento encontrado para o NSU' }),
    })) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('producao', fetchImpl)
    const res = await adapter.consultarTomadas({
      tomadorDocumento: CNPJ,
      cnpjConsulta: CNPJ,
      nsu: 201,
    })
    expect(res.status).toBe(200)
    expect(res.tomadas).toHaveLength(0)
    expect(res.raw).toMatchObject({ semDados: true, httpStatusOriginal: 404 })
  })

  it('teto explícito trunca a página pelo maior NSU consumido, sinaliza hasMore e retoma do cursor', async () => {
    const { db, close, client, deps } = setup()
    try {
      const calls: ChamadaMock[] = []
      const pages: Record<number, PaginaMock> = {
        0: {
          tomadas: Array.from({ length: 30 }, (_, k) => itemTomada(k + 1, { nsu: k + 1 })),
          ultimoNSU: 30,
        },
        10: { tomadas: [itemTomada(31, { nsu: 11 })], ultimoNSU: 11 },
      }
      const factory = gatewayFromPages(pages, calls)
      const out = await buscarTomadas(db, deps(factory), {
        clientId: client.id,
        competencia: '2026-11',
        limite: 10,
      })
      expect(calls).toHaveLength(1)
      expect(out.novas).toBe(10)
      expect(out.hasMore).toBe(true)
      // Página truncada: cursor só avança até o maior NSU consumido (10),
      // nunca pelo ultimoNSU do lote inteiro (30) — nada é pulado.
      expect(out.nsuFinal).toBe(10)
      expect(nsuControlRepo.get(db, client.id, CNPJ)?.ultNsu).toBe('10')

      calls.length = 0
      const resumed = await buscarTomadas(db, deps(factory), {
        clientId: client.id,
        competencia: '2026-11',
        limite: 10,
      })
      expect(calls[0]?.nsu).toBe(10)
      expect(resumed.nsuInicial).toBe(10)
    } finally {
      close()
    }
  })

  it('repositório: ambiente default producao e cursor nunca regride', () => {
    const { db, close, client } = setup()
    try {
      const created = nsuControlRepo.upsert(db, {
        clientId: client.id,
        cnpjConsulta: CNPJ,
        ultNsu: '42',
      })
      expect(created.ambiente).toBe('producao')
      expect(nsuControlRepo.get(db, client.id, CNPJ)?.ultNsu).toBe('42')
      expect(nsuControlRepo.get(db, client.id, CNPJ, 'homologacao')).toBeNull()
      const regressed = nsuControlRepo.upsert(db, {
        clientId: client.id,
        cnpjConsulta: CNPJ,
        ultNsu: '5',
      })
      expect(regressed.ultNsu).toBe('42')
    } finally {
      close()
    }
  }, 60000)
})
