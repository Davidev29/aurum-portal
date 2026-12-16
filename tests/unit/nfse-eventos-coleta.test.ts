import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import * as eventosRepo from '../../electron/main/db/repositories/nfse-events'
import {
  buscarTomadas,
  importarArquivo,
} from '../../electron/main/nfse/application/tomadas-service'
import { normalizarTiposDocumentoNfse } from '../../electron/main/nfse/application/acervo-normalizacao'
import {
  SefinNacionalAdapter,
  type NfseEventoConsultado,
  type TomadaConsultada,
} from '../../electron/main/nfse/infrastructure/sefin-adapter'
import { IPC } from '../../shared/contracts'
import { registerNfseHandlers } from '../../electron/main/nfse/handlers'
import { absorverEventoNfse } from '../../electron/main/nfse/application/eventos-nfse'

const CNPJ_CLIENTE = '11222333000181'
const CNPJ_PRESTADOR = '99888777000166'
/** Chave NFS-e nacional: 50 posições alfanuméricas. */
const CHAVE = '23044002204839345000194000000000152612700001234567'
const OUTRA_CHAVE = '33045572204839345000194000000000152612700009999999'

function nfseXml(chave = CHAVE): string {
  return `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse"><infNFSe Id="NFS${chave}"><DPS><infDPS><prest><CNPJ>${CNPJ_PRESTADOR}</CNPJ></prest><toma><CNPJ>${CNPJ_CLIENTE}</CNPJ></toma><dCompet>2026-11-01</dCompet></infDPS></DPS><nNFSe>15</nNFSe></infNFSe></NFSe>`
}

function eventoXml(tpEvento = '101101', chave = CHAVE): string {
  return `<evento versao="1.02" xmlns="http://www.sped.fazenda.gov.br/nfse"><infEvento Id="EVT${chave}${tpEvento}001"><nSeqEvento>001</nSeqEvento><pedRegEvento versao="1.02"><infPedReg Id="PRE${chave}${tpEvento}"><dhEvento>2026-12-10T10:00:00-03:00</dhEvento><chNFSe>${chave}</chNFSe><e${tpEvento}><xDesc>Evento ${tpEvento}</xDesc></e${tpEvento}></infPedReg></pedRegEvento></infEvento></evento>`
}

function eventoConsultado(overrides: Partial<NfseEventoConsultado> = {}): NfseEventoConsultado {
  return {
    idEvento: `EVT${CHAVE}101101001`,
    chaveNfse: CHAVE,
    tpEvento: '101101',
    sequencia: '001',
    descricao: 'Cancelamento de NFS-e',
    dataEvento: '2026-12-10T10:00:00-03:00',
    situacao: 'cancelada',
    ...overrides,
  }
}

function tomadaComXml(xml: string, chave = CHAVE): TomadaConsultada {
  return {
    chaveAcesso: chave,
    numero: '15',
    competencia: '2026-11',
    situacao: 'coletada',
    xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
  }
}

interface PaginaGateway {
  status: number
  tomadas: TomadaConsultada[]
  eventos?: NfseEventoConsultado[]
  raw?: unknown
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'nfse-eventos-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'Empresa Eventos', document: CNPJ_CLIENTE })
  const now = new Date().toISOString()
  const deps = (
    gatewayFactory?: () => {
      consultarTomadas: () => Promise<PaginaGateway>
    },
  ) => ({
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        // Gateway injetado no teste; sem transporte real não há exigência de PFX.
        nfseRealTransportEnabled: false,
        nfseProductionEnabled: false,
        filesRoot: { path: root, canonicalPath: root, rootId: 'root-test', validatedAt: now },
      }) as never,
    isVaultUnlocked: () => true,
    audit: () => undefined,
    ...(gatewayFactory ? { gatewayFactory } : {}),
  })
  return { db, close, client, root, deps }
}

