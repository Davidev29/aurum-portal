import { describe, expect, it, vi } from 'vitest'
import type {
  CasoResumo,
  ContextoAcao,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'
import {
  criarVerificador,
  type VerificadorDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/verificador'
import {
  criarReconciliador,
  type ReconciliadorDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/reconciliador'
import {
  criarOraculoConciliacao,
  type OraculoDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/oraculo-conciliacao'

const AGORA = new Date('2026-12-19T12:00:00.000Z')
const MINUTO = 60_000
const HORA = 60 * MINUTO
const CHAVE = '35261112345678000199550030000012341000012340'

/** Instante fixo deslocado de `ms`: os especialistas só usam `contexto.agora`. */
function em(ms: number): string {
  return new Date(AGORA.getTime() + ms).toISOString()
}

const CASO: CasoResumo = {
  id: 'caso-1',
  tipo: 'chave',
  companyId: 'empresa-1',
  ambiente: 'producao',
  chaveAcesso: CHAVE,
  modelo: '55',
  competencia: null,
  direcao: 'SAIDA',
  estado: 'em_coleta',
  tentativas: 0,
  versao: 1,
}

type FatoOver = Partial<Omit<FatosDoCaso, 'caso'>> & { caso?: Partial<CasoResumo> }

/** Fatos completos (todos os campos do contrato) com override pontual. */
function fato(over: FatoOver = {}): FatosDoCaso {
  const { caso, ...resto } = over
  return {
    caso: { ...CASO, ...caso },
    agoraMs: AGORA.getTime(),
    documento: null,
    filaChave: null,
    competencia: null,
    statusCheck: null,
    ultimaFalha: null,
    janela: { bloqueadoAte: null, cotaRestante: null },
    leaseLivre: true,
    censoAberto: 0,
    cnpjConsulta: null,
    ipPortal: null,
    certificadoId: null,
    ...resto,
  }
}

function contexto(): ContextoAcao {
  return {
    agora: AGORA,
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 7, certificadoId: 'cert-1', dono: 'teste' },
  }
}

// ---------------------------------------------------------------------------
// Verificador
// ---------------------------------------------------------------------------

type DocumentoLido = { status: string; xmlPath: string | null; xmlHash: string | null }

function documento(over: Partial<DocumentoLido> = {}): DocumentoLido {
  return { status: 'COMPLETO', xmlPath: '/acervo/nota.xml', xmlHash: 'hash-ok', ...over }
}

function depsVerificador(over: Partial<VerificadorDeps> = {}): VerificadorDeps {
  return {
    lerDocumento: () => documento(),
    existeArquivo: () => true,
    hashArquivo: () => 'hash-ok',
    ...over,
  }
}

describe('especialista verificador', () => {
  it('declara o id do contrato e pode agir', () => {
    const verificador = criarVerificador(depsVerificador())
    expect(verificador.id).toBe('verificador')
    expect(verificador.podeAgir(fato())).toBe(true)
  })

  it('sem chave de acesso apenas progride e nem lê o documento', async () => {
    const lerDocumento = vi.fn((_companyId: string, _chaveAcesso: string): DocumentoLido | null =>
      documento(),
    )
    const verificador = criarVerificador(depsVerificador({ lerDocumento }))
    const desfecho = await verificador.agir(fato({ caso: { chaveAcesso: null } }), contexto())
    expect(desfecho).toEqual({ tipo: 'progresso', motivo: 'sem-chave', proximoEm: em(HORA) })
    expect(lerDocumento).not.toHaveBeenCalled()
  })

  it('delega a aquisição quando não há documento', async () => {
    const verificador = criarVerificador(depsVerificador({ lerDocumento: () => null }))
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'delegar', para: 'aquisicao-xml', motivo: 'sem-documento' })
  })

  it('não confia na projeção velha de fatos.documento', async () => {
    const existeArquivo = vi.fn((_caminho: string) => true)
    const verificador = criarVerificador(
      depsVerificador({ lerDocumento: () => null, existeArquivo }),
    )
    const desfecho = await verificador.agir(
      fato({ documento: { status: 'COMPLETO', xmlPath: '/acervo/nota.xml' } }),
      contexto(),
    )
    expect(desfecho).toEqual({ tipo: 'delegar', para: 'aquisicao-xml', motivo: 'sem-documento' })
    expect(existeArquivo).not.toHaveBeenCalled()
  })

  it('lê o documento pela empresa e chave do caso', async () => {
    const lerDocumento = vi.fn((_companyId: string, _chaveAcesso: string): DocumentoLido | null =>
      documento(),
    )
    const verificador = criarVerificador(depsVerificador({ lerDocumento }))
    await verificador.agir(fato(), contexto())
    expect(lerDocumento).toHaveBeenCalledWith('empresa-1', CHAVE)
  })

  it('resolve cancelada com cStat de cancelamento no protocolo', async () => {
    const protocolo = vi.fn((_companyId: string, _chaveAcesso: string) => ({
      cstat: '101',
      nprot: '135260000000001',
    }))
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'CANCELADO', xmlPath: null }),
        protocolo,
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'terminal-com-evidencia' })
    expect(protocolo).toHaveBeenCalledWith('empresa-1', CHAVE)
  })

  it('resolve denegada com cStat de denegação no protocolo', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'DENEGADO', xmlPath: null }),
        protocolo: () => ({ cstat: '301', nprot: null }),
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'terminal-com-evidencia' })
  })

  it('resolve terminal com xmlPath mesmo sem protocolo disponível', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'CANCELADO', xmlPath: '/acervo/nota.xml' }),
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'terminal-com-evidencia' })
  })

  it('resolve terminal com xmlPath quando o protocolo vem nulo', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'DENEGADO', xmlPath: '/acervo/nota.xml' }),
        protocolo: () => null,
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'terminal-com-evidencia' })
  })

  it('delega ao reconciliador quando o terminal não tem evidência', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'CANCELADO', xmlPath: null }),
        protocolo: () => ({ cstat: '100', nprot: '135260000000002' }),
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'delegar',
      para: 'reconciliador',
      motivo: 'terminal-sem-evidencia',
    })
  })

  it('delega ao reconciliador quando o protocolo é nulo e não há xmlPath', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ status: 'DENEGADO', xmlPath: null }),
        protocolo: () => null,
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'delegar',
      para: 'reconciliador',
      motivo: 'terminal-sem-evidencia',
    })
  })

  it('delega a aquisição quando COMPLETO não tem xmlPath', async () => {
    const verificador = criarVerificador(
      depsVerificador({ lerDocumento: () => documento({ xmlPath: null }) }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'delegar', para: 'aquisicao-xml', motivo: 'xml-ausente' })
  })

  it('delega a aquisição quando o arquivo do XML não existe', async () => {
    const existeArquivo = vi.fn((_caminho: string) => false)
    const verificador = criarVerificador(depsVerificador({ existeArquivo }))
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'delegar', para: 'aquisicao-xml', motivo: 'arquivo-ausente' })
    expect(existeArquivo).toHaveBeenCalledWith('/acervo/nota.xml')
  })

  it('falha permanente quando o hash do arquivo é nulo', async () => {
    const verificador = criarVerificador(depsVerificador({ hashArquivo: () => null }))
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-divergente' })
  })

  it('falha permanente quando o hash do arquivo diverge do gravado', async () => {
    const hashArquivo = vi.fn((_caminho: string) => 'hash-do-disco')
    const verificador = criarVerificador(depsVerificador({ hashArquivo }))
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-divergente' })
    expect(hashArquivo).toHaveBeenCalledWith('/acervo/nota.xml')
  })

  it('falha permanente quando o hash gravado é nulo', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ xmlHash: null }),
        hashArquivo: () => 'hash-do-disco',
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-divergente' })
  })

  it('resolve com xml-verificado quando o hash recomputado confere', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => documento({ xmlHash: 'hash-ok' }),
        hashArquivo: () => 'hash-ok',
      }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'xml-verificado' })
  })

  it('progride quando o status ainda não é terminal', async () => {
    const verificador = criarVerificador(
      depsVerificador({ lerDocumento: () => documento({ status: 'COLETANDO' }) }),
    )
    const desfecho = await verificador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'progresso',
      motivo: 'status-nao-terminal',
      proximoEm: em(HORA),
    })
  })

  it('não lança quando lerDocumento lança', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        lerDocumento: () => {
          throw new Error('banco fora')
        },
      }),
    )
    await expect(verificador.agir(fato(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'banco fora',
    })
  })

  it('não lança quando hashArquivo lança', async () => {
    const verificador = criarVerificador(
      depsVerificador({
        hashArquivo: () => {
          throw new Error('disco ilegível')
        },
      }),
    )
    await expect(verificador.agir(fato(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'disco ilegível',
    })
  })
})

