import { describe, expect, it } from 'vitest'
import { criarVerificacaoStatus } from '../../electron/main/dfe/orquestrador/especialistas/verificacao-status'
import { DESFECHOS_PERSISTIDOS } from '../../electron/main/dfe/orquestrador/tipos'
import type { ContextoAcao, FatosDoCaso } from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = new Date('2026-12-19T12:00:00.000Z')

function fatos(sobre: Partial<FatosDoCaso> = {}): FatosDoCaso {
  const base: FatosDoCaso = {
    caso: {
      id: 'caso-1',
      tipo: 'chave',
      companyId: 'empresa-1',
      ambiente: 'producao',
      chaveAcesso: '35261112345678000199550030000012341000012340',
      modelo: '55',
      competencia: null,
      direcao: null,
      estado: 'em_coleta',
      tentativas: 1,
      versao: 1,
    },
    agoraMs: AGORA.getTime(),
    documento: { status: 'COLETANDO', xmlPath: null },
    filaChave: null,
    competencia: null,
    statusCheck: { situacao: 'pendente', proximaConsultaAt: null },
    ultimaFalha: null,
    janela: { bloqueadoAte: null, cotaRestante: null },
    leaseLivre: true,
    censoAberto: 0,
    cnpjConsulta: '12345678000199',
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

describe('especialista verificacao-status', () => {
  it('declara identidade e só age em caso de chave', () => {
    const especialista = criarVerificacaoStatus({ processarStatus: async () => null })
    expect(especialista.id).toBe('verificacao-status')
    expect(especialista.versao).toBe('1')
    expect(especialista.podeAgir(fatos())).toBe(true)
    const base = fatos()
    expect(
      especialista.podeAgir({
        ...base,
        caso: { ...base.caso, tipo: 'competencia', chaveAcesso: null, competencia: '2026-11' },
      }),
    ).toBe(false)
  })

  it.each([
    ['autorizada', 'progresso', 'status-autorizada'],
    ['cancelada', 'progresso', 'status-cancelada'],
    ['denegada', 'progresso', 'status-denegada'],
    ['inexistente', 'progresso', 'status-inexistente'],
    ['bloqueada', 'aguardar', 'bloqueada'],
    ['consultando', 'aguardar', 'status-em-consulta'],
    ['pendente', 'aguardar', 'status-pendente'],
    ['erro', 'falha', undefined],
  ] as const)('traduz %s em %s', async (situacao, tipo, motivo) => {
    const especialista = criarVerificacaoStatus({
      processarStatus: async () => ({ situacao }),
    })
    const desfecho = await especialista.agir(fatos(), contexto())
    expect(desfecho.tipo).toBe(tipo)
    if (motivo && desfecho.tipo !== 'falha' && desfecho.tipo !== 'resolvido') {
      if ('motivo' in desfecho) expect(desfecho.motivo).toContain(motivo.slice(0, 8))
    }
    expect(DESFECHOS_PERSISTIDOS).toContain(desfecho.tipo)
  })

  it('classifica erro de captcha, certificado e sessão', async () => {
    const casos = [
      ['A página exige captcha', 'CAPTCHA'],
      ['certificado expirado', 'CERTIFICADO'],
      ['sessão expirada no SSO', 'SESSAO'],
      ['consumo indevido 656', 'THROTTLE'],
      ['qualquer coisa', 'DESCONHECIDO'],
    ] as const
    for (const [detalhe, esperado] of casos) {
      const especialista = criarVerificacaoStatus({
        processarStatus: async () => ({ situacao: 'erro', detalhe }),
      })
      const desfecho = await especialista.agir(fatos(), contexto())
      expect(desfecho).toMatchObject({ tipo: 'falha', classe: esperado })
    }
  })

  it('nunca lança e nunca retorna resolvido', async () => {
    const especialista = criarVerificacaoStatus({
      processarStatus: async () => {
        throw new Error('rede caiu')
      },
    })
    const desfecho = await especialista.agir(fatos(), contexto())
    expect(desfecho).toMatchObject({ tipo: 'falha', classe: 'DESCONHECIDO' })
    expect(desfecho.tipo).not.toBe('resolvido')
  })
})
