/**
 * Visuais do fluxo do emissor NFS-e — Fases 0–3 (sem Electron).
 *
 * Padrão herdado de tests/e2e/aurumbit-portal.spec.ts: lá o preload injeta
 * `window.aurumBitPortal` dentro do Electron. Aqui, fora do Electron (Chromium
 * puro contra o renderer Next), o stub abaixo cumpre o mesmo papel via
 * `addInitScript`, com dados de demonstração somente-leitura — nenhuma
 * emissão real é disparada, nenhum segredo é usado.
 *
 * Pré-requisito: renderer acessível em NFSE_VISUAL_BASE_URL
 * (default http://localhost:3002 — `npm run dev:renderer`).
 * Evidências: docs/evidencias/nfse-fluxo/*.png
 *
 * O que este spec prova: alinhamento dos modais (role=dialog visível e
 * estável), ausência de quebra (nenhum pageerror) e de overflow horizontal
 * por passo. O que ele NÃO prova (roteiro no dono, Fase 4): emissão real
 * no portal — ver docs/NFSE_VALIDACAO_FLUXO.md.
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const BASE_URL = process.env['NFSE_VISUAL_BASE_URL'] ?? 'http://localhost:3002'
const EVIDENCE_DIR = path.resolve(__dirname, '../../docs/evidencias/nfse-fluxo')
mkdirSync(EVIDENCE_DIR, { recursive: true })

test.use({ baseURL: BASE_URL })

const STUB_SCRIPT = `
(() => {
  const client = {
    id: 'cli-demo',
    type: 'PJ',
    name: 'Empresa Demo LTDA',
    document: '11222333000181',
    status: 'active',
    nfseEmissionEnabled: true,
    nfseEnabledAt: '2026-01-15T00:00:00.000Z',
  }
  const ok = (value) => Promise.resolve(value)
  const created = (prefix) => (input) => ok({ id: prefix + '-novo', ...(input ?? {}) })
  window.aurumBitPortal = {
    clients: {
      list: () => ok([client]),
      get: () => ok(client),
      create: created('cli'),
      update: (input) => ok(input),
      delete: (id) => ok({ id }),
      listNotes: () => ok([]),
      listPartners: () => ok([]),
    },
    credentials: { list: () => ok([]), create: created('cred'), reveal: () => ok({}) },
    certificates: { list: () => ok([]), stats: () => ok({}), details: () => ok(null) },
    services: { list: () => ok([]) },
    sessions: { list: () => ok([]) },
    settings: { get: () => ok({ filesModuleEnabled: false, nfseModuleEnabled: true }) },
    audit: { list: () => ok({ events: [] }) },
    generatedArtifacts: { list: () => ok([]) },
    files: {},
    templates: {},
    jobs: {},
    obligations: {},
    mandates: {},
    events: {
      onSessionsChanged: () => () => {},
      onCertificatesChanged: () => () => {},
      onClientsChanged: () => () => {},
      onCredentialsChanged: () => () => {},
      onObligationsChanged: () => () => {},
      onNotificationsChanged: () => () => {},
      onServicesChanged: () => () => {},
      onImportProgress: () => () => {},
      onDownloadProgress: () => () => {},
      onSessionError: () => () => {},
      onAppLocked: () => () => {},
      onUpdateStatus: () => () => {},
    },
    nfse: {
      status: () => ok({ ok: true, modulo: 'nfse', ambiente: 'homologacao' }),
      catalogos: () => ok({}),
      fila: { list: () => ok([]), retry: (id) => ok({ id }), cancel: (id) => ok({ id }), status: (id) => ok({ id }) },
      tomadores: {
        list: () => ok([{ id: 'tom-1', name: 'Tomador Demo', document: '04252011000110', email: 'tomador@demo.local' }]),
        create: created('tom'),
        update: (input) => ok(input),
        delete: (id) => ok({ id }),
      },
      profiles: {
        list: () => ok([{ id: 'prof-1', name: 'Consultoria', slug: 'consultoria' }]),
        create: created('prof'),
        update: (input) => ok(input),
        delete: (id) => ok({ id }),
        versions: () => ok([]),
        createVersion: created('profver'),
      },
      notes: { listByClient: () => ok([]), documents: () => ok([]) },
      dashboard: () => ok({ resumo: { totalNotas: 0, emitidasMes: 0, totalMes: 0, pendentes: 0, falhas: 0, coletas: 0 }, notas: [], coletas: [] }),
      coletas: {
        list: () => ok([]),
        import: () => ok({ canceled: true }),
        buscar: () => ok({ encontradas: 0, novas: 0, atualizadas: 0, simulado: true, tomadas: [] }),
        get: (id) => ok(null),
        remove: (id) => ok({ deleted: true }),
      },
      taxSettings: { get: () => ok(null), save: (input) => ok(input) },
      emitir: () => { throw new Error('Emissao desabilitada no modo visual (stub)') },
      preview: () => ok({ ok: true }),
      reemitir: () => { throw new Error('Reemissao desabilitada no modo visual (stub)') },
      exportarLote: () => ok({ ok: true }),
      verificarStatus: () => ok({ ok: true }),
      clientsEnabled: () => ok({ ok: true }),
      windowOpen: () => ok({ ok: true }),
    },
  }
})()
`

async function stubPortal(page: Page): Promise<void> {
  await page.addInitScript(STUB_SCRIPT)
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: path.join(EVIDENCE_DIR, name), fullPage: true })
}

async function expectNoBreakage(page: Page, pageErrors: Error[]): Promise<void> {
  expect(pageErrors, `pageerrors em ${page.url()}`).toEqual([])
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(overflow, `overflow horizontal em ${page.url()}`).toBeLessThanOrEqual(1)
}

test.describe('NFS-e emissor — fluxo visual', () => {
  test('percorre /nfse → /nfse/painel → /nfse/emitir com dialogs alinhados', async ({ page }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await stubPortal(page)

    // 01 — lista de empresas emissoras
    await page.goto('/nfse')
    await expect(page.getByRole('heading', { name: 'Empresas emissoras' })).toBeVisible()
    await expect(page.getByText('Empresa Demo LTDA')).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '01-nfse-empresas.png')

    // 02 — painel da empresa (visão geral)
    await stubPortal(page)
    await page.goto('/nfse/painel?clientId=cli-demo')
    await expect(page.getByRole('heading', { name: 'Empresa Demo LTDA' })).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '02-painel-overview.png')

    // 03/04 — aba Tomadores + dialog Novo tomador
    await page.getByText('Tomadores', { exact: true }).first().click()
    await expect(page.getByText('Tomador Demo')).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '03-painel-tomadores.png')
    await page.getByRole('button', { name: 'Novo tomador' }).first().click()
    const tomadorDialog = page.getByRole('dialog')
    await expect(tomadorDialog).toBeVisible()
    await page.waitForTimeout(400)
    await expectNoBreakage(page, pageErrors)
    await shot(page, '04-dialog-tomador.png')
    await page.keyboard.press('Escape')

    // 05/06 — aba Perfis + dialog Novo perfil
    await page.getByText('Perfis de serviço', { exact: true }).first().click()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '05-painel-perfis.png')
    await page.getByRole('button', { name: 'Novo perfil' }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.waitForTimeout(400)
    await expectNoBreakage(page, pageErrors)
    await shot(page, '06-dialog-perfil.png')
    await page.keyboard.press('Escape')

    // 07 — tela de emissão
    await stubPortal(page)
    await page.goto('/nfse/emitir?clientId=cli-demo')
    await page.getByRole('button', { name: /2\. Tomador/ }).click()
    await expect(page.getByRole('button', { name: 'Novo tomador' })).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '07-emitir-form.png')

    // 08 — dialog Novo tomador no emitir
    await page.getByRole('button', { name: 'Novo tomador' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.waitForTimeout(400)
    await expectNoBreakage(page, pageErrors)
    await shot(page, '08-emitir-dialog-tomador.png')
    await page.keyboard.press('Escape')

    // 09 — dialog Novo perfil no emitir
    await page.getByRole('button', { name: /3\. Serviço/ }).click()
    await page.getByRole('button', { name: 'Novo perfil' }).click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.waitForTimeout(400)
    await expectNoBreakage(page, pageErrors)
    await shot(page, '09-emitir-dialog-perfil.png')

    expect(pageErrors).toEqual([])
  })

  test('janela isolada do emissor (?emitter=1) navega entre todos os 9 menus sem conflito com AppShell nem remount', async ({
    page,
  }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await stubPortal(page)

    await page.goto('/nfse/painel?clientId=cli-demo&emitter=1')
    const emitterShell = page.locator('[data-emitter-shell="1"]')
    await expect(emitterShell).toBeVisible()
    await expect(page.locator('[data-app-shell="1"]')).toHaveCount(0)

    // Marca a instância do DOM do shell para provar que nenhum clique de menu o desmonta.
    await page.evaluate(() => {
      const el = document.querySelector('[data-emitter-shell="1"]') as HTMLElement | null
      if (el) el.dataset.instanceStamp = 'persistent-emitter-shell'
    })

    const nav = page.getByRole('navigation', { name: 'Navegação do emissor' })
    const sequence: Array<{ label: string; expectedText: string }> = [
      { label: 'Visão geral', expectedText: 'Emitir agora' },
      { label: 'Emitir NFS-e', expectedText: 'Passo 1 de 4' },
      { label: 'Saídas (emitidas)', expectedText: 'Nenhuma saída emitida' },
      { label: 'Entradas (tomadas)', expectedText: 'Nenhuma entrada encontrada' },
      { label: 'Tomadores', expectedText: 'Tomadores desta empresa' },
      { label: 'Perfis de serviço', expectedText: 'Perfis de serviço desta empresa' },
      { label: 'Relatórios', expectedText: 'Exportação em lote' },
      { label: 'Fila e status', expectedText: 'Fila vazia' },
      { label: 'Configurações NFS-e', expectedText: 'Alíquotas e regime tributário' },
      // Volta rápida entre menus para validar ausência de pulo/conflito
      { label: 'Saídas (emitidas)', expectedText: 'Nenhuma saída emitida' },
      { label: 'Configurações NFS-e', expectedText: 'Alíquotas e regime tributário' },
      { label: 'Emitir NFS-e', expectedText: 'Passo 1 de 4' },
      { label: 'Visão geral', expectedText: 'Emitir agora' },
    ]

    for (const step of sequence) {
      const link = nav.getByRole('link', { name: step.label, exact: true })
      await link.click()
      await expect(link).toHaveAttribute('aria-current', 'page')
      await expect(page.getByText(step.expectedText).first()).toBeVisible()
      await expect(page.locator('[data-app-shell="1"]')).toHaveCount(0)

      const stamp = await page.evaluate(
        () =>
          (document.querySelector('[data-emitter-shell="1"]') as HTMLElement | null)?.dataset
            .instanceStamp,
      )
      expect(stamp).toBe('persistent-emitter-shell')
      await expectNoBreakage(page, pageErrors)
    }

    expect(pageErrors).toEqual([])
  })
})