// ---------------------------------------------------------------------------
// Reconciliador
// ---------------------------------------------------------------------------

function depsReconciliador(over: Partial<ReconciliadorDeps> = {}): ReconciliadorDeps {
  return {
    reparar: async () => ({ divergencias: 0, corrigidas: 0, estacionadas: 0 }),
    ...over,
  }
}

describe('especialista reconciliador', () => {
  it('declara o id do contrato e pode agir', () => {
    const reconciliador = criarReconciliador(depsReconciliador())
    expect(reconciliador.id).toBe('reconciliador')
    expect(reconciliador.podeAgir(fato())).toBe(true)
  })

  it('estaciona por 1 h quando há divergência sem correção nem estacionamento', async () => {
    const reconciliador = criarReconciliador(
      depsReconciliador({
        reparar: async () => ({ divergencias: 2, corrigidas: 1, estacionadas: 0 }),
      }),
    )
    const desfecho = await reconciliador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'reconciliacao-pendente',
      recheckEm: em(HORA),
    })
  })

  it('prioriza a pendência de reconciliação sobre a projeção divergente', async () => {
    const reconciliador = criarReconciliador(
      depsReconciliador({
        reparar: async () => ({ divergencias: 3, corrigidas: 1, estacionadas: 1 }),
      }),
    )
    const desfecho = await reconciliador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'reconciliacao-pendente',
      recheckEm: em(HORA),
    })
  })

  it('estaciona por 2 h quando tudo foi contabilizado mas algo ficou estacionado', async () => {
    const reconciliador = criarReconciliador(
      depsReconciliador({
        reparar: async () => ({ divergencias: 2, corrigidas: 1, estacionadas: 1 }),
      }),
    )
    const desfecho = await reconciliador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'projecao-divergente',
      recheckEm: em(2 * HORA),
    })
  })

  it('progride por 15 min quando todas as divergências foram corrigidas', async () => {
    const reconciliador = criarReconciliador(
      depsReconciliador({
        reparar: async () => ({ divergencias: 2, corrigidas: 2, estacionadas: 0 }),
      }),
    )
    const desfecho = await reconciliador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'progresso',
      motivo: 'projecao-conferida',
      proximoEm: em(15 * MINUTO),
    })
  })

  it('progride por 15 min quando não há divergência alguma', async () => {
    const reconciliador = criarReconciliador(depsReconciliador())
    const desfecho = await reconciliador.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'progresso',
      motivo: 'projecao-conferida',
      proximoEm: em(15 * MINUTO),
    })
  })

  it('não lança quando reparar rejeita', async () => {
    const reconciliador = criarReconciliador(
      depsReconciliador({
        reparar: async () => {
          throw new Error('projeção indisponível')
        },
      }),
    )
    await expect(reconciliador.agir(fato(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'projeção indisponível',
    })
  })

  it('não lança quando reparar lança de forma síncrona', async () => {
    const reconciliador = criarReconciliador({
      reparar: () => {
        throw new Error('síncrono')
      },
    })
    await expect(reconciliador.agir(fato(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'síncrono',
    })
  })
})

