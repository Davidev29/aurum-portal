import { describe, expect, it, vi } from 'vitest'
import {
  classePorMensagem,
  criarColetaCompetencias,
} from '../../electron/main/dfe/orquestrador/especialistas/coleta-competencias'
import type { ColetaCompetenciasDeps } from '../../electron/main/dfe/orquestrador/especialistas/coleta-competencias'
import { DESFECHOS_PERSISTIDOS } from '../../electron/main/dfe/orquestrador/tipos'
import type { ContextoAcao, FatosDoCaso } from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = new Date('2026-12-19T12:00:00.000Z')

type Resumo = Awaited<ReturnType<ColetaCompetenciasDeps['processar']>>

function resumo(sobre: Partial<Resumo> = {}): Resumo {
  return { processados: 0, chaves: 0, erros: 0, porEmpresa: [], ...sobre }
}

type SobreFatos = Omit<Partial<FatosDoCaso>, 'caso'> & { caso?: Partial<FatosDoCaso['caso']> }

function fatos(sobre: SobreFatos = {}): FatosDoCaso {
  const base: FatosDoCaso = {
    caso: {
      id: 'caso-1',
      tipo: 'competencia',
      companyId: 'empresa-1',
      ambiente: 'homologacao',
      chaveAcesso: null,
      modelo: '55',
      competencia: '2026-11',
      direcao: 'SAIDA',
      estado: 'em_coleta',
      tentativas: 1,
      versao: 1,
    },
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
    certificadoId: 'cert-1',
  }
  return { ...base, ...sobre, caso: { ...base.caso, ...(sobre.caso ?? {}) } }
}

function contexto(agora: Date = AGORA): ContextoAcao {
  return {
    agora,
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 1, certificadoId: 'cert-1', dono: 'teste' },
  }
}

describe('especialista coleta-competencias', () => {
  it('declara identidade e só pode agir em caso de competência', () => {
    const especialista = criarColetaCompetencias({ processar: async () => resumo() })
    expect(especialista.id).toBe('coleta-competencias')
    expect(especialista.versao).toBe('1')
    expect(especialista.podeAgir(fatos())).toBe(true)
    expect(especialista.podeAgir(fatos({ caso: { tipo: 'chave' } }))).toBe(false)
  })

  it('tipo incorreto estaciona por 1 h sem chamar a dependência', async () => {
    const processar = vi.fn(async () => resumo())
    const desfecho = await criarColetaCompetencias({ processar }).agir(
      fatos({ caso: { tipo: 'chave' } }),
      contexto(),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'tipo-incorreto',
      recheckEm: '2026-12-19T13:00:00.000Z',
    })
    expect(processar).not.toHaveBeenCalled()
  })

  it('consulta uma única empresa e, com chaves, progride em 30 min', async () => {
    const processar = vi.fn(async () =>
      resumo({
        processados: 1,
        chaves: 2,
        porEmpresa: [{ companyId: 'empresa-1', erro: null }],
      }),
    )
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' })
    expect(processar).toHaveBeenCalledTimes(1)
    expect(processar).toHaveBeenCalledWith({ companyIds: ['empresa-1'], limite: 1 })
  })

  it('erro da empresa vira falha com classe inferida', async () => {
    const processar = async () =>
      resumo({ porEmpresa: [{ companyId: 'empresa-1', erro: 'captcha na página' }] })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'CAPTCHA', erro: 'captcha na página' })
    expect(DESFECHOS_PERSISTIDOS).toContain(desfecho.tipo)
  })

  it('ignora erro de outra empresa no resumo', async () => {
    const processar = async () =>
      resumo({ chaves: 1, porEmpresa: [{ companyId: 'empresa-2', erro: 'captcha' }] })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: '2026-12-19T12:30:00.000Z' })
  })

  it('sem chaves e sem erro estaciona sem-dados por 24 h', async () => {
    const desfecho = await criarColetaCompetencias({ processar: async () => resumo() }).agir(
      fatos(),
      contexto(),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'sem-dados',
      recheckEm: '2026-12-20T12:00:00.000Z',
    })
  })

  it('empresa em recuperação em espera agenda o prazo exato, não 24 h', async () => {
    const processar = async () => resumo({ adiadas: 2, proximaEm: '2026-12-19T12:05:00.000Z' })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'aguardar',
      motivo: 'recuperacao-em-espera',
      proximoEm: '2026-12-19T12:05:00.000Z',
    })
  })

  it('sem-dados encerrado pelo runner estaciona por 24 h como sem-dados', async () => {
    const processar = async () => resumo({ semDados: 3 })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'sem-dados',
      recheckEm: '2026-12-20T12:00:00.000Z',
    })
  })

  it('nada devido mas com retomada futura agenda o prazo exato, não 24 h', async () => {
    const processar = async () => resumo({ processados: 0, proximaEm: '2026-12-19T12:05:00.000Z' })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'aguardar',
      motivo: 'proxima-retomada',
      proximoEm: '2026-12-19T12:05:00.000Z',
    })
  })

  it('retomada no passado nunca vira laço quente: piso de 1 min', async () => {
    const processar = async () => resumo({ proximaEm: '2026-12-19T11:00:00.000Z' })
    const desfecho = await criarColetaCompetencias({ processar }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'aguardar',
      motivo: 'proxima-retomada',
      proximoEm: '2026-12-19T12:01:00.000Z',
    })
  })

  it('agenda a partir de contexto.agora, nunca do relógio real', async () => {
    const outroAgora = new Date('2026-01-02T03:04:05.000Z')
    const desfecho = await criarColetaCompetencias({ processar: async () => resumo() }).agir(
      fatos(),
      contexto(outroAgora),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'sem-dados',
      recheckEm: '2026-01-03T03:04:05.000Z',
    })
  })

  it('nunca lança: rejeição da dependência vira falha DESCONHECIDO', async () => {
    const processar = async (): Promise<Resumo> => {
      throw new Error('banco fora do ar')
    }
    await expect(criarColetaCompetencias({ processar }).agir(fatos(), contexto())).resolves.toEqual(
      { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'banco fora do ar' },
    )
  })

  it('nunca lança: valor lançado que não é Error também vira texto', async () => {
    const processar = async (): Promise<Resumo> => {
      throw 'sem conexão'
    }
    await expect(criarColetaCompetencias({ processar }).agir(fatos(), contexto())).resolves.toEqual(
      { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'sem conexão' },
    )
  })
})

describe('classePorMensagem', () => {
  it.each([
    ['captcha', 'CAPTCHA'],
    ['robô na tela', 'CAPTCHA'],
    ['certificado expirado', 'CERTIFICADO'],
    ['sessão expirada', 'SESSAO'],
    ['login necessário', 'SESSAO'],
    ['Bearer ausente', 'SESSAO'],
    ['SSO morto', 'SESSAO'],
    ['tempo esgotado', 'DESCONHECIDO'],
  ] as const)('"%s" vira %s', (mensagem, classe) => {
    expect(classePorMensagem(mensagem)).toBe(classe)
  })
})
