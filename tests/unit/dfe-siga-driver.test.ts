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
  scriptAcaoSiga,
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
    carregando: false,
    totalContribuintesEsperado: null,
    estavelDesdeMs: Date.now(),
    naoEncontrada: false,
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
        path: '/ui/contribuinte/54509552000159/downloads-assincronos',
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
      path: '/ui/contribuinte/54509552000159/downloads-assincronos',
      textos: ['Período 2026-11', 'Arquivo XLSX'],
    })
    expect(e.cnpjAtual).toBe(CNPJ)
    expect(e.competencias).toEqual(['2026-11'])
    expect(e.naoEncontrada).toBe(false)
  })

  it('remove query/hash do path e sinaliza página não encontrada', () => {
    const e = interpretarEstadoSiga({
      host: 'siga.sefaz.ce.gov.br',
      path: '/ui/contribuinte/54509552000159/downloads-assincronos?token=segredo#x',
      naoEncontrada: true,
    })
    expect(e.path).toBe('/ui/contribuinte/54509552000159/downloads-assincronos')
    expect(e.naoEncontrada).toBe(true)
    const dte = interpretarEstadoSiga({
      host: 'portal-dte.sefaz.ce.gov.br',
      path: '/?code=segredo',
    })
    expect(dte.fase).toBe('dte-portal')
    expect(dte.path).toBe('/')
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
      path: '/ui/contribuinte/54509552000159/informacoes-fiscais/nfe',
      fase: 'contribuinte',
      cnpjAtual: CNPJ,
    })
    // A rota de Downloads usa os 14 dígitos crus (contribuinte/:cnpj).
    expect(planejarAcaoSiga(naEmpresa, plano)).toEqual({
      tipo: 'abrir-downloads',
      cnpj: CNPJ,
    })
    expect(planejarAcaoSiga(naEmpresa, { ...plano, alvo: 'selecao' })).toEqual({ tipo: 'pronto' })
    expect(
      planejarAcaoSiga(
        estado({
          path: '/ui/contribuinte/54509552000159/downloads-assincronos',
          fase: 'downloads',
          cnpjAtual: CNPJ,
        }),
        plano,
      ),
    ).toEqual({ tipo: 'pronto' })
  })

  it('página não encontrada desiste mesmo com pathname de downloads', () => {
    expect(
      planejarAcaoSiga(
        estado({
          path: '/ui/contribuinte/54509552000159/downloads-assincronos',
          fase: 'downloads',
          cnpjAtual: CNPJ,
          naoEncontrada: true,
        }),
        plano,
      ),
    ).toEqual({ tipo: 'desistir', motivo: 'pagina-nao-encontrada' })
  })

  it('portal DTE (fora do SIGA) desiste com motivo próprio', () => {
    expect(
      planejarAcaoSiga(
        estado({
          host: 'portal-dte.sefaz.ce.gov.br',
          path: '/',
          fase: 'dte-portal',
        }),
        plano,
      ),
    ).toEqual({ tipo: 'desistir', motivo: 'portal-nao-siga' })
  })

  it('linha com CNPJ + CGF ainda casa o alvo; linha de outro CNPJ aguarda', () => {
    // A linha real da tabela PrimeNG pode trazer mais números (CGF, data):
    // o match tokeniza como o script de clique e não pode virar lista-sem-alvo.
    expect(
      planejarAcaoSiga(
        estado({ contribuintes: [`RR FRIOS LTDA ${CNPJ_FORMATADO} CGF 123456`] }),
        plano,
      ),
    ).toEqual({ tipo: 'selecionar-contribuinte', cnpj: CNPJ_FORMATADO })
    expect(
      planejarAcaoSiga(
        estado({ contribuintes: ['OUTRA EMPRESA 11.222.333/0001-81 CGF 999'] }),
        plano,
      ),
    ).toEqual({ tipo: 'aguardar', motivo: 'lista-sem-alvo' })
  })

  it('script de seleção clica na célula de dado da linha (não segue o href do Pai D’Égua)', async () => {
    const rectOriginal = G.Element.prototype.getBoundingClientRect
    G.Element.prototype.getBoundingClientRect = function () {
      return {
        width: 100,
        height: 20,
        left: 0,
        top: 0,
        right: 100,
        bottom: 20,
        x: 0,
        y: 0,
        toJSON() {},
      }
    }
    try {
      // Estrutura real do ed-table: o handler Angular fica no <td>; a última
      // coluna (QTDE. jangadas / TEXT_LINK) tem âncora para o portal DTE.
      G.document.body.innerHTML = `<table><tbody><tr id="linha">
        <td id="cel-cnpj">${CNPJ_FORMATADO}</td>
        <td id="cel-cgf">CGF 123456</td>
        <td id="cel-jangadas"><a id="pai-dagua" href="https://portal-dte.sefaz.ce.gov.br">0</a></td>
      </tr></tbody></table>`
      const recebidos: string[] = []
      const tr = G.document.getElementById('linha')
      const celCnpj = G.document.getElementById('cel-cnpj')
      const ancora = G.document.getElementById('pai-dagua')
      tr.addEventListener('click', () => recebidos.push('tr'))
      celCnpj.addEventListener('click', () => recebidos.push('td'))
      ancora.addEventListener('click', () => recebidos.push('ancora-externa'))
      // O clique no <td> borbulha para o <tr> e nunca toca na âncora externa.
      celCnpj.dispatchEvent(new G.MouseEvent('click', { bubbles: true }))
      expect(recebidos).toEqual(['td', 'tr'])
      recebidos.length = 0
      const sequencia: SigaEstadoPagina[] = [
        estado({ contribuintes: [`RR FRIOS LTDA ${CNPJ_FORMATADO}`] }),
        estado({
          path: '/ui/contribuinte/54509552000159/downloads-assincronos',
          fase: 'downloads',
          cnpjAtual: CNPJ,
        }),
      ]
      let indice = 0
      const scriptDireto = scriptAcaoSiga(
        { tipo: 'selecionar-contribuinte', cnpj: CNPJ_FORMATADO },
        CNPJ,
      )!
      const retornoDireto = (0, eval)(scriptDireto)
      expect(retornoDireto).toBe('clicado:td')
      expect(recebidos).toEqual(['td', 'tr'])
      recebidos.length = 0
      const retornos: string[] = []
      const resultado = await conduzirSiga(
        {
          sleep: async () => {},
          execute: async (script: string) => {
            if (script.includes('temCallback')) {
              return sequencia[Math.min(indice++, sequencia.length - 1)]
            }
            const v = (0, eval)(script)
            retornos.push(String(v))
            return v
          },
        },
        { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
      )
      expect(resultado.ok).toBe(true)
      expect(retornos).toEqual(['clicado:td'])
      expect(recebidos).toEqual(['td', 'tr'])
      expect(resultado.trace).toContain('selecao:clicado:td')
      expect(JSON.stringify(resultado)).not.toContain('portal-dte')
    } finally {
      G.Element.prototype.getBoundingClientRect = rectOriginal
    }
  })

  it('script de seleção ignora href externo (DTE/ASTRA) fora de tabela', () => {
    const rectOriginal = G.Element.prototype.getBoundingClientRect
    G.Element.prototype.getBoundingClientRect = function () {
      return {
        width: 100,
        height: 20,
        left: 0,
        top: 0,
        right: 100,
        bottom: 20,
        x: 0,
        y: 0,
        toJSON() {},
      }
    }
    try {
      const script = scriptAcaoSiga(
        { tipo: 'selecionar-contribuinte', cnpj: CNPJ_FORMATADO },
        CNPJ,
      )!
      for (const href of [
        'https://portal-dte.sefaz.ce.gov.br',
        'http://intranet2.sefaz.ce.gov.br/astra/astraLogin.do?method=prepareLogon',
      ]) {
        G.document.body.innerHTML = `<a id="fora" href="${href}">${CNPJ_FORMATADO} RR FRIOS LTDA</a>`
        let clicou = false
        G.document.getElementById('fora').addEventListener('click', (e: Event) => {
          e.preventDefault()
          clicou = true
        })
        expect((0, eval)(script)).toBe('sem-alvo-seguro')
        expect(clicou).toBe(false)
      }
    } finally {
      G.Element.prototype.getBoundingClientRect = rectOriginal
    }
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
        path: '/ui/contribuinte/54509552000159/informacoes-fiscais/nfe',
        fase: 'contribuinte',
        cnpjAtual: CNPJ,
      }),
      estado({
        path: '/ui/contribuinte/54509552000159/downloads-assincronos',
        fase: 'downloads',
        cnpjAtual: CNPJ,
      }),
    ]
    let indice = 0
    const acoes: string[] = []
    const scriptsAcao: string[] = []
    const resultado = await conduzirSiga(
      {
        sleep: async () => {},
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return sequencia[Math.min(indice++, sequencia.length - 1)]
          }
          if (script.includes('social-certificado-digital')) {
            acoes.push('clicar-certificado')
          } else {
            acoes.push('acao')
            scriptsAcao.push(script)
          }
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
    // A rota aberta é a real da SPA: /ui/contribuinte/<14 dígitos>/downloads-assincronos.
    expect(scriptsAcao[0]).toContain('/ui/contribuinte/54509552000159/downloads-assincronos')
    expect(scriptsAcao[0]).not.toContain('54.509.552/0001-59')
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
    expect(resultado.ultimoEstado).toMatchObject({
      host: 'siga.sefaz.ce.gov.br',
      path: '/ui/selecao-contribuinte',
      contribuintes: 0,
    })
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
        path: '/ui/contribuinte/54509552000159/downloads-assincronos',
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
    expect(resultado.ultimoEstado).toBeDefined()
  })

  it('portal DTE fora do SIGA desiste com motivo e ultimoEstado sanitizado', async () => {
    const acoes: string[] = []
    const resultado = await conduzirSiga(
      {
        sleep: async () => {},
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return {
              host: 'portal-dte.sefaz.ce.gov.br',
              path: '/?token=segredo#x',
              dialogs: [],
              contribuintes: [],
              textos: [],
              menus: [],
              carregando: false,
            }
          }
          acoes.push(script)
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(false)
    expect(resultado.fase).toBe('dte-portal')
    expect(resultado.motivo).toBe('portal-nao-siga')
    expect(resultado.trace).toEqual(['dte-portal:desistir'])
    expect(resultado.ultimoEstado).toEqual({
      host: 'portal-dte.sefaz.ce.gov.br',
      path: '/',
      carregando: false,
      contribuintes: 0,
    })
    expect(JSON.stringify(resultado)).not.toContain('segredo')
    // Desistiu sem executar ação alguma no portal errado.
    expect(acoes).toEqual([])
  })

  it('página não encontrada não vira "pronto" e desiste com ultimoEstado', async () => {
    const resultado = await conduzirSiga(
      {
        sleep: async () => {},
        execute: async (script: string) => {
          if (script.includes('temCallback')) {
            return {
              host: 'siga.sefaz.ce.gov.br',
              path: '/ui/contribuinte/54509552000159/downloads-assincronos',
              dialogs: [],
              contribuintes: [],
              textos: ['Página não encontrada!'],
              menus: [],
              carregando: false,
              naoEncontrada: true,
            }
          }
          return 'ok'
        },
      },
      { cnpjFormatado: CNPJ_FORMATADO, cnpjDigitos: CNPJ, alvo: 'downloads' },
    )
    expect(resultado.ok).toBe(false)
    expect(resultado.motivo).toBe('pagina-nao-encontrada')
    expect(resultado.trace).toEqual(['downloads:desistir'])
    expect(resultado.ultimoEstado).toEqual({
      host: 'siga.sefaz.ce.gov.br',
      path: '/ui/contribuinte/54509552000159/downloads-assincronos',
      carregando: false,
      contribuintes: 0,
    })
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

  it('extrai contribuintes de linhas tr/td (tabelas PrimeNG)', () => {
    G.history.replaceState({}, '', '/siga.sefaz.ce.gov.br/ui/selecao-contribuinte')
    G.document.body.innerHTML = `
      <table><tbody>
        <tr><td>${CNPJ_FORMATADO}</td><td>CGF</td></tr>
        <tr><td>11.222.333/0001-81</td><td>OUTRA EMPRESA</td></tr>
      </tbody></table>
    `
    const bruto = (0, eval)(SIGA_PERCEBER_SCRIPT)
    const e = interpretarEstadoSiga(bruto)
    expect(e.contribuintes).toContain(`${CNPJ_FORMATADO} CGF`)
    expect(e.contribuintes).toContain('11.222.333/0001-81 OUTRA EMPRESA')
    expect(e.naoEncontrada).toBe(false)
  })

  it('sinaliza a tela curinga "Página não encontrada!" da SPA', () => {
    G.history.replaceState({}, '', '/ui/contribuinte/54509552000159/downloads-assincronos')
    G.document.body.innerHTML =
      '<app-unauthorized><div class="text-5xl">Página não encontrada!</div></app-unauthorized>'
    const bruto = (0, eval)(SIGA_PERCEBER_SCRIPT)
    const e = interpretarEstadoSiga(bruto)
    expect(e.naoEncontrada).toBe(true)
    expect(e.path).toBe('/ui/contribuinte/54509552000159/downloads-assincronos')
  })
})
