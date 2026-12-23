import { describe, expect, it, vi } from 'vitest'
import { criarAquisicaoXml } from '../../electron/main/dfe/orquestrador/especialistas/aquisicao-xml'
import type { AquisicaoXmlDeps } from '../../electron/main/dfe/orquestrador/especialistas/aquisicao-xml'
import { DESFECHOS_PERSISTIDOS } from '../../electron/main/dfe/orquestrador/tipos'
import type {
  ContextoAcao,
  Desfecho,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = new Date('2026-12-19T12:00:00.000Z')
const CHAVE = '1'.repeat(44)

type Resultado = Awaited<ReturnType<AquisicaoXmlDeps['processarChave']>>

type SobreFatos = Omit<Partial<FatosDoCaso>, 'caso'> & { caso?: Partial<FatosDoCaso['caso']> }

function fatos(sobre: SobreFatos = {}): FatosDoCaso {
  const base: FatosDoCaso = {
    caso: {
      id: 'caso-1',
      tipo: 'chave',
      companyId: 'empresa-1',
      ambiente: 'homologacao',
      chaveAcesso: CHAVE,
      modelo: '55',
      competencia: null,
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

const TABELA: Array<[string, string | undefined, Desfecho]> = [
  ['baixado', undefined, { tipo: 'progresso', proximoEm: '2026-12-19T12:01:00.000Z' }],
  ['evento', undefined, { tipo: 'progresso', proximoEm: '2026-12-19T12:01:00.000Z' }],
  [
    'bloqueado',
    undefined,
    { tipo: 'aguardar', motivo: 'bloqueado', proximoEm: '2026-12-19T13:00:00.000Z' },
  ],
  [
    'bloqueado',
    'janela fechada',
    { tipo: 'aguardar', motivo: 'janela fechada', proximoEm: '2026-12-19T13:00:00.000Z' },
  ],
  [
    'captcha',
    undefined,
    { tipo: 'estacionar', motivo: 'captcha', recheckEm: '2026-12-20T12:00:00.000Z' },
  ],
  [
    'sem_acesso',
    undefined,
    { tipo: 'aguardar', motivo: 'sem_acesso', proximoEm: '2026-12-21T12:00:00.000Z' },
  ],
  [
    'nao_distribuivel',
    undefined,
    { tipo: 'aguardar', motivo: 'nao_distribuivel', proximoEm: '2026-12-22T12:00:00.000Z' },
  ],
  [
    'aguardando_ciencia',
    undefined,
    { tipo: 'aguardar', motivo: 'aguardando_ciencia', proximoEm: '2026-12-20T12:00:00.000Z' },
  ],
  [
    'nao_encontrado',
    undefined,
    { tipo: 'estacionar', motivo: 'nao-encontrado', recheckEm: '2026-12-26T12:00:00.000Z' },
  ],
  ['erro', 'captcha no portal', { tipo: 'falha', classe: 'CAPTCHA', erro: 'captcha no portal' }],
  [
    'erro',
    'certificado ausente',
    { tipo: 'falha', classe: 'CERTIFICADO', erro: 'certificado ausente' },
  ],
  ['erro', 'sessão expirada', { tipo: 'falha', classe: 'SESSAO', erro: 'sessão expirada' }],
  ['erro', 'robô detectado', { tipo: 'falha', classe: 'CAPTCHA', erro: 'robô detectado' }],
  ['erro', undefined, { tipo: 'falha', classe: 'DESCONHECIDO', erro: 'erro' }],
  [
    'cancelado',
    undefined,
    { tipo: 'aguardar', motivo: 'cancelado', proximoEm: '2026-12-20T12:00:00.000Z' },
  ],
]

describe('especialista aquisicao-xml', () => {
  it('declara identidade e só age em caso de chave com chave de acesso', () => {
    const especialista = criarAquisicaoXml({ processarChave: async () => null })
    expect(especialista.id).toBe('aquisicao-xml')
    expect(especialista.versao).toBe('1')
    expect(especialista.podeAgir(fatos())).toBe(true)
    expect(especialista.podeAgir(fatos({ caso: { tipo: 'competencia' } }))).toBe(false)
    expect(especialista.podeAgir(fatos({ caso: { chaveAcesso: null } }))).toBe(false)
  })

  it.each(TABELA)(
    'status %s (detalhe: %s) mapeia para o desfecho esperado',
    async (status, detail, esperado) => {
      const processarChave = vi.fn(async () => ({ status, detail }))
      const desfecho = await criarAquisicaoXml({ processarChave }).agir(fatos(), contexto())
      expect(desfecho).toEqual(esperado)
      expect(processarChave).toHaveBeenCalledWith({
        companyId: 'empresa-1',
        chaveAcesso: CHAVE,
      })
    },
  )

  it('sem resultado da fonte: aguarda 30 min sem laço quente', async () => {
    const processarChave = async (): Promise<Resultado> => null
    const desfecho = await criarAquisicaoXml({ processarChave }).agir(fatos(), contexto())
    expect(desfecho).toEqual({
      tipo: 'aguardar',
      motivo: 'sem-resultado',
      proximoEm: '2026-12-19T12:30:00.000Z',
    })
  })

  it('status fora do vocabulário vira falha DESCONHECIDO com o status no erro', async () => {
    const processarChave = async () => ({ status: 'novo_status' })
    const desfecho = await criarAquisicaoXml({ processarChave }).agir(fatos(), contexto())
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'DESCONHECIDO', erro: 'novo_status' })
  })

  it('sem chave de acesso não chama a fonte: estaciona tipo-incorreto', async () => {
    const processarChave = vi.fn(async () => null)
    const desfecho = await criarAquisicaoXml({ processarChave }).agir(
      fatos({ caso: { chaveAcesso: null } }),
      contexto(),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'tipo-incorreto',
      recheckEm: '2026-12-19T13:00:00.000Z',
    })
    expect(processarChave).not.toHaveBeenCalled()
  })

  it('nunca lança: rejeição da fonte vira falha classificada', async () => {
    const processarChave = async (): Promise<Resultado> => {
      throw new Error('sessão caiu')
    }
    await expect(criarAquisicaoXml({ processarChave }).agir(fatos(), contexto())).resolves.toEqual({
      tipo: 'falha',
      classe: 'SESSAO',
      erro: 'sessão caiu',
    })
  })

  it('vocabulário: captcha nunca é resolvido e todo desfecho é persistível', async () => {
    const statuses = [
      'baixado',
      'evento',
      'bloqueado',
      'captcha',
      'sem_acesso',
      'nao_distribuivel',
      'aguardando_ciencia',
      'nao_encontrado',
      'erro',
      'cancelado',
      'desconhecido',
    ]
    for (const status of statuses) {
      const processarChave = async () => ({ status })
      const desfecho = await criarAquisicaoXml({ processarChave }).agir(fatos(), contexto())
      expect(DESFECHOS_PERSISTIDOS).toContain(desfecho.tipo)
      expect(desfecho.tipo).not.toBe('resolvido')
      if (status === 'captcha') {
        expect(desfecho).toEqual({
          tipo: 'estacionar',
          motivo: 'captcha',
          recheckEm: '2026-12-20T12:00:00.000Z',
        })
      }
    }
  })
})
