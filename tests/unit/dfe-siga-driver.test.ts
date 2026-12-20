// @vitest-environment jsdom
/**
 * Camada adaptativa do SIGA: percepção, política de decisão, competências e
 * o ciclo fechado com um executor falso (nenhuma rede).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  conduzirSiga,
  escolherBotaoSeguro,
  extrairCompetencias,
  interpretarEstadoSiga,
  planejarAcaoSiga,
  SIGA_PERCEBER_SCRIPT,
  type SigaEstadoPagina,
} from '../../electron/main/dfe/siga-driver'

/* eslint-disable @typescript-eslint/no-explicit-any */
const G = globalThis as any

const CNPJ = '54509552000159'
const CNPJ_FORMATADO = '54.509.552/0001-59'

function estado(over: Partial<SigaEstadoPagina> = {}): SigaEstadoPagina {
  return {
    host: 'siga.sefaz.ce.gov.br',
    path: '/ui/selecao-contribuinte',
    fase: 'selecao',
    bloqueios: [],
    botoesCertificado: false,
    contribuintes: [],
    competencias: [],
    cnpjAtual: null,
    menus: [],
    ...over,
  }
}

const plano = {
  cnpjFormatado: CNPJ_FORMATADO,
  cnpjDigitos: CNPJ,
  tentativas: 0,
  alvo: 'downloads' as const,
}

describe('extrairCompetencias', () => {
  it('normaliza AAAA-MM, MM/AAAA e nome do mês com ano', () => {
    expect(
      extrairCompetencias(['2026-01', '02/2026', 'Dezembro de 2026', 'nov/26', 'sem mês']),
    ).toEqual(['2026-12', '2026-11', '2026-02', '2026-01'])
  })

  it('descarta mês sem ano e datas completas', () => {
    expect(extrairCompetencias(['Janeiro', 'Março'])).toEqual([])
    expect(extrairCompetencias(['emitida em 01/12/2026'])).toEqual([])
  })
})

describe('interpretarEstadoSiga', () => {
  it('classifica seleção, downloads, broker e callback (inclusive #state)', () => {
    expect(
      interpretarEstadoSiga({ host: 'siga.sefaz.ce.gov.br', path: '/ui/selecao-contribuinte' })
        .fase,
    ).toBe('selecao')
    expect(
      interpretarEstadoSiga({
        host: 'siga.sefaz.ce.gov.br',
        path: '/ui/contribuinte/54.509.552/0001-59/downloads-assincronos',
      }).fase,
    ).toBe('downloads')
    expect(
      interpretarEstadoSiga({
        host: 'sso.sefaz.ce.gov.br',
        path: '/auth/realms/sefaz-ad-realm/broker/certificado-digital/login',
      }).fase,
    ).toBe('broker')
    expect(
      interpretarEstadoSiga({ host: 'siga.sefaz.ce.gov.br', path: '/ui/', temCallback: true }).fase,
    ).toBe('callback')
    expect(
      interpretarEstadoSiga({ host: 'siga.sefaz.ce.gov.br', path: '/ui/', temState: true }).fase,
    ).toBe('callback')
  })

  it('deriva o CNPJ atual da rota e as competências dos textos', () => {
    const e = interpretarEstadoSiga({
      host: 'siga.sefaz.ce.gov.br',
      path: '/ui/contribuinte/54.509.552/0001-59/downloads-assincronos',
      textos: ['Período 2026-11', 'Arquivo XLSX'],
    })
    expect(e.cnpjAtual).toBe(CNPJ)
    expect(e.competencias).toEqual(['2026-11'])
  })
})

