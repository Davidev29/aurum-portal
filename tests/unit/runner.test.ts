import { describe, expect, it, vi } from 'vitest'
import {
  runRecipe,
  safeExecute,
  TWO_FACTOR_SIGNAL,
  waitForUrlMatch,
  type RecipeTarget,
} from '../../electron/main/recipes/runner'
import { recipeValues } from '../../electron/main/recipes/core'
import type { RecipeDefinition, RecipeStep } from '../../shared/recipe'

function fakeTarget(urls: string[]): RecipeTarget & { advance(): void } {
  let index = 0
  const target = {
    executeJavaScript: async <T = unknown>() => null as T,
    loadURL: async () => undefined,
    getURL: () => urls[Math.min(index, urls.length - 1)] ?? '',
    isDestroyed: () => false,
    advance: () => {
      index += 1
    },
  }
  return target
}

const noSleep = async () => undefined

describe('waitForUrlMatch', () => {
  it('passa imediatamente quando a URL satisfaz as guardas', async () => {
    const target = fakeTarget(['https://contas.acesso.gov.br/seguranca'])
    const result = await waitForUrlMatch(
      target,
      { urlIncludes: ['contas.acesso.gov.br'], urlExcludes: ['autenticacao'], timeoutMs: 1_000 },
      noSleep,
    )
    expect(result.ok).toBe(true)
  })

  it('recusa páginas excluídas mesmo satisfazendo a inclusão', async () => {
    const target = fakeTarget(['https://cav.receita.fazenda.gov.br/autenticacao/login'])
    const result = await waitForUrlMatch(
      target,
      {
        urlIncludes: ['cav.receita.fazenda.gov.br'],
        urlExcludes: ['autenticacao/'],
        timeoutMs: 200,
      },
      noSleep,
    )
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('timeout')
  })

  it('espera a navegação sair da interstitial sem injeção no documento', async () => {
    const target = fakeTarget([
      'https://cav.receita.fazenda.gov.br/autenticacao/login',
      'https://cav.receita.fazenda.gov.br/autenticacao/login',
      'https://contas.acesso.gov.br/inicializacao-autenticacao-openid',
    ])
    let polls = 0
    const sleep = async () => {
      polls += 1
      if (polls === 1) target.advance()
      if (polls === 2) target.advance()
    }
    const result = await waitForUrlMatch(
      target,
      {
        urlIncludes: [
          'cav.receita.fazenda.gov.br',
          'contas.acesso.gov.br',
          'sso.acesso.gov.br',
          'certificado.sso.acesso.gov.br',
        ],
        urlExcludes: ['autenticacao/'],
        timeoutMs: 5_000,
      },
      sleep,
    )
    expect(result.ok).toBe(true)
    expect(polls).toBe(2)
  })

  it('falha quando o documento some durante a espera', async () => {
    const target = {
      ...fakeTarget(['about:blank']),
      isDestroyed: () => true,
    }
    const result = await waitForUrlMatch(target, { timeoutMs: 1_000 }, noSleep)
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('encerrada')
  })

  it('trata URL maiúscula e mixed case corretamente', async () => {
    const target = fakeTarget(['HTTPS://SSO.ACESSO.GOV.BR/Login'])
    const result = await waitForUrlMatch(
      target,
      { urlIncludes: ['sso.acesso.gov.br'], timeoutMs: 1_000 },
      noSleep,
    )
    expect(result.ok).toBe(true)
  })
})

