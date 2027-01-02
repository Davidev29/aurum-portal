import { mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'
import { buscarTomadas } from '../../electron/main/nfse/application/tomadas-service'
import type { TomadaConsultada } from '../../electron/main/nfse/infrastructure/sefin-adapter'

/**
 * Fluxo real (sem mock do nosso código): banco SQLite migrado de verdade,
 * repositórios e serviços reais. Só a ponta do governo é injetada — nenhum
 * teste unitário pode falar com a SEFAZ/ADN de produção.
 *
 * Cobre a busca unificada da Central para TODOS os modelos DF-e
 * (NF-e 55, NFC-e 65, CT-e 57, CT-e OS 67, MDF-e 58) e a coleta NFS-e
 * (tomadas + prestadas) com cursor e contadores.
 */

const EMPRESA_A = { name: 'EMPRESA ALFA LTDA', document: '11222333000181' }
const EMPRESA_B = { name: 'EMPRESA BETA S/A', document: '12345678000195' }
const TRANSPORTADORA = '22334455000166'
const PRESTADOR_EXTERNO = '99988877766655'

/** Chave de 44 dígitos com o modelo e o emitente embutidos (posições reais). */
function chave(modelo: string, emitente: string, seq: number): string {
  const base = `352611${emitente}${modelo}001${String(seq).padStart(9, '0')}1${String(seq).padStart(8, '0')}`
  return `${base}0`
}

interface ModeloSeed {
  modelo: string
  tipo: string
  companyId: string
  emitenteCnpj: string
  emitenteNome: string
  destinatarioCnpj?: string
  destinatarioNome?: string
  tomadorCnpj?: string
  tomadorNome?: string
  cfop: string
  valorTotal: string
  dataEmissao: string
}

describe('Fluxo real — Central de notas: busca de NF de todos os modelos', () => {
  it('lista, filtra, pagina, conta e busca por modelo/empresa/contraparte em todos os modelos', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const empresaA = createClient(db, { type: 'PJ', ...EMPRESA_A })
      const empresaB = createClient(db, { type: 'PJ', ...EMPRESA_B })

      const seeds: ModeloSeed[] = [
        {
          modelo: '55',
          tipo: 'NF-e',
          companyId: empresaA.id,
          emitenteCnpj: EMPRESA_B.document,
          emitenteNome: EMPRESA_B.name,
          destinatarioCnpj: EMPRESA_A.document,
          destinatarioNome: EMPRESA_A.name,
          cfop: '5102',
          valorTotal: '1500.00',
          dataEmissao: '2026-11-02T10:00:00-03:00',
        },
        {
          modelo: '65',
          tipo: 'NFC-e',
          companyId: empresaB.id,
          emitenteCnpj: EMPRESA_B.document,
          emitenteNome: EMPRESA_B.name,
          destinatarioCnpj: '99887766000155',
          destinatarioNome: 'CONSUMIDOR FINAL',
          cfop: '5102',
          valorTotal: '200.50',
          dataEmissao: '2026-11-05T11:00:00-03:00',
        },
        {
          modelo: '57',
          tipo: 'CT-e',
          companyId: empresaA.id,
          emitenteCnpj: TRANSPORTADORA,
          emitenteNome: 'TRANSPORTADORA RÁPIDA LTDA',
          destinatarioCnpj: EMPRESA_A.document,
          destinatarioNome: EMPRESA_A.name,
          tomadorCnpj: EMPRESA_A.document,
          tomadorNome: EMPRESA_A.name,
          cfop: '5353',
          valorTotal: '1250.75',
          dataEmissao: '2026-11-10T15:00:00-03:00',
        },
        {
          modelo: '67',
          tipo: 'CT-e OS',
          companyId: empresaB.id,
          emitenteCnpj: TRANSPORTADORA,
          emitenteNome: 'TRANSPORTADORA RÁPIDA LTDA',
          destinatarioCnpj: EMPRESA_B.document,
          destinatarioNome: EMPRESA_B.name,
          tomadorCnpj: EMPRESA_B.document,
          tomadorNome: EMPRESA_B.name,
          cfop: '5933',
          valorTotal: '80.00',
          dataEmissao: '2026-11-15T09:00:00-03:00',
        },
        {
          modelo: '58',
          tipo: 'MDF-e',
          companyId: empresaA.id,
          emitenteCnpj: EMPRESA_A.document,
          emitenteNome: EMPRESA_A.name,
          cfop: '6933',
          valorTotal: '300.00',
          dataEmissao: '2026-11-20T18:00:00-03:00',
        },
      ]

      const chaves = new Map<string, string>()
      const ids = new Map<string, string>()
      seeds.forEach((seed, index) => {
        const chaveAcesso = chave(seed.modelo, seed.emitenteCnpj, index + 1)
        chaves.set(seed.modelo, chaveAcesso)
        const saved = docRepo.upsert(db, {
          companyId: seed.companyId,
          chaveAcesso,
          modelo: seed.modelo,
          tipo: seed.tipo,
          nsu: String(index + 1).padStart(15, '0'),
          status: 'COMPLETO',
          emitenteCnpj: seed.emitenteCnpj,
          emitenteNome: seed.emitenteNome,
          destinatarioCnpj: seed.destinatarioCnpj ?? null,
          destinatarioNome: seed.destinatarioNome ?? null,
          tomadorCnpj: seed.tomadorCnpj ?? null,
          tomadorNome: seed.tomadorNome ?? null,
          cfop: seed.cfop,
          numero: String(1000 + index),
          serie: '1',
          valorTotal: seed.valorTotal,
          dataEmissao: seed.dataEmissao,
        })
        ids.set(seed.modelo, saved.id)
      })

      // (1) Acervo unificado: os 5 modelos aparecem.
      const todos = docRepo.listAllOrFiltered(db, { companyId: 'all' })
      expect(todos).toHaveLength(5)
      expect(new Set(todos.map((d) => d.modelo))).toEqual(new Set(['55', '65', '57', '67', '58']))

      // (2) Uma aba por modelo encontra exatamente a nota do modelo.
      for (const modelo of ['55', '65', '57', '67', '58']) {
        const doModelo = docRepo.listAllOrFiltered(db, { modelo })
        expect(doModelo, `modelo ${modelo}`).toHaveLength(1)
        expect(doModelo[0]?.chaveAcesso).toBe(chaves.get(modelo))
      }

      // (3) Contadores das abas.
      const contadores = docRepo.countByModelo(db)
      expect(contadores).toHaveLength(5)
      for (const item of contadores) expect(item.total).toBe(1)

      // (4) Escopo por empresa.
      expect(docRepo.listAllOrFiltered(db, { companyId: empresaA.id })).toHaveLength(3)
      expect(docRepo.listAllOrFiltered(db, { companyId: empresaB.id })).toHaveLength(2)

      // (5) Direção calculada por evidência (destinatário/tomador = entrada,
      // emitente = saída; os dois polos cadastrados = AMBAS).
      const direcaoPorModelo = new Map(
        docRepo.listAllOrFiltered(db, {}).map((d) => [d.modelo, d.direcao] as const),
      )
      expect(direcaoPorModelo.get('55')).toBe('AMBAS') // emitente B e destinatária A
      expect(direcaoPorModelo.get('65')).toBe('SAIDA') // emitente B
      expect(direcaoPorModelo.get('57')).toBe('ENTRADA') // tomadora A
      expect(direcaoPorModelo.get('67')).toBe('ENTRADA') // tomadora B
      expect(direcaoPorModelo.get('58')).toBe('SAIDA') // emitente A
      // AMBAS casa nos dois filtros da UI.
      expect(docRepo.listAllOrFiltered(db, { direcao: 'ENTRADA' })).toHaveLength(3)
      expect(docRepo.listAllOrFiltered(db, { direcao: 'SAIDA' })).toHaveLength(3)

      // (6) Busca por texto livre: razão social e CNPJ (com/sem máscara).
      expect(docRepo.listAllOrFiltered(db, { search: 'TRANSPORTADORA' })).toHaveLength(2)
      expect(docRepo.listAllOrFiltered(db, { search: EMPRESA_B.document })).toHaveLength(3)
      expect(docRepo.listAllOrFiltered(db, { search: '12.345.678/0001-95' })).toHaveLength(3)
      expect(
        docRepo.listAllOrFiltered(db, { search: chaves.get('57')!.slice(0, 26) }),
      ).toHaveLength(1)

      // (7) Filtro por CFOP e por período.
      expect(docRepo.listAllOrFiltered(db, { cfop: '5933' })).toHaveLength(1)
      expect(
        docRepo.listAllOrFiltered(db, {
          fromDate: '2026-11-01',
          toDate: '2026-11-12',
        }),
      ).toHaveLength(3)

      // (8) Listagem paginada server-side (mesma fonte da tabela da Central).
      const pagina55 = docRepo.listPaged(db, { modelo: '55', page: 1, pageSize: 10 })
      expect(pagina55.total).toBe(1)
      expect(pagina55.items[0]?.modelo).toBe('55')
      expect(pagina55.entradaCount).toBe(1)
      expect(pagina55.saidaCount).toBe(1) // AMBAS casa nos dois lados

      const paginaBusca = docRepo.listPaged(db, { search: EMPRESA_B.document, page: 1 })
      expect(paginaBusca.total).toBe(3)

      const paginaEmpresa = docRepo.listPaged(db, { companyId: empresaA.id, page: 1 })
      expect(paginaEmpresa.total).toBe(3)
      expect(paginaEmpresa.entradaCount).toBe(2) // 55 (AMBAS) + 57
      expect(paginaEmpresa.saidaCount).toBe(2) // 55 (AMBAS) + 58

      // (9) Opções de contraparte dos comboboxes (emitente/destinatário).
      const emitentes = docRepo.listPartyOptions(db, { pole: 'emitente', limit: 50 })
      expect(emitentes.map((e) => e.name)).toEqual(
        expect.arrayContaining([EMPRESA_A.name, EMPRESA_B.name, 'TRANSPORTADORA RÁPIDA LTDA']),
      )
      const destinatarios = docRepo.listPartyOptions(db, {
        pole: 'destinatario',
        search: EMPRESA_B.document,
        limit: 50,
      })
      expect(destinatarios.some((e) => e.document === EMPRESA_B.document)).toBe(true)

      // (10) Enriquecimento em lote por ids (fila por chave da UI): direção e
      // empresa resolvidas numa varredura só, ids inválidos ignorados.
      const lote = docRepo.listByIdsEnriched(db, [ids.get('55')!, ids.get('57')!, 'id-inexistente'])
      expect(lote).toHaveLength(2)
      const nfe55 = lote.find((d) => d.modelo === '55')
      expect(nfe55?.direcao).toBe('AMBAS')
      expect(nfe55?.companyName).toBe(EMPRESA_A.name)
      expect(lote.find((d) => d.modelo === '57')?.direcao).toBe('ENTRADA')
    } finally {
      close()
    }
  })
})

