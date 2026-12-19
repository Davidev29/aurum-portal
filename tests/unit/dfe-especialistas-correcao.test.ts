import { describe, expect, it, vi } from 'vitest'
import {
  criarCensoErros,
  type CensoErrosDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/censo-erros'
import {
  criarGuardiaoIntegridade,
  type GuardiaoDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/guardiao-integridade'
import {
  criarReparadorContrato,
  type ReparadorContratoDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/reparador-contrato'
import {
  criarReparadorSessao,
  type ReparadorSessaoDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/reparador-sessao'
import type {
  CasoResumo,
  ContextoAcao,
  Desfecho,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const AGORA = new Date('2026-12-19T12:00:00.000Z')
const MINUTO = 60_000
const HORA = 60 * MINUTO
const DIA = 24 * HORA

function emMs(ms: number): string {
  return new Date(AGORA.getTime() + ms).toISOString()
}

const CASO_BASE: CasoResumo = {
  id: 'caso-1',
  tipo: 'chave',
  companyId: 'empresa-1',
  ambiente: 'producao',
  chaveAcesso: '35261234567890123456789012345678901234567890',
  modelo: '55',
  competencia: null,
  direcao: 'SAIDA',
  estado: 'em_coleta',
  tentativas: 0,
  versao: 1,
}

/** FatosDoCaso completo: todo campo obrigatório tem valor; sobrescreve por teste. */
function criarFatos(
  sobrescreve: { caso?: Partial<CasoResumo> } & Partial<Omit<FatosDoCaso, 'caso'>> = {},
): FatosDoCaso {
  const { caso, ...resto } = sobrescreve
  return {
    caso: { ...CASO_BASE, ...caso },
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

function criarContexto(agora: Date = AGORA): ContextoAcao {
  return {
    agora,
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 7, certificadoId: 'cert-1', dono: 'teste' },
  }
}

// Estreitam o Desfecho para asserções tipadas sem depender de expect para narrowing.

type Estacionar = Extract<Desfecho, { tipo: 'estacionar' }>
type Progresso = Extract<Desfecho, { tipo: 'progresso' }>
type Delegar = Extract<Desfecho, { tipo: 'delegar' }>
type Falha = Extract<Desfecho, { tipo: 'falha' }>

function estacionar(desfecho: Desfecho): Estacionar {
  if (desfecho.tipo !== 'estacionar') throw new Error(`esperado estacionar, veio ${desfecho.tipo}`)
  return desfecho
}

function progresso(desfecho: Desfecho): Progresso {
  if (desfecho.tipo !== 'progresso') throw new Error(`esperado progresso, veio ${desfecho.tipo}`)
  return desfecho
}

function delegar(desfecho: Desfecho): Delegar {
  if (desfecho.tipo !== 'delegar') throw new Error(`esperado delegar, veio ${desfecho.tipo}`)
  return desfecho
}

function falha(desfecho: Desfecho): Falha {
  if (desfecho.tipo !== 'falha') throw new Error(`esperado falha, veio ${desfecho.tipo}`)
  return desfecho
}

// ---------------------------------------------------------------------------
// reparador-sessao
// ---------------------------------------------------------------------------

describe('reparador-sessao', () => {
  const ctx = criarContexto()

  it('estaciona 24 h quando não há certificado válido, sem tentar limpar a partição', async () => {
    const deps: ReparadorSessaoDeps = {
      certificados: vi.fn(() => ({ total: 2, validos: 0 })),
      limparParticao: vi.fn(async () => true),
    }
    const esp = criarReparadorSessao(deps)
    const desfecho = estacionar(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'SESSAO', motivo: '401' } }), ctx),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'certificado-ausente',
      recheckEm: emMs(24 * HORA),
    })
    expect(deps.certificados).toHaveBeenCalledWith('empresa-1')
    expect(deps.limparParticao).not.toHaveBeenCalled()
  })

  it('limpa a partição e progride em 5 min quando a falha é de sessão', async () => {
    const deps: ReparadorSessaoDeps = {
      certificados: vi.fn(() => ({ total: 1, validos: 1 })),
      limparParticao: vi.fn(async () => true),
    }
    const esp = criarReparadorSessao(deps)
    const desfecho = progresso(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'SESSAO', motivo: '403' } }), ctx),
    )
    expect(desfecho).toEqual({
      tipo: 'progresso',
      proximoEm: emMs(5 * MINUTO),
      motivo: 'particao-limpa',
    })
    expect(deps.limparParticao).toHaveBeenCalledWith('empresa-1')
  })

  it('estaciona 6 h quando a limpeza responde false', async () => {
    const esp = criarReparadorSessao({
      certificados: () => ({ total: 1, validos: 1 }),
      limparParticao: async () => false,
    })
    const desfecho = estacionar(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'SESSAO', motivo: 'sso morto' } }), ctx),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'particao-nao-limpa',
      recheckEm: emMs(6 * HORA),
    })
  })

  it('não lança: limpeza rejeitada vira estacionamento de 6 h', async () => {
    const esp = criarReparadorSessao({
      certificados: () => ({ total: 1, validos: 1 }),
      limparParticao: async () => {
        throw new Error('lease perdido')
      },
    })
    await expect(
      esp.agir(criarFatos({ ultimaFalha: { classe: 'SESSAO', motivo: '401' } }), ctx),
    ).resolves.toEqual({
      tipo: 'estacionar',
      motivo: 'particao-nao-limpa',
      recheckEm: emMs(6 * HORA),
    })
  })

  it('não limpa depois de 2 tentativas e estaciona 24 h', async () => {
    const deps: ReparadorSessaoDeps = {
      certificados: () => ({ total: 1, validos: 1 }),
      limparParticao: vi.fn(async () => true),
    }
    const esp = criarReparadorSessao(deps)
    const desfecho = estacionar(
      await esp.agir(
        criarFatos({
          caso: { tentativas: 2 },
          ultimaFalha: { classe: 'SESSAO', motivo: '401' },
        }),
        ctx,
      ),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'sessao-exige-atencao',
      recheckEm: emMs(24 * HORA),
    })
    expect(deps.limparParticao).not.toHaveBeenCalled()
  })

  it('estaciona 24 h quando não há ponto de limpeza injetado', async () => {
    const esp = criarReparadorSessao({ certificados: () => ({ total: 1, validos: 1 }) })
    const desfecho = estacionar(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'SESSAO', motivo: '401' } }), ctx),
    )
    expect(desfecho.motivo).toBe('sessao-exige-atencao')
    expect(desfecho.recheckEm).toBe(emMs(24 * HORA))
  })

  it('estaciona 24 h quando a falha não é de sessão', async () => {
    const deps: ReparadorSessaoDeps = {
      certificados: () => ({ total: 1, validos: 1 }),
      limparParticao: vi.fn(async () => true),
    }
    const esp = criarReparadorSessao(deps)
    const desfecho = estacionar(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'THROTTLE', motivo: '656' } }), ctx),
    )
    expect(desfecho.motivo).toBe('sessao-exige-atencao')
    expect(deps.limparParticao).not.toHaveBeenCalled()
  })

  it('estaciona 24 h quando ainda não há falha registrada', async () => {
    const esp = criarReparadorSessao({ certificados: () => ({ total: 1, validos: 1 }) })
    const desfecho = estacionar(await esp.agir(criarFatos(), ctx))
    expect(desfecho.motivo).toBe('sessao-exige-atencao')
  })

  it('não lança quando a consulta de certificados lança', async () => {
    const esp = criarReparadorSessao({
      certificados: () => {
        throw new Error('cofre bloqueado')
      },
    })
    const desfecho = falha(await esp.agir(criarFatos(), ctx))
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'DESCONHECIDO', erro: 'cofre bloqueado' })
  })
})