describe('planejarAcaoSiga', () => {
  it('aviso modal seguro vence qualquer fase; cancelar nunca é clicado', () => {
    expect(
      planejarAcaoSiga(
        estado({
          bloqueios: [{ tipo: 'dialogo', texto: 'Aviso', botoes: ['Cancelar', 'OK'] }],
        }),
        plano,
      ),
    ).toEqual({ tipo: 'dispensar-aviso', botao: 'OK' })
    expect(escolherBotaoSeguro(['Cancelar', 'Excluir', 'Sair'])).toBeNull()
  })

  it('diálogo perigoso só aceita botão neutro; termo/captcha desistem', () => {
    expect(
      planejarAcaoSiga(
        estado({
          bloqueios: [
            {
              tipo: 'dialogo',
              texto: 'Deseja excluir a solicitação?',
              botoes: ['Sim', 'Cancelar'],
            },
          ],
        }),
        plano,
      ),
    ).toEqual({ tipo: 'dispensar-aviso', botao: 'Cancelar' })
    expect(
      planejarAcaoSiga(
        estado({ bloqueios: [{ tipo: 'termo', texto: 'Termo de uso', botoes: ['Aceitar'] }] }),
        plano,
      ),
    ).toEqual({ tipo: 'desistir', motivo: 'bloqueio termo exige humano' })
    expect(
      planejarAcaoSiga(
        estado({
          bloqueios: [{ tipo: 'captcha', texto: 'Captcha', botoes: ['Enviar'] }],
        }),
        plano,
      ),
    ).toMatchObject({ tipo: 'desistir' })
  })

  it('SSO com botão de certificado manda clicar', () => {
    expect(
      planejarAcaoSiga(
        estado({
          host: 'sso.sefaz.ce.gov.br',
          path: '/auth',
          fase: 'sso',
          botoesCertificado: true,
        }),
        plano,
      ),
    ).toEqual({ tipo: 'clicar-certificado' })
  })

  it('seleção com contribuinte clica; seleção vazia apenas aguarda', () => {
    expect(
      planejarAcaoSiga(estado({ contribuintes: [`${CNPJ_FORMATADO} - RR FRIOS LTDA`] }), plano),
    ).toEqual({
      tipo: 'selecionar-contribuinte',
      cnpj: CNPJ_FORMATADO,
    })
    expect(planejarAcaoSiga(estado(), plano)).toEqual({
      tipo: 'aguardar',
      motivo: 'selecao-vazia',
    })
    const naEmpresa = estado({
      path: '/ui/contribuinte/54.509.552/0001-59/informacoes-fiscais/nfe',
      fase: 'contribuinte',
      cnpjAtual: CNPJ,
    })
    expect(planejarAcaoSiga(naEmpresa, plano)).toEqual({
      tipo: 'abrir-downloads',
      cnpj: CNPJ_FORMATADO,
    })
    expect(planejarAcaoSiga(naEmpresa, { ...plano, alvo: 'selecao' })).toEqual({ tipo: 'pronto' })
    expect(
      planejarAcaoSiga(
        estado({
          path: '/ui/contribuinte/54.509.552/0001-59/downloads-assincronos',
          fase: 'downloads',
          cnpjAtual: CNPJ,
        }),
        plano,
      ),
    ).toEqual({ tipo: 'pronto' })
  })

  it('fase intermediária aguarda e sem progresso desiste', () => {
    expect(planejarAcaoSiga(estado({ fase: 'broker' }), plano)).toMatchObject({
      tipo: 'aguardar',
    })
    expect(
      planejarAcaoSiga(estado({ fase: 'desconhecida' }), { ...plano, tentativas: 41 }),
    ).toEqual({ tipo: 'desistir', motivo: 'sem progresso no portal' })
  })
})

