import { afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { executarTick } from '../../electron/main/dfe/orquestrador/despachante'
import { criarRegistro } from '../../electron/main/dfe/orquestrador/registro-especialistas'
import { caminhoDeTransicoes } from '../../electron/main/dfe/orquestrador/politica'
import type {
  Desfecho,
  Especialista,
  EspecialistaId,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import * as censoRepo from '../../electron/main/dfe/repositories/dfe-erro-censo'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import * as leaseRepo from '../../electron/main/dfe/repositories/dfe-leases'
import * as orcamentoRepo from '../../electron/main/dfe/repositories/dfe-orcamentos'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const IP = '203.0.113.7'
const NOW = '2026-12-19T12:00:00.000Z'

function setup() {
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  chaveJobsRepo.enqueue(db, {
    companyId: client.id,
    cnpj: CNPJ,
    chaves: [CHAVE],
    origem: 'teste',
  })
  return { db, close, client }
}

function fake(id: EspecialistaId, desfecho: Desfecho, chamadas: FatosDoCaso[]): Especialista {
  return {
    id,
    versao: 'teste',
    podeAgir: () => true,
    agir: async (fatos) => {
      chamadas.push(fatos)
      return desfecho
    },
  }
}

function deps(db: ReturnType<typeof setup>['db'], especialistas: Especialista[], agoraIso = NOW) {
  return {
    db,
    especialistas: criarRegistro(especialistas),
    agora: () => new Date(agoraIso),
    ipPortal: () => IP,
    maxCasosPorTick: 10,
    leaseTtlMs: 10 * 60_000,
    prazoAcaoMs: 5 * 60_000,
    dono: 'teste',
    // O default do app é shadow; estes testes exercitam o despacho real.
    modo: 'on' as const,
  }
}

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

describe('despachante do orquestrador', () => {
  it('materializa a fila, despacha uma vez e agenda o próximo passo', async () => {
    const { db, close } = setup()
    cleanup = close
    const chamadas: FatosDoCaso[] = []
    const resumo = await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' },
          chamadas,
        ),
      ]),
    )
    expect(resumo.erros).toEqual([])
    expect(chamadas).toHaveLength(1)
    const casos = casoRepo.listarAtivos(db)
    expect(casos).toHaveLength(1)
    expect(casos[0]!.estado).toBe('em_coleta')
    expect(casos[0]!.proximoEm).toBe('2026-12-19T12:30:00.000Z')
  })

  it('não despacha antes do próximo passo agendado', async () => {
    const { db, close } = setup()
    cleanup = close
    const chamadas: FatosDoCaso[] = []
    await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' },
          chamadas,
        ),
      ]),
    )
    await executarTick(
      deps(
        db,
        [
          fake(
            'aquisicao-xml',
            { tipo: 'progresso', proximoEm: '2026-12-19T13:00:00.000Z' },
            chamadas,
          ),
        ],
        '2026-12-19T12:10:00.000Z',
      ),
    )
    expect(chamadas).toHaveLength(1)
  })

  it('estaciona com motivo e recheck quando o especialista pede', async () => {
    const { db, close } = setup()
    cleanup = close
    await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'estacionar', motivo: 'captcha', recheckEm: '2026-12-20T12:00:00.000Z' },
          [],
        ),
      ]),
    )
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.motivo).toBe('captcha')
    expect(caso.proximoEm).toBe('2026-12-20T12:00:00.000Z')
  })

  it('não invoca o especialista quando o orçamento da dimensão esgotou', async () => {
    const { db, close } = setup()
    cleanup = close
    orcamentoRepo.garantir(db, { dimensao: 'sefaz', chave: CNPJ, limite: 1, agoraIso: NOW })
    expect(
      orcamentoRepo.reservar(db, { dimensao: 'sefaz', chave: CNPJ, n: 1, agoraIso: NOW }).ok,
    ).toBe(true)
    const chamadas: FatosDoCaso[] = []
    await executarTick(
      deps(db, [fake('aquisicao-xml', { tipo: 'progresso', proximoEm: NOW }, chamadas)]),
    )
    expect(chamadas).toHaveLength(0)
    expect(casoRepo.listarAtivos(db)[0]!.motivo).toContain('orcamento')
  })

  it('não invoca o especialista quando outra lane detém o lease do certificado', async () => {
    const { db, close, client } = setup()
    cleanup = close
    leaseRepo.adquirir(db, {
      dimensao: 'certificado',
      chave: `empresa:${client.id}`,
      dono: 'outra-lane',
      agoraIso: NOW,
      ttlMs: 10 * 60_000,
    })
    const chamadas: FatosDoCaso[] = []
    await executarTick(
      deps(db, [fake('aquisicao-xml', { tipo: 'progresso', proximoEm: NOW }, chamadas)]),
    )
    expect(chamadas).toHaveLength(0)
    expect(casoRepo.listarAtivos(db)[0]!.motivo).toBe('lease-ocupado')
  })

  it('retoma o caso quando o lease de um dono morto expirou', async () => {
    const { db, close, client } = setup()
    cleanup = close
    const chamadas: FatosDoCaso[] = []
    await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'progresso', proximoEm: '2026-12-19T12:01:00.000Z' },
          chamadas,
        ),
      ]),
    )
    const caso = casoRepo.listarAtivos(db)[0]!
    // Crash simulado: o dono anterior tomou o caso e o lease e não os liberou.
    casoRepo.claim(db, caso.id, caso.versao, NOW)
    leaseRepo.adquirir(db, {
      dimensao: 'certificado',
      chave: `empresa:${client.id}`,
      dono: 'processo-morto',
      agoraIso: NOW,
      ttlMs: 1_000,
    })
    const resumo2 = await executarTick(
      deps(
        db,
        [
          fake(
            'aquisicao-xml',
            { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' },
            chamadas,
          ),
        ],
        '2026-12-19T12:02:00.000Z',
      ),
    )
    expect(resumo2.erros).toEqual([])
    expect(resumo2.casos).toBe(1)
    expect(resumo2).toMatchObject({ despachados: 1 })
    expect(chamadas).toHaveLength(2)
  })

  it('falha desconhecida vai ao censo e nunca vira terminal silencioso', async () => {
    const { db, close } = setup()
    cleanup = close
    const resumo = await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'resposta inesperada 418' },
          [],
        ),
      ]),
    )
    expect(resumo.erros).toEqual([])
    expect(censoRepo.contarAbertos(db)).toBeGreaterThan(0)
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.proximoEm > NOW).toBe(true)
  })

  it('sem modo explícito o default é shadow: materializa mas não invoca', async () => {
    const { db, close } = setup()
    cleanup = close
    const chamadas: FatosDoCaso[] = []
    const resumo = await executarTick({
      ...deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' },
          chamadas,
        ),
      ]),
      modo: undefined,
    })
    expect(chamadas).toHaveLength(0)
    expect(resumo.despachados).toBe(0)
    // A projeção continua sendo materializada no modo sombra.
    expect(casoRepo.listarAtivos(db)).toHaveLength(1)
  })

  it('honra podeAgir=false antes de invocar e estaciona com motivo nomeado', async () => {
    const { db, close } = setup()
    cleanup = close
    let invocacoes = 0
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => false,
      agir: async () => {
        invocacoes += 1
        return { tipo: 'progresso', proximoEm: NOW }
      },
    }
    const resumo = await executarTick(deps(db, [especialista]))
    expect(invocacoes).toBe(0)
    expect(resumo.estacionados).toBe(1)
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.motivo).toBe('pode-agir-negado:aquisicao-xml')
  })

  it('progresso nunca regride de ingerido para em_coleta', async () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    for (const passo of caminhoDeTransicoes('novo', 'ingerido')!) {
      const atual = casoRepo.getById(db, caso.id)!
      expect(
        casoRepo.aplicarTransicao(db, {
          id: atual.id,
          de: atual.estado,
          para: passo,
          versaoEsperada: atual.versao,
          agoraIso: NOW,
        }),
      ).toBe(true)
    }
    await executarTick(
      deps(db, [
        fake('aquisicao-xml', { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' }, []),
      ]),
    )
    const depois = casoRepo.getById(db, caso.id)!
    expect(depois.estado).toBe('ingerido')
    expect(depois.proximoEm).toBe('2026-12-19T12:30:00.000Z')
  })

  it('resolvido sem evidência não fecha: estaciona com motivo', async () => {
    const { db, close } = setup()
    cleanup = close
    await executarTick(
      deps(db, [
        fake('aquisicao-xml', { tipo: 'resolvido', evidencia: '   ' } as unknown as Desfecho, []),
      ]),
    )
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.motivo).toBe('resolvido-sem-evidencia')
  })

  it('estacionar sem motivo ganha motivo nomeado em vez de limbo', async () => {
    const { db, close } = setup()
    cleanup = close
    await executarTick(
      deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'estacionar', motivo: '  ', recheckEm: '2026-12-20T12:00:00.000Z' },
          [],
        ),
      ]),
    )
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.motivo).toBe('estacionado-sem-motivo')
  })

  it('sinal externo já abortado não invoca o especialista', async () => {
    const { db, close } = setup()
    cleanup = close
    const chamadas: FatosDoCaso[] = []
    const controlador = new AbortController()
    controlador.abort()
    await executarTick({
      ...deps(db, [
        fake(
          'aquisicao-xml',
          { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' },
          chamadas,
        ),
      ]),
      sinalAborto: controlador.signal,
    })
    expect(chamadas).toHaveLength(0)
    expect(casoRepo.listarAtivos(db)[0]!.motivo).toBe('acao-abortada')
  })

  it('perda de lease no meio da ação aborta e estaciona, sem aplicar progresso', async () => {
    const { db, close } = setup()
    cleanup = close
    let abortadoNoContexto = false
    const especialista: Especialista = {
      id: 'aquisicao-xml',
      versao: 'teste',
      podeAgir: () => true,
      agir: async (_fatos, contexto) => {
        // Outro dono toma os leases: o heartbeat não consegue mais renovar.
        db.run(sql`DELETE FROM dfe_leases`)
        await new Promise((resolve) => setTimeout(resolve, 60))
        abortadoNoContexto = contexto.sinalAborto.aborted
        return { tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' }
      },
    }
    const resumo = await executarTick({
      ...deps(db, [especialista]),
      leaseTtlMs: 60,
      heartbeatMs: 5,
      prazoAcaoMs: 5_000,
    })
    expect(abortadoNoContexto).toBe(true)
    expect(resumo.estacionados).toBe(1)
    const caso = casoRepo.listarAtivos(db)[0]!
    expect(caso.estado).toBe('estacionado')
    expect(caso.motivo).toBe('lease-perdido')
  })
})