// ---------------------------------------------------------------------------
// reparador-contrato
// ---------------------------------------------------------------------------

describe('reparador-contrato', () => {
  const ctx = criarContexto()

  it('progride 1 h sem falha e não registra censo', async () => {
    const deps: ReparadorContratoDeps = { registrarCenso: vi.fn(() => 'fp-1') }
    const esp = criarReparadorContrato(deps)
    const desfecho = progresso(await esp.agir(criarFatos(), ctx))
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: emMs(HORA) })
    expect(deps.registrarCenso).not.toHaveBeenCalled()
  })

  it('registra o censo com lane, cstat nulo, classe e exemplo e estaciona 24 h', async () => {
    const deps: ReparadorContratoDeps = { registrarCenso: vi.fn(() => 'fp-layout') }
    const esp = criarReparadorContrato(deps)
    const desfecho = estacionar(
      await esp.agir(
        criarFatos({
          caso: { tipo: 'competencia', tentativas: 1 },
          ultimaFalha: { classe: 'PERMANENTE', motivo: 'layout do XLSX mudou' },
        }),
        ctx,
      ),
    )
    expect(deps.registrarCenso).toHaveBeenCalledWith({
      lane: 'competencia',
      cstat: null,
      classe: 'PERMANENTE',
      exemplo: 'layout do XLSX mudou',
    })
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'contrato-divergente',
      recheckEm: emMs(24 * HORA),
    })
  })

  it('estaciona 7 dias quando a divergência é crônica (3+ tentativas)', async () => {
    const esp = criarReparadorContrato({ registrarCenso: () => 'fp-2' })
    const desfecho = estacionar(
      await esp.agir(
        criarFatos({
          caso: { tentativas: 3 },
          ultimaFalha: { classe: 'DESCONHECIDO', motivo: 'shape ambíguo' },
        }),
        ctx,
      ),
    )
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'contrato-divergente-cronico',
      recheckEm: emMs(7 * DIA),
    })
  })

  it('NUNCA retorna resolvido, em nenhum cenário', async () => {
    const cenarios: Array<Pick<FatosDoCaso, 'ultimaFalha'> & { tentativas: number }> = [
      { tentativas: 0, ultimaFalha: null },
      { tentativas: 0, ultimaFalha: { classe: 'TRANSIENTE', motivo: 'timeout' } },
      { tentativas: 1, ultimaFalha: { classe: 'SESSAO', motivo: '401' } },
      { tentativas: 2, ultimaFalha: { classe: 'CAPTCHA', motivo: 'captcha' } },
      { tentativas: 3, ultimaFalha: { classe: 'PERMANENTE', motivo: 'schema' } },
      { tentativas: 9, ultimaFalha: { classe: 'DESCONHECIDO', motivo: '???' } },
    ]
    const esp = criarReparadorContrato({ registrarCenso: () => 'fp-3' })
    for (const cenario of cenarios) {
      const desfecho = await esp.agir(
        criarFatos({ caso: { tentativas: cenario.tentativas }, ultimaFalha: cenario.ultimaFalha }),
        ctx,
      )
      expect(desfecho.tipo).not.toBe('resolvido')
    }
  })

  it('não lança quando o censo lança', async () => {
    const esp = criarReparadorContrato({
      registrarCenso: () => {
        throw new Error('banco indisponível')
      },
    })
    const desfecho = falha(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'PERMANENTE', motivo: 'x' } }), ctx),
    )
    expect(desfecho).toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'banco indisponível',
    })
  })
})