// ---------------------------------------------------------------------------
// Oráculo de conciliação
// ---------------------------------------------------------------------------

type Consulta = { esperado: number; extraido: number; fonte: 'indicadores' | 'listagem' } | null

function depsOraculo(over: Partial<OraculoDeps> = {}): OraculoDeps {
  return {
    consultar: async () => ({ esperado: 10, extraido: 10, fonte: 'indicadores' }),
    ...over,
  }
}

function casoCompetencia(over: Partial<CasoResumo> = {}): FatosDoCaso {
  return fato({
    caso: {
      tipo: 'competencia',
      chaveAcesso: null,
      competencia: '2026-11',
      ...over,
    },
  })
}

describe('especialista oráculo de conciliação', () => {
  it('declara o id do contrato e pode agir', () => {
    const oraculo = criarOraculoConciliacao(depsOraculo())
    expect(oraculo.id).toBe('oraculo-conciliacao')
    expect(oraculo.podeAgir(casoCompetencia())).toBe(true)
  })

  it('estaciona por 1 h quando o caso não é de competência', async () => {
    const consultar = vi.fn(
      async (_input: {
        companyId: string
        modelo: string
        competencia: string
        direcao: string
      }): Promise<Consulta> => ({ esperado: 1, extraido: 1, fonte: 'indicadores' }),
    )
    const oraculo = criarOraculoConciliacao(depsOraculo({ consultar }))
    const desfecho = await oraculo.agir(fato(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'tipo-incorreto',
      recheckEm: em(HORA),
    })
    expect(consultar).not.toHaveBeenCalled()
  })

  it('aguarda 24 h quando o oráculo está indisponível', async () => {
    const oraculo = criarOraculoConciliacao(depsOraculo({ consultar: async () => null }))
    const desfecho = await oraculo.agir(casoCompetencia(), contexto())
    expect(desfecho).toEqual({
      tipo: 'aguardar',
      motivo: 'oraculo-indisponivel',
      proximoEm: em(24 * HORA),
    })
  })

  it('falha permanente quando o extraído é maior que o oráculo (nunca corrige em silêncio)', async () => {
    const oraculo = criarOraculoConciliacao(
      depsOraculo({
        consultar: async () => ({ esperado: 9, extraido: 10, fonte: 'indicadores' }),
      }),
    )
    const desfecho = await oraculo.agir(casoCompetencia(), contexto())
    expect(desfecho).toEqual({
      tipo: 'falha',
      classe: 'PERMANENTE',
      erro: 'extraido-maior-que-oraculo',
    })
  })

  it('progride por 2 h reabrindo só a janela faltante quando o extraído é menor', async () => {
    const oraculo = criarOraculoConciliacao(
      depsOraculo({
        consultar: async () => ({ esperado: 10, extraido: 9, fonte: 'listagem' }),
      }),
    )
    const desfecho = await oraculo.agir(casoCompetencia(), contexto())
    expect(desfecho).toEqual({
      tipo: 'progresso',
      motivo: 'janela-faltante',
      proximoEm: em(2 * HORA),
    })
  })

  it('progride por 30 min quando o oráculo confere', async () => {
    const oraculo = criarOraculoConciliacao(
      depsOraculo({
        consultar: async () => ({ esperado: 10, extraido: 10, fonte: 'indicadores' }),
      }),
    )
    const desfecho = await oraculo.agir(casoCompetencia(), contexto())
    expect(desfecho).toEqual({
      tipo: 'progresso',
      motivo: 'oraculo-conferido',
      proximoEm: em(30 * MINUTO),
    })
  })

  it('consulta com os dados do caso e direção SAIDA por padrão', async () => {
    const consultar = vi.fn(
      async (_input: {
        companyId: string
        modelo: string
        competencia: string
        direcao: string
      }): Promise<Consulta> => ({ esperado: 1, extraido: 1, fonte: 'indicadores' }),
    )
    const oraculo = criarOraculoConciliacao(depsOraculo({ consultar }))
    await oraculo.agir(casoCompetencia({ direcao: null }), contexto())
    expect(consultar).toHaveBeenCalledWith({
      companyId: 'empresa-1',
      modelo: '55',
      competencia: '2026-11',
      direcao: 'SAIDA',
    })
  })

  it('não lança quando consultar rejeita', async () => {
    const oraculo = criarOraculoConciliacao(
      depsOraculo({
        consultar: async () => {
          throw new Error('oráculo caiu')
        },
      }),
    )
    await expect(oraculo.agir(casoCompetencia(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'oráculo caiu',
    })
  })

  it('nunca retorna resolvido em nenhum ramo', async () => {
    const cenarios: Array<{ fatos: FatosDoCaso; deps: OraculoDeps }> = [
      { fatos: fato(), deps: depsOraculo() },
      { fatos: casoCompetencia(), deps: depsOraculo({ consultar: async () => null }) },
      {
        fatos: casoCompetencia(),
        deps: depsOraculo({
          consultar: async () => ({ esperado: 1, extraido: 2, fonte: 'indicadores' }),
        }),
      },
      {
        fatos: casoCompetencia(),
        deps: depsOraculo({
          consultar: async () => ({ esperado: 2, extraido: 1, fonte: 'indicadores' }),
        }),
      },
      {
        fatos: casoCompetencia(),
        deps: depsOraculo({
          consultar: async () => ({ esperado: 2, extraido: 2, fonte: 'indicadores' }),
        }),
      },
      {
        fatos: casoCompetencia(),
        deps: depsOraculo({
          consultar: async () => {
            throw new Error('indisponível')
          },
        }),
      },
    ]

    for (const cenario of cenarios) {
      const desfecho = await criarOraculoConciliacao(cenario.deps).agir(cenario.fatos, contexto())
      expect(desfecho.tipo).not.toBe('resolvido')
    }
  })
})
