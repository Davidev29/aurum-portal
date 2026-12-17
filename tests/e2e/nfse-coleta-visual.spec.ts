/**
 * Visuais da NFS-e após o fim da emissão (sem Electron).
 *
 * Prova três superfícies da coleta:
 * - `/nfse` lista empresas ativas e abre a gestão;
 * - `/nfse/coletas` mostra o acervo coletado e as ações de escrita;
 * - `/central-notas-fiscais?tipo=nfse` mostra a aba NFS-e SOMENTE LEITURA.
 *
 * Pré-requisito: renderer em NFSE_VISUAL_BASE_URL (default http://localhost:3002,
 * `npm run dev:renderer`). Evidências: docs/evidencias/nfse-coleta/*.png
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'

const BASE_URL = process.env['NFSE_VISUAL_BASE_URL'] ?? 'http://localhost:3002'
const EVIDENCE_DIR = path.resolve(__dirname, '../../docs/evidencias/nfse-coleta')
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
  }
  const coleta = {
    id: 'coleta-1',
    chaveAcesso: '35503089998887770001660000000000009876543210987654',
    numero: '42',
    competencia: '2026-11',
    emitenteNome: 'Prestadora Demo',
    emitenteDocumento: '99888777000166',
    valorCentavos: 10000,
    situacao: 'coletada',
    origem: 'api',
    xmlRelativePath: 'Cliente/DEPARTAMENTOS/FISCAL/NFS-e/2026/11.2026/ENTRADA/NFS-E N° 42.xml',
    pdfRelativePath: 'Cliente/DEPARTAMENTOS/FISCAL/NFS-e/2026/11.2026/ENTRADA/NFS-E N° 42.pdf',
    direcao: 'entrada',
    pdfOrigem: 'auxiliar',
    createdAt: '2026-11-30T10:00:00.000Z',
  }
  const ok = (value) => Promise.resolve(value)
  window.aurumBitPortal = {
    clients: {
      list: () => ok([client]),
      get: () => ok(client),
      create: (input) => ok({ id: 'cli-novo', ...(input ?? {}) }),
      update: (input) => ok(input),
      delete: (id) => ok({ id }),
      listNotes: () => ok([]),
      listPartners: () => ok([]),
    },
    credentials: { list: () => ok([]), create: () => ok({}), reveal: () => ok({}) },
    certificates: { list: () => ok([]), stats: () => ok({}), details: () => ok(null) },
    services: { list: () => ok([]) },
    sessions: { list: () => ok([]) },
    settings: {
      get: () => ok({ filesModuleEnabled: false, nfseModuleEnabled: true, dfeModuleEnabled: true }),
      set: (input) => ok(input),
    },
    audit: { list: () => ok({ events: [] }) },
    generatedArtifacts: { list: () => ok([]) },
    files: {},
    templates: {},
    jobs: {},
    obligations: {},
    mandates: {},
    events: Object.fromEntries(
      [
        'onSessionsChanged',
        'onCertificatesChanged',
        'onClientsChanged',
        'onCredentialsChanged',
        'onObligationsChanged',
        'onNotificationsChanged',
        'onServicesChanged',
        'onImportProgress',
        'onDownloadProgress',
        'onSessionError',
        'onAppLocked',
        'onUpdateStatus',
      ].map((name) => [name, () => () => {}]),
    ),
    nfse: {
      status: () => ok({
        ok: true,
        ambienteDefault: 'homologacao',
        nfseModuleEnabled: true,
        nfseRealTransportEnabled: false,
        nfseProductionEnabled: false,
        simulado: true,
      }),
      coletas: {
        list: () => ok([coleta]),
        import: () => ok({ canceled: true }),
        buscar: () => ok({ encontradas: 0, novas: 0, atualizadas: 0, simulado: true, tomadas: [] }),
        get: () => ok(coleta),
        remove: (id) => ok({ deleted: true, id }),
        regenerarPdf: () => ok({ name: 'danfse.pdf', mime: 'application/pdf', bytesBase64: '', relativePath: coleta.pdfRelativePath }),
        health: () => ok({
          ambiente: 'homologacao',
          flags: { nfseModuleEnabled: true, dfeNfseEnabled: true, transporteReal: false, producao: false },
          items: [{ clientId: 'cli-demo', cnpjConsulta: '11222333000181', ambiente: 'homologacao', ultNsu: '77', lastSyncAt: '2026-11-30T10:00:00.000Z', lastError: null, backoffUntil: null, errorCount: 0, proximoPermitido: null, emBackoff: false }],
        }),
        counts: () => ok({ todas: 1, entrada: 1, saida: 0, indefinida: 0 }),
      },
    },
    dfe: {
      documents: { counts: () => ok([]) },
      workerStatus: () => ok(null),
      sync: () => ok({}),
      syncAll: () => ok({}),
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

test.describe('NFS-e coleta — fluxo visual', () => {
  test('tela de empresas redireciona para a Central e a gestão abre em /nfse/coletas', async ({
    page,
  }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await stubPortal(page)

    // A lista de cards de empresas não existe mais: /nfse cai na aba NFS-e
    // da Central de notas.
    await page.goto('/nfse')
    await expect(page).toHaveURL(/\/central-notas-fiscais\/?\?tipo=nfse/)
    await expect(page.getByRole('tab', { name: /NFS-e/ })).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '01-nfse-redirect-central.png')

    // A gestão de coletas tem o próprio seletor de empresa (sem tela de cards).
    await page.goto('/nfse/coletas?clientId=cli-demo')
    await expect(page.getByRole('button', { name: /Buscar no ADN/ }).first()).toBeVisible()
    await expect(page.getByText('Prestadora Demo')).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '02-nfse-coletas-gestao.png')

    expect(pageErrors).toEqual([])
  })

  test('aba NFS-e da Central é somente leitura', async ({ page }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await stubPortal(page)

    await page.goto('/central-notas-fiscais?clientId=cli-demo&tipo=nfse')
    await expect(
      page.getByText('NFS-e · documentos fiscais coletados (ADN/importação) · PDF + XML no acervo'),
    ).toBeVisible()
    await expect(page.getByText('Prestadora Demo')).toBeVisible()
    // Somente leitura: sem busca, importação ou remoção.
    await expect(page.getByRole('button', { name: 'Buscar no ADN' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Importar' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Remover' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: /Gerenciar/ })).toBeVisible()
    await expectNoBreakage(page, pageErrors)
    await shot(page, '03-central-nfse-readonly.png')

    expect(pageErrors).toEqual([])
  })

  test('popup do Bot é enxuto: sem telemetria nem pipeline dentro dele', async ({ page }) => {
    const pageErrors: Error[] = []
    page.on('pageerror', (error) => pageErrors.push(error))
    await stubPortal(page)

    await page.goto('/central-notas-fiscais')
    await page.getByRole('button', { name: /^Bot DF-e:/ }).click()

    // Popup pequeno, com o estado e a ação — nada de listas de telemetria
    // nem do pipeline por CNPJ (feedback fica nos toasts/dock).
    const botPopover = page.getByRole('dialog', { name: 'Status do Bot DF-e' })
    await expect(botPopover).toBeVisible()
    await expect(botPopover.getByRole('button', { name: /Verificar integridade/ })).toBeVisible()
    await expect(botPopover.getByText(/Busca em segundo plano/)).toHaveCount(0)
    await expect(botPopover.getByText(/Acervo monitorado/)).toHaveCount(0)
    await expect(botPopover.getByText(/Pipeline de Sincronização/)).toHaveCount(0)
    const box = await botPopover.boundingBox()
    expect(box?.width ?? 999).toBeLessThanOrEqual(340)
    await expectNoBreakage(page, pageErrors)
    await shot(page, '04-bot-compact.png')

    expect(pageErrors).toEqual([])
  })
})