// ---------------------------------------------------------------------------
// censo-erros
// ---------------------------------------------------------------------------

describe('censo-erros', () => {
  const ctx = criarContexto()

  it('progride 1 h sem falha e não registra censo', async () => {
    const deps: CensoErrosDeps = { registrar: vi.fn(() => 'fp-1'), aberto: vi.fn(() => true) }
    const esp = criarCensoErros(deps)
    const desfecho = progresso(await esp.agir(criarFatos(), ctx))
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: emMs(HORA) })
    expect(deps.registrar).not.toHaveBeenCalled()
    expect(deps.aberto).not.toHaveBeenCalled()
  })

  it('registra a falha e estaciona 1 h enquanto o fingerprint está aberto', async () => {
    const deps: CensoErrosDeps = { registrar: vi.fn(() => 'fp-aberto'), aberto: vi.fn(() => true) }
    const esp = criarCensoErros(deps)
    const desfecho = estacionar(
      await esp.agir(
        criarFatos({ ultimaFalha: { classe: 'DESCONHECIDO', motivo: 'HTML novo' } }),
        ctx,
      ),
    )
    expect(deps.registrar).toHaveBeenCalledWith({
      lane: 'chave',
      classe: 'DESCONHECIDO',
      exemplo: 'HTML novo',
    })
    expect(deps.aberto).toHaveBeenCalledWith('fp-aberto')
    expect(desfecho).toEqual({
      tipo: 'estacionar',
      motivo: 'censo-aberto',
      recheckEm: emMs(HORA),
    })
  })

  it('progride 5 min quando o fingerprint já foi triado/fechado', async () => {
    const deps: CensoErrosDeps = { registrar: () => 'fp-fechado', aberto: () => false }
    const esp = criarCensoErros(deps)
    const desfecho = progresso(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'TRANSIENTE', motivo: '502' } }), ctx),
    )
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: emMs(5 * MINUTO) })
  })

  it('não lança quando o registro do censo lança', async () => {
    const esp = criarCensoErros({
      registrar: () => {
        throw new Error('censo fora do ar')
      },
      aberto: () => true,
    })
    const desfecho = falha(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'DESCONHECIDO', motivo: 'x' } }), ctx),
    )
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'DESCONHECIDO', erro: 'censo fora do ar' })
  })

  it('não lança quando a consulta de abertura lança', async () => {
    const esp = criarCensoErros({
      registrar: () => 'fp-9',
      aberto: () => {
        throw new Error('índice corrompido')
      },
    })
    const desfecho = falha(
      await esp.agir(criarFatos({ ultimaFalha: { classe: 'DESCONHECIDO', motivo: 'x' } }), ctx),
    )
    expect(desfecho.tipo).toBe('falha')
    expect(desfecho.erro).toBe('índice corrompido')
  })
})