describe('conduzirSiga', () => {
  it('encadeia perceber → agir → verificar até downloads', async () => {
    const sequencia: SigaEstadoPagina[] = [
      estado({ host: 'sso.sefaz.ce.gov.br', path: '/auth', fase: 'sso', botoesCertificado: true }),
      estado({ host: 'sso.sefaz.ce.gov.br', path: '/broker/certificado-digital', fase: 'broker' }),
      estado(),
      estado({
        path: '/ui/contribuinte/54.509.552/0001-59/informacoes-fiscais/nfe',
        fase: 'contribuinte',
        cnpjAtual: CNPJ,
      }),
      estado({
        path: '/ui/contribuinte/54.509.552/0001-59/downloads-assincronos',
        fase: 'downloads',
        cnpjAtual: CNPJ,
      }),
    ]
    let indice = 0
    const acoes: string[] = []
    const resultado = await conduzirSiga(
      {
        sleep: async () => {},
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return sequencia[Math.min(indice++, sequencia.length - 1)]
          }
          acoes.push(script.includes('social-certificado-digital') ? 'clicar-certificado' : 'acao')
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(true)
    expect(resultado.fase).toBe('downloads')
    expect(resultado.trace).toEqual([
      'sso:clicar-certificado',
      'broker:aguardar',
      'selecao:aguardar',
      'contribuinte:abrir-downloads',
      'downloads:pronto',
    ])
    expect(acoes).toEqual(['clicar-certificado', 'acao'])
  })

  it('seleção vazia e estável conclui "não é contribuinte" sem forçar navegação', async () => {
    let agora = 0
    const acoes: string[] = []
    const resultado = await conduzirSiga(
      {
        agora: () => agora,
        sleep: async () => {
          agora += 1000
        },
        semContribuinteMs: 3_000,
        execute: async (script: string) => {
          if (script.includes('temCallback')) return estado() // seleção sempre vazia
          acoes.push('acao')
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(false)
    expect(resultado.semContribuinte).toBe(true)
    expect(resultado.motivo).toBe('nao-contribuinte')
    // Nunca força a rota /ui/contribuinte/<cnpj> de uma unidade inexistente.
    expect(acoes).toEqual([])
  })

  it('lista com itens mas sem o CNPJ alvo: encerra após 3 tentativas, sem estourar o teto', async () => {
    const resultado = await conduzirSiga(
      {
        sleep: async () => {},
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return estado({ contribuintes: ['11.222.333/0001-81 - OUTRA EMPRESA'] })
          }
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(false)
    expect(resultado.semContribuinte).toBe(true)
    expect(resultado.motivo).toBe('nao-contribuinte')
    // Muito menos que o teto de 40 ações: o veredito vem cedo.
    expect(resultado.trace.length).toBeLessThan(10)
  })

  it('lista que preenche antes da janela retoma o fluxo normal', async () => {
    let agora = 0
    let percepcoes = 0
    const sequencia: SigaEstadoPagina[] = [
      estado(),
      estado(),
      estado({ contribuintes: [`${CNPJ_FORMATADO} - RR FRIOS LTDA`] }),
      estado({
        path: '/ui/contribuinte/54.509.552/0001-59/downloads-assincronos',
        fase: 'downloads',
        cnpjAtual: CNPJ,
      }),
    ]
    const resultado = await conduzirSiga(
      {
        agora: () => agora,
        sleep: async () => {
          agora += 1000
        },
        semContribuinteMs: 3_000,
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return sequencia[Math.min(percepcoes++, sequencia.length - 1)]
          }
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(true)
    expect(resultado.fase).toBe('downloads')
    expect(resultado.semContribuinte).toBeUndefined()
  })

  it('desiste respeitando o teto de tempo sem revelar nada', async () => {
    let agora = 0
    const resultado = await conduzirSiga(
      {
        agora: () => agora,
        sleep: async () => {
          agora += 1000
        },
        timeoutMs: 2_000,
        execute: async () => estado({ fase: 'broker' }),
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(false)
    expect(resultado.motivo).toBe('tempo esgotado')
  })
})

describe('SIGA_PERCEBER_SCRIPT', () => {
  beforeEach(() => {
    G.Element.prototype.getBoundingClientRect = () => ({
      width: 200,
      height: 48,
      top: 0,
      left: 0,
      right: 200,
      bottom: 48,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    })
  })

  it('extrai diálogo OK, competências e contribuintes da página', () => {
    G.history.replaceState({}, '', '/siga.sefaz.ce.gov.br/ui/contribuinte/x/downloads-assincronos')
    G.document.body.innerHTML = `
      <div class="p-dialog"><button>OK</button></div>
      <select><option>Dezembro de 2026</option></select>
      <table><tr><td>${CNPJ_FORMATADO} - RR FRIOS LTDA</td></tr></table>
    `
    const bruto = (0, eval)(SIGA_PERCEBER_SCRIPT)
    const e = interpretarEstadoSiga(bruto)
    expect(e.bloqueios[0]?.botoes).toEqual(['OK'])
    expect(e.competencias).toContain('2026-12')
    expect(e.contribuintes.join(' ')).toContain(CNPJ_FORMATADO)
  })
})
