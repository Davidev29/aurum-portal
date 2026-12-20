/**
 * Testes focados das transições main-side que alimentam a animação visual.
 * A URL é apenas fase: nenhum destes caminhos pode virar prova de login.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  WebContentsView: class {},
  app: { isPackaged: true, getPath: () => '' },
  dialog: {},
  session: { fromPartition: () => ({}) },
  shell: {},
}))

vi.mock('../../electron/main/db/repositories/audit', () => ({
  appendAuditEvent: vi.fn(),
  allAuditEvents: vi.fn(() => []),
}))

vi.mock('../../electron/main/db/repositories/recipes', () => ({
  getRecipeByService: vi.fn(),
  recordRecipeOutcome: vi.fn(),
  saveRecipe: vi.fn(),
}))

import { SessionManager } from '../../electron/main/sessions/manager'
import { getRecipeByService } from '../../electron/main/db/repositories/recipes'
import type { RecipeDefinition } from '../../shared/recipe'

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyRecord = Record<string, any>

function fakeRecord(overrides: AnyRecord = {}): AnyRecord {
  return {
    id: 'sessao-teste',
    serviceId: 'servico-teste',
    serviceSlug: 'fgts-digital',
    authMethod: 'certificate',
    status: 'awaiting_login',
    statusMessage: 'Aguardando autenticacao no portal...',
    requiresHumanAction: false,
    closed: false,
    recipeRunning: false,
    background: false,
    revealedByUser: false,
    watcher: null,
    popups: new Set(),
    win: {
      isDestroyed: () => false,
      isMinimized: () => false,
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn(),
      getContentSize: () => [1000, 800],
    },
    view: {
      setBounds: vi.fn(),
      webContents: {
        focus: vi.fn(),
        isDestroyed: () => false,
        reload: vi.fn(),
        getURL: () => 'https://siga.sefaz.ce.gov.br/ui/selecao-contribuinte',
        canGoBack: () => false,
        canGoForward: () => false,
      },
    },
    ...overrides,
  }
}

function manager(): SessionManager {
  return new SessionManager({
    db: {},
    onSessionsChanged: vi.fn(),
  } as any)
}

const FGTS_RECIPE: RecipeDefinition = {
  version: 1,
  service: 'fgts-digital',
  auth: 'certificate',
  steps: [{ action: 'evaluate', script: 'true' }],
  postLogin: { selectors: ['lib-fgtsd-info-perfil'], timeoutMs: 5_000 },
  autoSubmit: false,
  onFailure: 'manual',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getRecipeByService).mockReturnValue({ definition: FGTS_RECIPE } as any)
})

describe('updateHopStatus — host e pathname como fase visual', () => {
  const cases: Array<[string, string, string]> = [
    [
      'SSO SEFAZ-CE com session_code',
      'https://sso.sefaz.ce.gov.br/cb?session_code=ABC&tab_id=T1',
      'Lendo certificado digital...',
    ],
    [
      'Meu BC',
      'https://meubc.bcb.gov.br/meubc/autenticar?code=ABC',
      'Lendo certificado digital...',
    ],
    [
      'Keycloak/JUCEC',
      'https://portalservicos.jucec.ce.gov.br/auth/realms/govbr/protocol/openid-connect/auth?state=ABC',
      'Identificando com gov.br...',
    ],
    [
      'callback /acessogov do FGTS',
      'https://fgtsdigital.sistema.gov.br/portal/acessogov?code=ABC',
      'Confirmando acesso ao portal...',
    ],
    ['mTLS gov.br', 'https://certificado.sso.acesso.gov.br/login', 'Lendo certificado digital...'],
    [
      'callback Redesim',
      'https://www.gov.br/empresas-e-negocios/loginunico_token?code=ABC',
      'Confirmando acesso ao portal...',
    ],
  ]

  it.each(cases)('%s', (_name, url, expected) => {
    const record = fakeRecord()
    ;(manager() as any).updateHopStatus(record, url)
    expect(record.statusMessage).toBe(expected)
    expect(record.statusMessage).not.toContain('ABC')
  })

  it('reconhece a rota SPA #/certificado sem ecoar o fragmento', () => {
    const record = fakeRecord({ serviceSlug: 'dte-sefaz-ce' })
    ;(manager() as any).updateHopStatus(
      record,
      'https://portal-dte.sefaz.ce.gov.br/#/certificado?code=ABC',
    )
    expect(record.statusMessage).toBe('Lendo certificado digital...')
    expect(record.statusMessage).not.toContain('ABC')
  })

  it('não sobrescreve mensagem quando o humano já está agindo', () => {
    const record = fakeRecord({ requiresHumanAction: true, statusMessage: 'Escolha seu perfil' })
    ;(manager() as any).updateHopStatus(record, 'https://sso.acesso.gov.br/login')
    expect(record.statusMessage).toBe('Escolha seu perfil')
  })
})

describe('FGTS Digital — revelação do perfil mantém o watcher ativo', () => {
  it('arma o watcher com a receita da sessão sem alterar status nem autenticar', () => {
    const instance = manager() as any
    const startWatcher = vi.spyOn(instance, 'startWatcher').mockImplementation(() => undefined)
    const record = fakeRecord({
      serviceSlug: 'fgts-digital',
      status: 'awaiting_login',
      statusMessage: 'Conectando ao portal com certificado digital...',
    })

    instance.maybeRevealFgtsProfileStep(
      'https://fgtsdigital.sistema.gov.br/portal/escolhaPerfil',
      record,
    )

    expect(record.requiresHumanAction).toBe(true)
    expect(record.status).toBe('awaiting_login')
    expect(startWatcher).toHaveBeenCalledTimes(1)
    expect(startWatcher.mock.calls[0]?.[1]).toMatchObject({
      service: 'fgts-digital',
      auth: 'certificate',
    })
    expect(record.view.webContents.focus).toHaveBeenCalled()
  })
})

describe('sessão headless de worker (background)', () => {
  it('listVisible esconde sessões de automação; list mantém o uso interno', () => {
    const instance = manager() as any
    instance.sessions.set('worker', fakeRecord({ id: 'worker', background: true }))
    instance.sessions.set('operador', fakeRecord({ id: 'operador', background: false }))
    expect(instance.listVisible().map((s: { id: string }) => s.id)).toEqual(['operador'])
    expect(
      instance
        .list()
        .map((s: { id: string }) => s.id)
        .sort(),
    ).toEqual(['operador', 'worker'])
  })

  it('não mostra, não foca e não redimensiona a view sem pedido do operador', () => {
    const record = fakeRecord({ background: true, revealedByUser: false })
    ;(manager() as any).revealPortal(record)
    expect(record.win.show).not.toHaveBeenCalled()
    expect(record.win.focus).not.toHaveBeenCalled()
    expect(record.view.setBounds).not.toHaveBeenCalled()
    expect(record.view.webContents.focus).not.toHaveBeenCalled()
  })

  it('revela normalmente quando o operador pede (revealedByUser)', () => {
    const record = fakeRecord({ background: true, revealedByUser: true })
    ;(manager() as any).revealPortal(record)
    expect(record.win.show).toHaveBeenCalled()
    expect(record.win.focus).toHaveBeenCalled()
    expect(record.view.setBounds).toHaveBeenCalled()
  })

  it('focus pela UI marca a sessão como revelada e mostra a janela', () => {
    const instance = manager() as any
    const record = fakeRecord({
      background: true,
      revealedByUser: false,
      status: 'authenticated',
    })
    instance.sessions.set('sessao-teste', record)
    instance.focus('sessao-teste')
    expect(record.revealedByUser).toBe(true)
    expect(record.win.show).toHaveBeenCalled()
  })

  it('orçamento de reinício duro: 2 automáticos por partição/hora; operador não é limitado', async () => {
    const instance = manager() as any
    const clearStorageData = vi.fn(async () => undefined)
    const clearCache = vi.fn(async () => undefined)
    const record = fakeRecord({
      id: 'worker',
      background: true,
      partition: 'persist:client:worker',
    })
    record.view.webContents.session = { clearStorageData, clearCache }
    instance.sessions.set('worker', record)

    await instance.limparArmazenamento('worker')
    await instance.limparArmazenamento('worker')
    await expect(instance.limparArmazenamento('worker')).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect(clearStorageData).toHaveBeenCalledTimes(2)
    expect(record.view.webContents.reload).toHaveBeenCalledTimes(2)

    const operador = fakeRecord({
      id: 'operador',
      background: false,
      partition: 'persist:client:operador',
    })
    const clearOperador = vi.fn(async () => undefined)
    operador.view.webContents.session = { clearStorageData: clearOperador, clearCache }
    instance.sessions.set('operador', operador)
    for (let i = 0; i < 3; i += 1) await instance.limparArmazenamento('operador')
    expect(clearOperador).toHaveBeenCalledTimes(3)
  })
})
