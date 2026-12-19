import { describe, expect, it, vi } from 'vitest'
import { criarSessaoSiga } from '../../electron/main/dfe/orquestrador/especialistas/sessao-siga'
import type { SessaoSigaDeps } from '../../electron/main/dfe/orquestrador/especialistas/sessao-siga'
import { DESFECHOS_PERSISTIDOS } from '../../electron/main/dfe/orquestrador/tipos'
import type {
  CasoEstado,
  ContextoAcao,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = new Date('2026-12-19T12:00:00.000Z')

type EstadoSessao = Awaited<ReturnType<SessaoSigaDeps['estado']>>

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

function contexto(): ContextoAcao {
  return {
    agora: AGORA,
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 1, certificadoId: 'cert-1', dono: 'teste' },
  }
}

describe('especialista sessao-siga', () => {
  it('declara identidade', () => {
    const especialista = criarSessaoSiga({ estado: async () => ({ status: 'sem-sessao' }) })
    expect(especialista.id).toBe('sessao-siga')
    expect(especialista.versao).toBe('1')
  })

  it.each(['novo', 'em_coleta', 'aguardando_janela', 'estacionado'] as const)(
    'pode agir em caso ativo (%s)',
    (estado: CasoEstado) => {
      const especialista = criarSessaoSiga({ estado: async () => ({ status: 'sem-sessao' }) })
      expect(especialista.podeAgir(fatos({ caso: { estado } }))).toBe(true)
    },
  )

  it.each(['resolvido', 'fundido', 'cancelado'] as const)(
    'não age em caso terminal (%s)',
    (estado: CasoEstado) => {
      const especialista = criarSessaoSiga({ estado: async () => ({ status: 'sem-sessao' }) })
      expect(especialista.podeAgir(fatos({ caso: { estado } }))).toBe(false)
    },
  )

  it('sessão autenticada progride em 5 min', async () => {
    const estado = vi.fn(async () => ({ status: 'authenticated' as const }))
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: '2026-12-19T12:05:00.000Z' })
    expect(estado).toHaveBeenCalledWith('empresa-1')
  })

  it('desafio manual estaciona por 24 h', async () => {
    const estado = async (): Promise<EstadoSessao> => ({ status: 'manual' })
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'desafio-do-portal',
      recheckEm: '2026-12-20T12:00:00.000Z',
    })
  })

  it('erro de certificado vira falha CERTIFICADO', async () => {
    const estado = async (): Promise<EstadoSessao> => ({
      status: 'error',
      motivo: 'certificado expirado',
    })
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'falha',
      classe: 'CERTIFICADO',
      erro: 'certificado expirado',
    })
  })

  it('outro erro de sessão vira falha SESSAO', async () => {
    const estado = async (): Promise<EstadoSessao> => ({
      status: 'error',
      motivo: 'login não concluído',
    })
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'SESSAO', erro: 'login não concluído' })
  })

  it('erro sem motivo vira falha SESSAO com motivo padrão', async () => {
    const estado = async (): Promise<EstadoSessao> => ({ status: 'error' })
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'SESSAO', erro: 'erro-de-sessao' })
  })

  it('sem sessão progride: a coleta é quem abre a sessão, nunca este especialista', async () => {
    const estado = vi.fn(async () => ({ status: 'sem-sessao' as const }))
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: '2026-12-19T12:05:00.000Z' })
    expect(estado).toHaveBeenCalledTimes(1)
  })

  it('nunca lança: rejeição da dependência vira falha DESCONHECIDO', async () => {
    const estado = async (): Promise<EstadoSessao> => {
      throw new Error('session manager indisponível')
    }
    await expect(criarSessaoSiga({ estado }).agir(fatos(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'session manager indisponível',
    })
  })

  it('vocabulário: desafio do portal nunca resolve o caso', async () => {
    const estado = async (): Promise<EstadoSessao> => ({ status: 'manual' })
    const desfecho = await criarSessaoSiga({ estado }).agir(fatos(), contexto())
    expect(DESFECHOS_PERSISTIDOS).toContain(desfecho.tipo)
    expect(desfecho.tipo).not.toBe('resolvido')
    expect(desfecho).toMatchObject({ tipo: 'estacionar', motivo: 'desafio-do-portal' })
  })
})