describe('NFS-e — eventos nunca viram nota', () => {
  it('adapter: LoteDFe com NFSe + evento + DPS só entrega a NFS-e como tomada', async () => {
    const body = {
      UltimoNSU: 3,
      LoteDFe: [
        {
          NSU: 1,
          ChaveAcesso: CHAVE,
          ArquivoXml: Buffer.from(nfseXml(), 'utf8').toString('base64'),
        },
        {
          NSU: 2,
          ChaveAcesso: CHAVE,
          ArquivoXml: Buffer.from(eventoXml(), 'utf8').toString('base64'),
        },
        {
          NSU: 3,
          ArquivoXml: Buffer.from(
            '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse"><infDPS/></DPS>',
            'utf8',
          ).toString('base64'),
        },
      ],
    }
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(body),
    })) as unknown as typeof fetch
    const adapter = new SefinNacionalAdapter('homologacao', fetchImpl)
    const res = await adapter.consultarTomadas({ tomadorDocumento: CNPJ_CLIENTE, nsu: 0 })
    expect(res.tomadas).toHaveLength(1)
    expect(res.eventos).toHaveLength(1)
    expect(res.eventos?.[0]).toMatchObject({
      chaveNfse: CHAVE,
      tpEvento: '101101',
      situacao: 'cancelada',
      nsu: 2,
    })
    expect(res.raw).toMatchObject({ eventos: 1, ignoradosNaoNfse: 1 })
  })

  it('serviço: evento atualiza a nota-pai e não cria linha; sem pai é ignorado', async () => {
    const { db, close, client, deps } = setup()
    try {
      coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: CHAVE,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      const out = await buscarTomadas(
        db,
        deps(() => ({
          consultarTomadas: async () => ({
            status: 200,
            tomadas: [],
            eventos: [
              eventoConsultado(),
              eventoConsultado({
                chaveNfse: OUTRA_CHAVE,
                idEvento: `EVT${OUTRA_CHAVE}101101001`,
              }),
            ],
            raw: { simulado: false, ultimoNSU: 2 },
          }),
        })),
        { clientId: client.id, competencia: '2026-11' },
      )
      expect(out.eventosAplicados).toBe(1)
      // Evento sem nota-pai NÃO é descartado: fica pendente para quando a nota
      // chegar (antes ele era só ignorado).
      expect(out.eventosPendentes).toBe(1)
      expect(out.eventosIgnorados).toBe(0)
      expect(coletasRepo.listByClient(db, client.id)).toHaveLength(1)
      const nota = coletasRepo.getByChave(db, client.id, CHAVE)
      expect(nota?.situacao).toBe('cancelada')
      // XML/PDF e direção preservados pela aplicação do evento.
      expect(nota?.direcao).toBe('entrada')
    } finally {
      close()
    }
  })

  it('serviço (defesa em profundidade): evento entregue como "tomada" jamais é persistido', async () => {
    const { db, close, client, deps } = setup()
    try {
      const out = await buscarTomadas(
        db,
        deps(() => ({
          consultarTomadas: async () => ({
            status: 200,
            tomadas: [tomadaComXml(eventoXml())],
            raw: { simulado: false, ultimoNSU: 1 },
          }),
        })),
        { clientId: client.id, competencia: '2026-11' },
      )
      expect(out.novas).toBe(0)
      expect(out.eventosAplicados).toBe(0)
      expect(out.eventosPendentes).toBe(1)
      expect(coletasRepo.listAll(db)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('evento chega antes da nota: persiste pendente e atualiza o status quando a nota chega', async () => {
    const { db, close, client, root, deps } = setup()
    try {
      const evento = eventoConsultado({
        xmlBase64: Buffer.from(eventoXml(), 'utf8').toString('base64'),
      })
      const out1 = await buscarTomadas(
        db,
        deps(() => ({
          consultarTomadas: async () => ({
            status: 200,
            tomadas: [],
            eventos: [evento],
            raw: { simulado: false, ultimoNSU: 1 },
          }),
        })),
        { clientId: client.id, competencia: '2026-11' },
      )
      expect(out1.eventosPendentes).toBe(1)
      expect(coletasRepo.listByClient(db, client.id)).toHaveLength(0)
      // Evento persistido com XML próprio, fora do acervo de notas.
      const [linhaEvento] = eventosRepo.listByChave(db, client.id, CHAVE)
      expect(linhaEvento?.status).toBe('pendente')
      expect(linhaEvento?.xmlRelativePath).toContain('EVENTOS')
      expect(existsSync(path.join(root, linhaEvento!.xmlRelativePath!))).toBe(true)

      // A nota chega depois: o evento pendente é reaplicado e o status muda.
      const out2 = await buscarTomadas(
        db,
        deps(() => ({
          consultarTomadas: async () => ({
            status: 200,
            tomadas: [tomadaComXml(nfseXml())],
            raw: { simulado: false, ultimoNSU: 2 },
          }),
        })),
        { clientId: client.id, competencia: '2026-11' },
      )
      expect(out2.novas).toBe(1)
      expect(coletasRepo.getByChave(db, client.id, CHAVE)?.situacao).toBe('cancelada')
      expect(eventosRepo.listByChave(db, client.id, CHAVE)[0]?.status).toBe('aplicado')
    } finally {
      close()
    }
  })

  it('re-coleta não regride situação terminal e evento informativo não altera a nota', async () => {
    const { db, close, client, deps } = setup()
    try {
      coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: CHAVE,
        direcao: 'entrada',
        situacao: 'cancelada',
        tipoDocumento: 'nfse',
      })
      const out = await buscarTomadas(
        db,
        deps(() => ({
          consultarTomadas: async () => ({
            status: 200,
            tomadas: [tomadaComXml(nfseXml())],
            // Manifestação (203202) é informativa: nunca mexe na situação.
            eventos: [eventoConsultado({ tpEvento: '203202', situacao: null, chaveNfse: CHAVE })],
            raw: { simulado: false, ultimoNSU: 5 },
          }),
        })),
        { clientId: client.id, competencia: '2026-11' },
      )
      expect(out.eventosIgnorados).toBe(1)
      expect(coletasRepo.getByChave(db, client.id, CHAVE)?.situacao).toBe('cancelada')
    } finally {
      close()
    }
  })

  it('importação: evento sem nota-pai é recusado; com nota-pai aplica a situação', async () => {
    const { db, close, client, deps } = setup()
    try {
      const bytes = Buffer.from(eventoXml('101101'), 'utf8')
      await expect(
        importarArquivo(db, deps(), {
          clientId: client.id,
          fileName: 'evento.xml',
          bytes,
        }),
      ).rejects.toThrow(/não é nota fiscal/)

      coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: CHAVE,
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      const pai = await importarArquivo(db, deps(), {
        clientId: client.id,
        fileName: 'evento.xml',
        bytes,
      })
      expect(pai.chaveAcesso).toBe(CHAVE)
      expect(pai.situacao).toBe('cancelada')
      expect(coletasRepo.listByClient(db, client.id)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('listagem e contadores escondem evento/outro, mas nunca indeterminado', () => {
    const { db, close, client } = setup()
    try {
      const base = { clientId: client.id, direcao: 'entrada' as const }
      coletasRepo.upsert(db, { ...base, chaveAcesso: 'A', tipoDocumento: 'nfse' })
      coletasRepo.upsert(db, { ...base, chaveAcesso: 'B', tipoDocumento: 'evento' })
      coletasRepo.upsert(db, { ...base, chaveAcesso: 'C', tipoDocumento: 'outro' })
      coletasRepo.upsert(db, { ...base, chaveAcesso: 'D', tipoDocumento: 'indeterminado' })
      coletasRepo.upsert(db, { ...base, chaveAcesso: 'E', tipoDocumento: null })
      expect(
        coletasRepo
          .listByClient(db, client.id)
          .map((r) => r.chaveAcesso)
          .sort(),
      ).toEqual(['A', 'D', 'E'])
      expect(coletasRepo.countByDirecao(db, client.id).todas).toBe(3)
    } finally {
      close()
    }
  })

  it('normalização legada: classifica pelo XML do disco e aplica evento na nota-pai', async () => {
    const { db, close, client, root } = setup()
    try {
      const pasta = 'Empresa Eventos\\DEPARTAMENTOS\\FISCAL\\NFS-e\\2026\\12.2026\\ENTRADA'
      mkdirSync(path.join(root, pasta), { recursive: true })
      const notaPath = `${pasta}\\NFS-E N° 15.xml`
      const eventoPath = `${pasta}\\evento.xml`
      writeFileSync(path.join(root, notaPath), nfseXml(), 'utf8')
      writeFileSync(path.join(root, eventoPath), eventoXml(), 'utf8')

      coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: CHAVE,
        xmlRelativePath: notaPath,
        direcao: 'entrada',
      })
      coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: 'EVT-LEGADO',
        xmlRelativePath: eventoPath,
        direcao: 'indefinida',
      })

      const resultado = await normalizarTiposDocumentoNfse(db, root, 50)
      expect(resultado).toMatchObject({ analisados: 2, notas: 1, eventos: 1 })
      expect(resultado.situacoesAplicadas).toBe(1)
      // Evento some da listagem; a nota-pai permanece e fica cancelada.
      const lista = coletasRepo.listByClient(db, client.id)
      expect(lista.map((r) => r.chaveAcesso)).toEqual([CHAVE])
      expect(lista[0]?.situacao).toBe('cancelada')
      expect(lista[0]?.tipoDocumento).toBe('nfse')
      // Evento legado também entra na tabela própria de eventos.
      expect(eventosRepo.listByChave(db, client.id, CHAVE)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('handler nfse:coletas:events devolve a linha do tempo sanitizada da nota', async () => {
    const { db, close, client, root } = setup()
    try {
      const coleta = coletasRepo.upsert(db, {
        clientId: client.id,
        chaveAcesso: CHAVE,
        numero: '15',
        competencia: '2026-11',
        direcao: 'entrada',
        tipoDocumento: 'nfse',
      })
      await absorverEventoNfse(db, {
        clientId: client.id,
        clientFolder: client.name,
        evento: eventoConsultado({
          xmlBase64: Buffer.from(eventoXml(), 'utf8').toString('base64'),
        }),
        xml: Buffer.from(eventoXml(), 'utf8'),
        root,
        competenciaFallback: '2026-11',
      })

      const fns = new Map<string, (input: never) => Promise<unknown>>()
      registerNfseHandlers({
        handle: ((channel: string, _schema: unknown, fn: never) => fns.set(channel, fn)) as never,
        db,
        getSettings: () => ({ nfseModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        audit: () => undefined,
      } as never)
      const eventsFn = fns.get(IPC.nfse.coletas.events)!
      const eventos = (await eventsFn({ id: coleta.id } as never)) as Array<Record<string, unknown>>
      expect(eventos).toHaveLength(1)
      expect(eventos[0]).toMatchObject({
        tpEvento: '101101',
        status: 'aplicado',
        efeito: 'cancelada',
        temXml: true,
      })
      // Sem XML cru nem caminho de disco no payload.
      expect(JSON.stringify(eventos)).not.toContain('EVENTOS')
      expect(eventos[0]).not.toHaveProperty('xmlRelativePath')
      const nota = coletasRepo.getByChave(db, client.id, CHAVE)
      expect(nota?.situacao).toBe('cancelada')
    } finally {
      close()
    }
  })
})
