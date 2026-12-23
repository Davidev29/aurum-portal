import { describe, expect, it } from 'vitest'
import {
  caminhoDeTransicoes,
  escolherDespacho,
  reservasDoAgente,
} from '../../electron/main/dfe/orquestrador/politica'
import {
  podeTransitar,
  type CasoResumo,
  type FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'

const AGORA_ISO = '2026-12-19T12:00:00.000Z'
const AGORA_MS = Date.parse(AGORA_ISO)
const MAIS_24H = '2026-12-20T12:00:00.000Z'
const MAIS_1H = '2026-12-19T13:00:00.000Z'
const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const EMPRESA = 'empresa-1'
const CERTIFICADO = 'cert-1'

function caso(over: Partial<CasoResumo> = {}): CasoResumo {
  return {
    id: 'caso-1',
    tipo: 'chave',
    companyId: EMPRESA,
    ambiente: 'producao',
    chaveAcesso: CHAVE,
    modelo: '55',
    competencia: null,
    direcao: 'SAIDA',
    estado: 'novo',
    tentativas: 0,
    versao: 0,
    ...over,
  }
}

function fatos(over: Partial<FatosDoCaso> = {}): FatosDoCaso {
  return {
    caso: caso(),
    agoraMs: AGORA_MS,
    documento: null,
    filaChave: { status: 'pendente', attempts: 0, nextRetryAt: null },
    competencia: null,
    statusCheck: null,
    ultimaFalha: null,
    janela: { bloqueadoAte: null, cotaRestante: null },
    leaseLivre: true,
    censoAberto: 0,
    cnpjConsulta: CNPJ,
    ipPortal: '203.0.113.10',
    certificadoId: CERTIFICADO,
    ...over,
  }
}

describe('reservas de orçamento por especialista', () => {
  it('coleta-competencias e oraculo-conciliacao reservam SEFAZ, SIGA, certificado e empresa', () => {
    const esperado = [
      { dimensao: 'sefaz', chave: CNPJ, n: 1 },
      { dimensao: 'siga', chave: CNPJ, n: 1 },
      { dimensao: 'certificado', chave: CERTIFICADO, n: 1 },
      { dimensao: 'empresa', chave: EMPRESA, n: 1 },
    ]
    expect(reservasDoAgente('coleta-competencias', fatos())).toEqual(esperado)
    expect(reservasDoAgente('oraculo-conciliacao', fatos())).toEqual(esperado)
  })

  it('usa companyId quando o CNPJ é desconhecido e omite certificado nulo', () => {
    expect(
      reservasDoAgente('coleta-competencias', fatos({ cnpjConsulta: null, certificadoId: null })),
    ).toEqual([
      { dimensao: 'sefaz', chave: EMPRESA, n: 1 },
      { dimensao: 'siga', chave: EMPRESA, n: 1 },
      { dimensao: 'empresa', chave: EMPRESA, n: 1 },
    ])
  })

  it('aquisicao-xml reserva SVRS pelo IP (ou ip-desconhecido), SEFAZ, certificado e empresa', () => {
    expect(reservasDoAgente('aquisicao-xml', fatos())).toEqual([
      { dimensao: 'svrs', chave: '203.0.113.10', n: 1 },
      { dimensao: 'sefaz', chave: CNPJ, n: 1 },
      { dimensao: 'certificado', chave: CERTIFICADO, n: 1 },
      { dimensao: 'empresa', chave: EMPRESA, n: 1 },
    ])
    expect(
      reservasDoAgente('aquisicao-xml', fatos({ ipPortal: null, cnpjConsulta: null })),
    ).toEqual([
      { dimensao: 'svrs', chave: 'ip-desconhecido', n: 1 },
      { dimensao: 'sefaz', chave: EMPRESA, n: 1 },
      { dimensao: 'certificado', chave: CERTIFICADO, n: 1 },
      { dimensao: 'empresa', chave: EMPRESA, n: 1 },
    ])
  })

  it('sessao-siga e reparador-sessao reservam SIGA, certificado e empresa', () => {
    const esperado = [
      { dimensao: 'siga', chave: CNPJ, n: 1 },
      { dimensao: 'certificado', chave: CERTIFICADO, n: 1 },
      { dimensao: 'empresa', chave: EMPRESA, n: 1 },
    ]
    expect(reservasDoAgente('sessao-siga', fatos())).toEqual(esperado)
    expect(reservasDoAgente('reparador-sessao', fatos())).toEqual(esperado)
  })

  it('demais especialistas reservam só a empresa', () => {
    for (const agente of [
      'reparador-contrato',
      'censo-erros',
      'guardiao-integridade',
      'reconciliador',
      'verificador',
    ] as const) {
      expect(reservasDoAgente(agente, fatos())).toEqual([
        { dimensao: 'empresa', chave: EMPRESA, n: 1 },
      ])
    }
  })
})

describe('escolherDespacho', () => {
  it('estado terminal resolve e nunca despacha', () => {
    for (const estado of ['resolvido', 'fundido', 'cancelado'] as const) {
      expect(
        escolherDespacho(
          fatos({
            caso: caso({ estado }),
            documento: { status: 'COLETANDO', xmlPath: null },
            ultimaFalha: { classe: 'CAPTCHA', motivo: 'x' },
          }),
        ),
      ).toEqual({ tipo: 'resolver', motivo: 'estado-terminal' })
    }
  })

  it('documento COMPLETO com XML passa pelo guardião; sem XML ainda manda adquirir', () => {
    expect(
      escolherDespacho(fatos({ documento: { status: 'COMPLETO', xmlPath: '/acervo/a.xml' } })),
    ).toMatchObject({ tipo: 'executar', agente: 'guardiao-integridade' })
    // Depois do guardião, a prova final é do verificador.
    expect(
      escolherDespacho(
        fatos({
          documento: { status: 'COMPLETO', xmlPath: '/acervo/a.xml' },
          ultimaAcao: { agente: 'guardiao-integridade', acao: 'agir', desfecho: 'delegar' },
        }),
      ),
    ).toMatchObject({ tipo: 'executar', agente: 'verificador', motivo: 'documento-completo' })
    expect(
      escolherDespacho(fatos({ documento: { status: 'COMPLETO', xmlPath: null } })),
    ).toMatchObject({ tipo: 'executar', agente: 'aquisicao-xml', motivo: 'completo-sem-xml' })
  })

  it('status fiscal terminal (documento ou consSitNFe) vai ao verificador', () => {
    const terminal = { tipo: 'executar', agente: 'verificador', motivo: 'status-terminal' }
    expect(
      escolherDespacho(fatos({ documento: { status: 'CANCELADO', xmlPath: null } })),
    ).toMatchObject(terminal)
    expect(
      escolherDespacho(fatos({ documento: { status: 'DENEGADO', xmlPath: null } })),
    ).toMatchObject(terminal)
    expect(
      escolherDespacho(fatos({ statusCheck: { situacao: 'cancelada', proximaConsultaAt: null } })),
    ).toMatchObject(terminal)
    expect(
      escolherDespacho(fatos({ statusCheck: { situacao: 'denegada', proximaConsultaAt: null } })),
    ).toMatchObject(terminal)
  })

  it('janela bloqueada no futuro aguarda exatamente até bloqueadoAte', () => {
    expect(escolherDespacho(fatos({ janela: { bloqueadoAte: MAIS_1H, cotaRestante: 0 } }))).toEqual(
      { tipo: 'aguardar', motivo: 'janela-bloqueada', proximoEm: MAIS_1H },
    )
  })

  it('janela com bloqueio vencido não impede o despacho', () => {
    const despacho = escolherDespacho(
      fatos({ janela: { bloqueadoAte: '2026-12-19T11:00:00.000Z', cotaRestante: 1 } }),
    )
    expect(despacho.tipo).toBe('executar')
  })

  it('captcha estaciona por 24 h contadas de agoraMs', () => {
    expect(
      escolherDespacho(fatos({ ultimaFalha: { classe: 'CAPTCHA', motivo: 'desafio' } })),
    ).toEqual({ tipo: 'estacionar', motivo: 'captcha', recheckEm: MAIS_24H })
  })

  it('falha de sessão ou certificado delega ao reparador-sessao', () => {
    for (const classe of ['SESSAO', 'CERTIFICADO'] as const) {
      const despacho = escolherDespacho(fatos({ ultimaFalha: { classe, motivo: 'x' } }))
      expect(despacho).toMatchObject({ tipo: 'executar', agente: 'reparador-sessao' })
      if (despacho.tipo === 'executar') {
        expect(despacho.reservas).toEqual([
          { dimensao: 'siga', chave: CNPJ, n: 1 },
          { dimensao: 'certificado', chave: CERTIFICADO, n: 1 },
          { dimensao: 'empresa', chave: EMPRESA, n: 1 },
        ])
      }
    }
  })

  it('fila em erro crônico (5 tentativas) delega ao reparador-contrato', () => {
    expect(
      escolherDespacho(fatos({ filaChave: { status: 'erro', attempts: 5, nextRetryAt: null } })),
    ).toMatchObject({ tipo: 'executar', agente: 'reparador-contrato' })
    expect(
      escolherDespacho(
        fatos({
          caso: caso({ tipo: 'competencia' }),
          filaChave: null,
          competencia: { status: 'erro', attempts: 5, nextRetryAt: null },
          documento: null,
        }),
      ),
    ).toMatchObject({ tipo: 'executar', agente: 'reparador-contrato' })
  })

  it('competência despacha coleta-competencias; chave despacha aquisicao-xml', () => {
    const competencia = escolherDespacho(
      fatos({
        caso: caso({ tipo: 'competencia', chaveAcesso: null, competencia: '2026-11' }),
        filaChave: null,
        competencia: { status: 'pendente', attempts: 0, nextRetryAt: null },
      }),
    )
    expect(competencia).toMatchObject({ tipo: 'executar', agente: 'coleta-competencias' })
    if (competencia.tipo === 'executar') {
      expect(competencia.reservas.map((r) => r.dimensao)).toEqual([
        'sefaz',
        'siga',
        'certificado',
        'empresa',
      ])
    }
    expect(escolherDespacho(fatos())).toMatchObject({
      tipo: 'executar',
      agente: 'aquisicao-xml',
    })
  })

  it('sem documento, fila e status check estaciona sem-fonte por 24 h', () => {
    expect(escolherDespacho(fatos({ filaChave: null }))).toEqual({
      tipo: 'estacionar',
      motivo: 'sem-fonte',
      recheckEm: MAIS_24H,
    })
  })

  it('recurso de fila terminal não re-despacha: estaciona por 7 dias', () => {
    const em7Dias = new Date(AGORA_MS + 7 * 24 * 60 * 60_000).toISOString()
    for (const status of ['nao_encontrado', 'cancelado'] as const) {
      expect(
        escolherDespacho(fatos({ filaChave: { status, attempts: 3, nextRetryAt: null } })),
      ).toEqual({ tipo: 'estacionar', motivo: `fila-terminal:${status}`, recheckEm: em7Dias })
    }
    for (const status of ['sem-dados', 'cancelado'] as const) {
      expect(
        escolherDespacho(
          fatos({
            caso: caso({ tipo: 'competencia', chaveAcesso: null, competencia: '2026-11' }),
            filaChave: null,
            competencia: { status, attempts: 1, nextRetryAt: null },
          }),
        ),
      ).toEqual({
        tipo: 'estacionar',
        motivo: `competencia-terminal:${status}`,
        recheckEm: em7Dias,
      })
    }
  })

  it('precedência: terminal > documento > janela > captcha > sessão > crônico', () => {
    const todosOsProblemas = fatos({
      caso: caso({ estado: 'resolvido' }),
      documento: { status: 'COMPLETO', xmlPath: '/a.xml' },
      janela: { bloqueadoAte: MAIS_1H, cotaRestante: 0 },
      ultimaFalha: { classe: 'CAPTCHA', motivo: 'x' },
      filaChave: { status: 'erro', attempts: 9, nextRetryAt: null },
    })
    expect(escolherDespacho(todosOsProblemas).tipo).toBe('resolver')

    const documentoAntesDaJanela = fatos({
      documento: { status: 'COMPLETO', xmlPath: '/a.xml' },
      janela: { bloqueadoAte: MAIS_1H, cotaRestante: 0 },
      ultimaFalha: { classe: 'CAPTCHA', motivo: 'x' },
    })
    expect(escolherDespacho(documentoAntesDaJanela)).toMatchObject({
      tipo: 'executar',
      agente: 'guardiao-integridade',
    })

    const janelaAntesDoCaptcha = fatos({
      janela: { bloqueadoAte: MAIS_1H, cotaRestante: 0 },
      ultimaFalha: { classe: 'CAPTCHA', motivo: 'x' },
      filaChave: { status: 'erro', attempts: 9, nextRetryAt: null },
    })
    expect(escolherDespacho(janelaAntesDoCaptcha)).toMatchObject({ tipo: 'aguardar' })

    const captchaAntesDaSessao = fatos({
      ultimaFalha: { classe: 'CAPTCHA', motivo: 'x' },
      filaChave: { status: 'erro', attempts: 9, nextRetryAt: null },
    })
    expect(escolherDespacho(captchaAntesDaSessao)).toMatchObject({
      tipo: 'estacionar',
      motivo: 'captcha',
    })
  })

  it('é determinística: mesmos fatos produzem o mesmo despacho', () => {
    const entrada = fatos({
      ultimaFalha: { classe: 'SESSAO', motivo: 'expirou' },
      janela: { bloqueadoAte: null, cotaRestante: 3 },
    })
    expect(escolherDespacho(entrada)).toEqual(escolherDespacho(entrada))
  })

  it('status vencido de documento existente vai à verificação de status', () => {
    expect(
      escolherDespacho(
        fatos({
          documento: { status: 'COLETANDO', xmlPath: null },
          statusCheck: { situacao: 'pendente', proximaConsultaAt: '2026-12-19T11:00:00.000Z' },
        }),
      ),
    ).toMatchObject({ tipo: 'executar', agente: 'verificacao-status' })
  })

  it('erro desconhecido com censo aberto despacha o censo', () => {
    expect(
      escolherDespacho(
        fatos({
          ultimaFalha: { classe: 'DESCONHECIDO', motivo: 'resposta 418' },
          censoAberto: 1,
        }),
      ),
    ).toMatchObject({ tipo: 'executar', agente: 'censo-erros' })
  })
})

describe('máquina de estados', () => {
  it('recusa transições inválidas e aceita as declaradas', () => {
    expect(podeTransitar('novo', 'em_coleta')).toBe(true)
    expect(podeTransitar('em_coleta', 'xml_recebido')).toBe(true)
    expect(podeTransitar('conciliado', 'resolvido')).toBe(true)
    expect(podeTransitar('estacionado', 'em_coleta')).toBe(true)

    expect(podeTransitar('novo', 'resolvido')).toBe(false)
    expect(podeTransitar('resolvido', 'em_coleta')).toBe(false)
    expect(podeTransitar('cancelado', 'em_coleta')).toBe(false)
    expect(podeTransitar('fundido', 'novo')).toBe(false)
    expect(podeTransitar('xml_recebido', 'conciliado')).toBe(false)
  })

  it('caminho mínimo respeita as arestas e não inventa transição', () => {
    expect(caminhoDeTransicoes('novo', 'resolvido')).toEqual([
      'em_coleta',
      'xml_recebido',
      'ingerido',
      'conciliado',
      'resolvido',
    ])
    expect(caminhoDeTransicoes('ingerido', 'conciliado')).toEqual(['conciliado'])
    expect(caminhoDeTransicoes('novo', 'novo')).toEqual([])
    expect(caminhoDeTransicoes('resolvido', 'em_coleta')).toBeNull()
  })
})