describe('Fluxo real — coleta NFS-e de tomadas e prestadas', () => {
  it('persiste as duas direções, arquiva o par XML+PDF, avança o cursor e conta por direção', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'nfse-fluxo-real-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, {
        type: 'PJ',
        name: 'EMPRESA ALFA LTDA',
        document: EMPRESA_A.document,
      })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-fluxo',
          clientId: cliente.id,
          label: 'A1 Fluxo',
          holderName: 'EMPRESA ALFA LTDA',
          documentType: 'CNPJ',
          subjectDn: `CNPJ=${EMPRESA_A.document}`,
          issuerDn: 'ICP-Brasil',
          serialHex: '01',
          thumbprintSha1: '11'.repeat(20),
          thumbprintSha256: '22'.repeat(32),
          validFrom: now,
          validTo: new Date(Date.now() + 86_400_000).toISOString(),
          source: 'pfx',
          pfxEnc: 'pfx-cifrado',
          pfxPasswordEnc: 'senha-cifrada',
          installed: false,
          createdAt: now,
          updatedAt: now,
        })
        .run()

      const chaveEntrada = '1'.repeat(50)
      const chaveSaida = '2'.repeat(50)
      const xmlEntrada = `<NFSe><infNFSe><prest><CNPJ>${PRESTADOR_EXTERNO}</CNPJ></prest><toma><CNPJ>${EMPRESA_A.document}</CNPJ></toma><chNFSe>${chaveEntrada}</chNFSe><dCompet>2026-11-03</dCompet></infNFSe></NFSe>`
      const xmlSaida = `<NFSe><infNFSe><prest><CNPJ>${EMPRESA_A.document}</CNPJ></prest><toma><CNPJ>${EMPRESA_B.document}</CNPJ></toma><chNFSe>${chaveSaida}</chNFSe><dCompet>2026-11-04</dCompet></infNFSe></NFSe>`

      const pdf = Buffer.from('%PDF-1.4 fluxo real', 'utf8').toString('base64')
      const chamadas: number[] = []
      const gatewayFactory = () => ({
        consultarTomadas: async (filtro: { nsu?: number | string }) => {
          const nsu = Number(filtro.nsu ?? 0)
          chamadas.push(nsu)
          if (nsu > 0) {
            return { status: 200, tomadas: [], raw: { simulado: false, semDados: true } }
          }
          const tomadas: TomadaConsultada[] = [
            {
              chaveAcesso: chaveEntrada,
              nsu: 1,
              numero: '101',
              competencia: '2026-11',
              emitenteNome: 'PRESTADOR EXTERNO LTDA',
              emitenteDocumento: PRESTADOR_EXTERNO,
              situacao: 'coletada',
              xmlBase64: Buffer.from(xmlEntrada, 'utf8').toString('base64'),
              pdfBase64: pdf,
            },
            {
              chaveAcesso: chaveSaida,
              nsu: 2,
              numero: '102',
              competencia: '2026-11',
              emitenteNome: 'EMPRESA ALFA LTDA',
              emitenteDocumento: EMPRESA_A.document,
              situacao: 'coletada',
              xmlBase64: Buffer.from(xmlSaida, 'utf8').toString('base64'),
              pdfBase64: pdf,
            },
          ]
          return { status: 200, tomadas, raw: { ultimoNSU: 2, simulado: false } }
        },
      })

      const deps = {
        getSettings: () =>
          ({
            nfseModuleEnabled: true,
            nfseRealTransportEnabled: true,
            nfseProductionEnabled: true,
            filesRoot: {
              path: root,
              canonicalPath: root,
              rootId: 'root-fluxo',
              validatedAt: now,
            },
          }) as never,
        isVaultUnlocked: () => true,
        audit: () => undefined,
        vault: { openPfx: () => Buffer.from('pfx'), openPfxPassword: () => 'senha' },
        gatewayFactory,
      }

      const primeira = await buscarTomadas(db, deps, { clientId: cliente.id })
      expect(primeira.encontradas).toBe(2)
      expect(primeira.novas).toBe(2)
      expect(primeira.direcoes).toEqual({ entrada: 1, saida: 1, indefinida: 0 })
      expect(primeira.nsuFinal).toBe(2)

      // Acervo canônico: documentos nas pastas ENTRADA e SAIDA.
      const pastasFiscais = readdirSync(
        path.join(
          root,
          cliente.name,
          'DEPARTAMENTOS',
          'DEPARTAMENTO FISCAL',
          'NOTAS FISCAIS',
          'NFS-e',
        ),
        { recursive: true },
      )
      expect(pastasFiscais.some((p) => String(p).includes('ENTRADA'))).toBe(true)
      expect(pastasFiscais.some((p) => String(p).includes('SAIDA'))).toBe(true)

      // Contadores da aba NFS-e (Todas/Entrada/Saída/Indefinida).
      expect(coletasRepo.countByDirecao(db)).toEqual({
        todas: 2,
        entrada: 1,
        saida: 1,
        indefinida: 0,
      })
      expect(coletasRepo.countByDirecao(db, cliente.id).todas).toBe(2)

      // Segunda coleta retoma do cursor persistido (não rebusca do zero).
      const segunda = await buscarTomadas(db, deps, { clientId: cliente.id })
      expect(segunda.nsuInicial).toBe(2)
      expect(segunda.novas).toBe(0)
      // 1ª coleta: página NSU 0 e confirmação NSU 2; 2ª coleta: parte do NSU 2.
      expect(chamadas).toEqual([0, 2, 2])
      expect(coletasRepo.countByDirecao(db).todas).toBe(2)
    } finally {
      close()
    }
  })
})