describe('detecção antecipada de 2FA (retorno da SSO gov.br)', () => {
  function recipeWith(steps: RecipeStep[]): RecipeDefinition {
    return {
      version: 1,
      service: 'ecac',
      auth: 'certificate',
      steps,
      postLogin: {
        selectors: ['text=Sair'],
        urlIncludes: ['sso.acesso.gov.br'],
        timeoutMs: 500,
      },
      autoSubmit: false,
      onFailure: 'manual',
      twoFactorSelectors: ['input[autocomplete="one-time-code"]'],
    }
  }

  function scriptedTarget(options: {
    evaluateDetail?: string
    interstitial?: { captcha: boolean; twoFactor: boolean }
  }): RecipeTarget {
    const interstitial = options.interstitial ?? { captcha: false, twoFactor: false }
    let detectCalls = 0
    return {
      executeJavaScript: async <T>(code: string): Promise<T> => {
        if (code.includes('recentResourceCount')) {
          return {
            readyState: 'complete',
            busyVisible: false,
            recentResourceCount: 0,
            href: 'https://sso.acesso.gov.br/login',
            recognized: true,
          } as T
        }
        // A 1ª sonda (antes do passo) está limpa; a 2ª (após o último passo)
        // é onde a 2FA aparece — prova da checagem antecipada antes do postLogin.
        if (code.includes('const captchaSelectors')) {
          detectCalls += 1
          return (detectCalls >= 2 ? interstitial : { captcha: false, twoFactor: false }) as T
        }
        // Script de postLogin com guarda de URL: se chegar a ser executado,
        // o resultado seria 'authenticated' — o teste prova que não chega.
        if (code.includes('const includes =') && code.includes('const excludes =')) {
          return { ok: true, selector: null, detail: 'elemento encontrado' } as T
        }
        if (code.includes('await (async () => {')) {
          return { ok: true, selector: null, detail: options.evaluateDetail ?? 'evaluate ok' } as T
        }
        if (code.includes('function __pvFind')) {
          return { ok: true, selector: null, detail: 'click' } as T
        }
        return null as T
      },
      loadURL: async () => undefined,
      getURL: () => 'https://sso.acesso.gov.br/login',
      isDestroyed: () => false,
    }
  }

  it('revela imediatamente quando o evaluate da T2 devolve aguardando-2fa', async () => {
    const result = await runRecipe({
      recipe: recipeWith([
        {
          action: 'evaluate',
          script: 'return "aguardando-2fa";',
          timeoutMs: 100,
          readinessMs: 0,
        } as RecipeStep,
      ]),
      values: recipeValues({}),
      target: scriptedTarget({ evaluateDetail: TWO_FACTOR_SIGNAL }),
      allowedDomains: [],
      sleep: noSleep,
    })
    expect(result.status).toBe('manual')
    expect(result.twoFactorDetected).toBe(true)
    expect(result.captchaDetected).toBe(false)
    expect(result.failedStep).toBeNull()
    expect(result.message).toContain('duas etapas')
  })

  it('checa interstitials após o último passo, antes do postLogin longo', async () => {
    const result = await runRecipe({
      recipe: recipeWith([
        { action: 'click', selectors: ['#ok'], timeoutMs: 100, readinessMs: 0 } as RecipeStep,
      ]),
      values: recipeValues({}),
      target: scriptedTarget({ interstitial: { captcha: false, twoFactor: true } }),
      allowedDomains: [],
      sleep: noSleep,
    })
    expect(result.status).toBe('manual')
    expect(result.twoFactorDetected).toBe(true)
    expect(result.failedStep).toBeNull()
  })
})

describe('safeExecute (limite duro de tempo)', () => {
  const baseTarget = (override: Partial<RecipeTarget>): RecipeTarget => ({
    executeJavaScript: async <T = unknown>() => null as T,
    loadURL: async () => undefined,
    getURL: () => 'https://portal.gov.br/',
    isDestroyed: () => false,
    ...override,
  })

  it('retorna o resultado do script quando ele responde a tempo', async () => {
    const value = { ok: true, selector: null, detail: 'clique' }
    const target = baseTarget({
      executeJavaScript: async <T = unknown>() => value as unknown as T,
    })
    const result = await safeExecute(target, 'script', 1_000)
    expect(result).toEqual(value)
  })

  it('retorna null quando o script rejeita (pagina destruida)', async () => {
    const target = baseTarget({
      executeJavaScript: async () => {
        throw new Error('context destroyed')
      },
    })
    const result = await safeExecute(target, 'script', 1_000)
    expect(result).toBeNull()
  })

  it('aborta a página e retorna null quando o evaluate fica suspenso para sempre', async () => {
    const stopped = vi.fn()
    const target = baseTarget({
      executeJavaScript: () => new Promise(() => {}), // nunca resolve (suspenso até a página parar de carregar)
      stop: stopped,
    })
    const started = Date.now()
    const result = await safeExecute(target, 'script', 80)
    const elapsed = Date.now() - started
    expect(result).toBeNull()
    expect(stopped).toHaveBeenCalledTimes(1)
    expect(elapsed).toBeLessThan(5_000)
  })
})