// ---------------------------------------------------------------------------
// guardiao-integridade
// ---------------------------------------------------------------------------

describe('guardiao-integridade', () => {
  const ctx = criarContexto()

  it('delega para aquisicao-xml quando não há documento', async () => {
    const deps: GuardiaoDeps = { existeArquivo: vi.fn(() => true) }
    const esp = criarGuardiaoIntegridade(deps)
    const desfecho = delegar(await esp.agir(criarFatos({ documento: null }), ctx))
    expect(desfecho.para).toBe('aquisicao-xml')
    expect(deps.existeArquivo).not.toHaveBeenCalled()
  })

  it('progride em 1 min quando o XML está no disco', async () => {
    const deps: GuardiaoDeps = { existeArquivo: vi.fn(() => true) }
    const esp = criarGuardiaoIntegridade(deps)
    const desfecho = progresso(
      await esp.agir(
        criarFatos({ documento: { status: 'COMPLETO', xmlPath: 'dfe/empresa-1/nota.xml' } }),
        ctx,
      ),
    )
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: emMs(MINUTO) })
    expect(deps.existeArquivo).toHaveBeenCalledWith('dfe/empresa-1/nota.xml')
  })

  it('delega com motivo xml-fora-do-disco quando o arquivo sumiu', async () => {
    const esp = criarGuardiaoIntegridade({ existeArquivo: () => false })
    const desfecho = delegar(
      await esp.agir(
        criarFatos({ documento: { status: 'COMPLETO', xmlPath: 'dfe/empresa-1/sumiu.xml' } }),
        ctx,
      ),
    )
    expect(desfecho).toEqual({
      tipo: 'delegar',
      para: 'aquisicao-xml',
      motivo: 'xml-fora-do-disco',
    })
  })

  it('delega quando o documento não tem xmlPath', async () => {
    const deps: GuardiaoDeps = { existeArquivo: vi.fn(() => true) }
    const esp = criarGuardiaoIntegridade(deps)
    const desfecho = delegar(
      await esp.agir(criarFatos({ documento: { status: 'COLETANDO', xmlPath: null } }), ctx),
    )
    expect(desfecho.para).toBe('aquisicao-xml')
    expect(deps.existeArquivo).not.toHaveBeenCalled()
  })

  it('não busca XML para status fiscal terminal (CANCELADO)', async () => {
    const deps: GuardiaoDeps = { existeArquivo: vi.fn(() => false) }
    const esp = criarGuardiaoIntegridade(deps)
    const desfecho = progresso(
      await esp.agir(criarFatos({ documento: { status: 'CANCELADO', xmlPath: null } }), ctx),
    )
    expect(desfecho).toEqual({ tipo: 'progresso', proximoEm: emMs(MINUTO) })
    expect(deps.existeArquivo).not.toHaveBeenCalled()
  })

  it('status terminal tem precedência sobre XML ausente (DENEGADO)', async () => {
    const deps: GuardiaoDeps = { existeArquivo: vi.fn(() => false) }
    const esp = criarGuardiaoIntegridade(deps)
    const desfecho = progresso(
      await esp.agir(
        criarFatos({ documento: { status: 'DENEGADO', xmlPath: 'dfe/empresa-1/denegada.xml' } }),
        ctx,
      ),
    )
    expect(desfecho.tipo).toBe('progresso')
    expect(deps.existeArquivo).not.toHaveBeenCalled()
  })

  it('não lança quando a checagem de arquivo lança', async () => {
    const esp = criarGuardiaoIntegridade({
      existeArquivo: () => {
        throw new Error('disco offline')
      },
    })
    const desfecho = falha(
      await esp.agir(
        criarFatos({ documento: { status: 'COMPLETO', xmlPath: 'dfe/empresa-1/nota.xml' } }),
        ctx,
      ),
    )
    expect(desfecho).toEqual({ tipo: 'falha', classe: 'DESCONHECIDO', erro: 'disco offline' })
  })
})
