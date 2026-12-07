/* global document window __DOCS__ __CLIENTS__ __PDF_B64__ */
/**
 * Conferência visual da Central DF-e no navegador (sem Electron):
 * sobe o renderer (`npm run dev:renderer`, porta 3002), injeta um mock do
 * preload com documentos de ENTRADA/SAÍDA/AMBAS/RESUMO/CT-e e exercita
 * filtros (direção, contraparte, Hoje), seleção por clique, menu do botão
 * direito e preview — com screenshots em docs/evidencias/dfe/ui-check/.
 *
 * Uso: npx tsx scripts/verify-dfe-ui-check.mjs  (ou node, com o dev rodando)
 */
import { chromium } from 'playwright'
import { readFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'docs', 'evidencias', 'dfe', 'ui-check')
mkdirSync(outDir, { recursive: true })

const pdfB64 = readFileSync(path.join(root, 'docs/evidencias/dfe/danfe55-layout-v3.pdf')).toString(
  'base64',
)

function ymd(d) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const today = ymd(new Date())
const yesterdayDate = new Date(Date.now() - 86400000)
const yesterday = ymd(yesterdayDate)
const oldDate = new Date(Date.now() - 5 * 86400000)
const old = ymd(oldDate)

const ALPHA = '11222333000181'
const BETA = '12345678000195'
const EXT = '99999999000199'
const EXT2 = '88888888000188'
const TRANSP = '22334455000166'
const chave = (emit, n) =>
  `35${'2612'}${emit}55${'001'}${String(n).padStart(9, '0')}1${'00001234'}0`
const chaveCte = (emit, n) =>
  `35${'2612'}${emit}57${'001'}${String(n).padStart(9, '0')}1${'00001234'}0`

const DOCS = [
  {
    id: 'doc-entrada',
    companyId: 'alpha',
    chaveAcesso: chave(EXT, 101),
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000101',
    status: 'COMPLETO',
    direcao: 'ENTRADA',
    emitenteCnpj: EXT,
    emitenteNome: 'FORNECEDOR EXTERNO SA',
    destinatarioCnpj: ALPHA,
    destinatarioNome: 'ALPHA INDUSTRIA LTDA',
    tomadorCnpj: ALPHA,
    tomadorNome: 'ALPHA INDUSTRIA LTDA',
    cfop: '1102',
    numero: '101',
    serie: '1',
    valorTotal: '1234.56',
    dataEmissao: `${today}T10:00:00-03:00`,
    xmlPath: 'x/entrada.xml',
    xmlHash: 'a'.repeat(64),
    rawResumoJson: null,
    createdAt: `${today}T13:00:00.000Z`,
    updatedAt: `${today}T13:00:00.000Z`,
    companyName: 'ALPHA INDUSTRIA LTDA',
    companyCnpj: ALPHA,
  },
  {
    id: 'doc-saida',
    companyId: 'alpha',
    chaveAcesso: chave(ALPHA, 102),
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000102',
    status: 'COMPLETO',
    direcao: 'SAIDA',
    emitenteCnpj: ALPHA,
    emitenteNome: 'ALPHA INDUSTRIA LTDA',
    destinatarioCnpj: EXT2,
    destinatarioNome: 'CLIENTE EXTERNO LTDA',
    tomadorCnpj: EXT2,
    tomadorNome: 'CLIENTE EXTERNO LTDA',
    cfop: '5102',
    numero: '102',
    serie: '1',
    valorTotal: '98765.43',
    dataEmissao: `${yesterday}T10:00:00-03:00`,
    xmlPath: 'x/saida.xml',
    xmlHash: 'b'.repeat(64),
    rawResumoJson: null,
    createdAt: `${yesterday}T13:00:00.000Z`,
    updatedAt: `${yesterday}T13:00:00.000Z`,
    companyName: 'ALPHA INDUSTRIA LTDA',
    companyCnpj: ALPHA,
  },
  {
    id: 'doc-ambas',
    companyId: 'alpha',
    chaveAcesso: chave(BETA, 103),
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000103',
    status: 'COMPLETO',
    direcao: 'AMBAS',
    emitenteCnpj: BETA,
    emitenteNome: 'BETA VAREJO S/A',
    destinatarioCnpj: ALPHA,
    destinatarioNome: 'ALPHA INDUSTRIA LTDA',
    tomadorCnpj: ALPHA,
    tomadorNome: 'ALPHA INDUSTRIA LTDA',
    cfop: '5102',
    numero: '103',
    serie: '1',
    valorTotal: '500.00',
    dataEmissao: `${today}T09:00:00-03:00`,
    xmlPath: 'x/ambas.xml',
    xmlHash: 'c'.repeat(64),
    rawResumoJson: null,
    createdAt: `${today}T12:00:00.000Z`,
    updatedAt: `${today}T12:00:00.000Z`,
    companyName: 'ALPHA INDUSTRIA LTDA',
    companyCnpj: ALPHA,
  },
  {
    id: 'doc-resumo',
    companyId: 'alpha',
    chaveAcesso: chave(EXT, 104),
    modelo: '55',
    tipo: 'NF-e',
    nsu: '000000000000104',
    status: 'RESUMO',
    direcao: 'ENTRADA',
    emitenteCnpj: EXT,
    emitenteNome: 'FORNECEDOR EXTERNO SA',
    destinatarioCnpj: ALPHA,
    destinatarioNome: 'ALPHA INDUSTRIA LTDA',
    tomadorCnpj: ALPHA,
    tomadorNome: 'ALPHA INDUSTRIA LTDA',
    cfop: null,
    numero: '104',
    serie: '1',
    valorTotal: '77.70',
    dataEmissao: `${today}T22:30:00-03:00`,
    xmlPath: null,
    xmlHash: null,
    rawResumoJson: null,
    createdAt: `${today}T01:30:00.000Z`,
    updatedAt: `${today}T01:30:00.000Z`,
    companyName: 'ALPHA INDUSTRIA LTDA',
    companyCnpj: ALPHA,
  },
  {
    id: 'doc-cte',
    companyId: 'beta',
    chaveAcesso: chaveCte(TRANSP, 789),
    modelo: '57',
    tipo: 'CT-e',
    nsu: '000000000000105',
    status: 'COMPLETO',
    direcao: 'ENTRADA',
    emitenteCnpj: TRANSP,
    emitenteNome: 'TRANSPORTES RAPIDOS BRASIL LTDA',
    destinatarioCnpj: BETA,
    destinatarioNome: 'BETA VAREJO S/A',
    tomadorCnpj: BETA,
    tomadorNome: 'BETA VAREJO S/A',
    cfop: '5353',
    numero: '789',
    serie: '1',
    valorTotal: '1250.75',
    dataEmissao: `${old}T15:00:00-03:00`,
    xmlPath: 'x/cte.xml',
    xmlHash: 'd'.repeat(64),
    rawResumoJson: null,
    createdAt: `${old}T18:00:00.000Z`,
    updatedAt: `${old}T18:00:00.000Z`,
    companyName: 'BETA VAREJO S/A',
    companyCnpj: BETA,
  },
]

const CLIENTS = [
  { id: 'alpha', name: 'ALPHA INDUSTRIA LTDA', document: ALPHA, type: 'PJ', status: 'active' },
  { id: 'beta', name: 'BETA VAREJO S/A', document: BETA, type: 'PJ', status: 'active' },
  { id: 'gamma', name: 'GAMMA SOCIO PF', document: '52998224725', type: 'PF', status: 'active' },
]

function mockScript() {
  const docs = __DOCS__
  const clients = __CLIENTS__
  const pdfB64 = __PDF_B64__
  const byModelo = (list) => {
    const counts = {}
    for (const d of list) counts[d.modelo] = (counts[d.modelo] ?? 0) + 1
    return Object.entries(counts).map(([modelo, total]) => ({ modelo, total }))
  }
  window.aurumBitPortal = {
    clients: { list: async () => clients },
    settings: { get: async () => ({ dfeModuleEnabled: true }) },
    sessions: { list: async () => [] },
    // Qualquer events.on* (EventBridge do providers.tsx) vira no-op que devolve unsubscribe.
    events: new Proxy(
      {},
      {
        get: () => () => () => {},
      },
    ),
    dfe: {
      documents: {
        list: async (companyId, modelo) =>
          docs.filter(
            (d) =>
              (!companyId || companyId === 'all' || d.companyId === companyId) &&
              (!modelo || d.modelo === modelo),
          ),
        counts: async () => byModelo(docs),
        get: async (id) => docs.find((d) => d.id === id) ?? null,
        xml: async (id) => {
          const d = docs.find((x) => x.id === id)
          return {
            id,
            chaveAcesso: d?.chaveAcesso ?? id,
            xml: `<nfeProc><NFe><infNFe Id="NFe${d?.chaveAcesso ?? ''}"></infNFe></NFe></nfeProc>`,
            filename: `DFe-${d?.chaveAcesso ?? id}.xml`,
          }
        },
        pdf: async (id) => {
          const d = docs.find((x) => x.id === id)
          return {
            id,
            chaveAcesso: d?.chaveAcesso ?? id,
            bytesBase64: pdfB64,
            filename: `DANFE-${d?.chaveAcesso ?? id}.pdf`,
          }
        },
      },
      manifestar: async () => ({ ok: true }),
      sync: async () => ({ cStat: '137', qtdDocumentos: 0, qtdEventos: 0 }),
      syncAll: async () => ({
        ok: true,
        totalCompanies: 2,
        totalLocated: 0,
        totalSaved: 0,
        throttledCount: 0,
        errorsCount: 0,
        results: [],
      }),
      nsu: async () => null,
      workerStatus: async () => ({
        active: true,
        state: 'monitoring',
        lastSweepAt: new Date().toISOString(),
        lastConsultationAt: new Date().toISOString(),
        nextConsultationAt: null,
        companiesInCooldown: 0,
        totalDocuments: docs.length,
        repairedCount: 0,
        pendingCienciaCount: 1,
        lastMessage: 'mock',
      }),
      workerRunSweep: async () => ({
        ok: true,
        checkedCount: docs.length,
        verifiedXmlCount: docs.length,
        repairedCount: 0,
        cienciaTriggeredCount: 0,
        throttledCompanies: 0,
        executedAt: new Date().toISOString(),
      }),
    },
  }
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'OK  ' : 'FALHA'} ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 950 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text().slice(0, 200)}`)
  })
  const script = `(${mockScript.toString()})()`
    .replace('__DOCS__', JSON.stringify(DOCS))
    .replace('__CLIENTS__', JSON.stringify(CLIENTS))
    .replace('__PDF_B64__', JSON.stringify(pdfB64))
  await page.addInitScript(script)
  let loaded = false
  for (let attempt = 1; attempt <= 15 && !loaded; attempt++) {
    try {
      await page.goto('http://localhost:3002/central-notas-fiscais', {
        waitUntil: 'domcontentloaded',
        timeout: 15000,
      })
      loaded = true
    } catch {
      await page.waitForTimeout(2000)
    }
  }
  if (!loaded)
    throw new Error('renderer em localhost:3002 não respondeu (suba com npm run dev:renderer)')
  try {
    await page.waitForSelector('tr[data-doc-id]', { timeout: 30000 })
  } catch (err) {
    const body = await page
      .locator('body')
      .innerText()
      .catch(() => '(sem body)')
    console.log('--- DEBUG body (primeiros 2500 chars) ---\n', body.slice(0, 2500))
    console.log('--- DEBUG erros ---\n', errors.join('\n').slice(0, 2000))
    await page.screenshot({ path: path.join(outDir, 'ui-check-00-debug.png'), fullPage: true })
    throw err
  }
  await page.waitForTimeout(800)

  const rowCount = await page.locator('tr[data-doc-id]').count()
  check('lista inicial com 5 documentos (55+57)', rowCount === 5, `rows=${rowCount}`)

  const hscroll = await page.evaluate(() => {
    const doc = document.documentElement
    const table = document.querySelector('table')
    return {
      pageOverflow: doc.scrollWidth > doc.clientWidth + 1,
      tableClient: table?.clientWidth ?? 0,
      tableScroll: table?.scrollWidth ?? 0,
    }
  })
  check('sem scroll horizontal da página', !hscroll.pageOverflow, JSON.stringify(hscroll))
  check(
    'tabela não excede o container',
    hscroll.tableScroll <= hscroll.tableClient + 1,
    `scroll=${hscroll.tableScroll} client=${hscroll.tableClient}`,
  )
  await page.screenshot({ path: path.join(outDir, 'ui-check-01-lista.png'), fullPage: true })

  // Direção = Entrada (ambas também casa; saída some): restam 4
  await page.getByRole('button', { name: /Filtrar por direção/i }).click()
  await page.waitForTimeout(400)
  await page
    .getByRole('menuitemradio', { name: /Entrada/i })
    .first()
    .click()
  await page.waitForTimeout(600)
  const afterEntrada = await page.locator('tr[data-doc-id]').count()
  check('filtro Entrada mantém 4 (inclui AMBAS)', afterEntrada === 4, `rows=${afterEntrada}`)
  const bodyText = await page.locator('body').innerText()
  check('selo Resumo visível na linha pendente', bodyText.includes('Resumo'))
  await page.screenshot({
    path: path.join(outDir, 'ui-check-02-filtro-entrada.png'),
    fullPage: true,
  })

  // Volta para Todas e filtra destinatário BETA pelo combobox pesquisável
  await page.getByRole('button', { name: /Filtrar por direção/i }).click()
  await page.waitForTimeout(400)
  await page.getByRole('menuitemradio', { name: /Todas/i }).first().click()
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: /Filtrar por destinatário/i }).click()
  await page.waitForTimeout(400)
  await page.getByPlaceholder(/Buscar cliente ou CNPJ/i).fill('beta')
  await page.waitForTimeout(400)
  await page.getByRole('option', { name: /BETA VAREJO/i }).click()
  await page.waitForTimeout(600)
  const afterBeta = await page.locator('tr[data-doc-id]').count()
  check('combobox destinatário=BETA lista só o CT-e dela', afterBeta === 1, `rows=${afterBeta}`)
  await page.screenshot({
    path: path.join(outDir, 'ui-check-03-combobox-beta.png'),
    fullPage: true,
  })

  // Limpa e volta à lista completa
  await page
    .getByRole('button', { name: /Limpar seleção/i })
    .click()
    .catch(() => {})
  await page.getByRole('button', { name: /Filtrar por destinatário/i }).click()
  await page.waitForTimeout(300)
  await page.getByRole('option', { name: /Todos os destinatários/i }).click()
  await page.waitForTimeout(500)

  // Botão direito na linha: menu de contexto
  const firstRow = page.locator('tr[data-doc-id]').first()
  await firstRow.click({ button: 'right' })
  await page.waitForTimeout(500)
  const menuVisible = await page
    .getByRole('menu')
    .isVisible()
    .catch(() => false)
  check('botão direito abre menu de ações', menuVisible)
  const menuText = menuVisible ? await page.getByRole('menu').innerText() : ''
  check(
    'menu tem Visualizar/Baixar PDF/Copiar chave/Baixar XML',
    /Visualizar/.test(menuText) &&
      /Baixar PDF/.test(menuText) &&
      /Copiar chave/.test(menuText) &&
      /Baixar XML/.test(menuText),
    menuText.replace(/\n/g, ' · ').slice(0, 160),
  )
  await page.screenshot({ path: path.join(outDir, 'ui-check-04-menu-contexto.png') })
  await page.keyboard.press('Escape')

  // Clique esquerdo em OUTRA linha seleciona (a 1ª já veio selecionada do botão direito)
  await page.locator('tr[data-doc-id]').nth(1).locator('td').nth(2).click()
  await page.waitForTimeout(500)
  const batchVisible = await page
    .getByText(/selecionada\(s\)/)
    .isVisible()
    .catch(() => false)
  check('clique esquerdo seleciona a linha (barra em lote)', batchVisible)
  await page.screenshot({ path: path.join(outDir, 'ui-check-05-selecao.png'), fullPage: true })

  // Duplo clique na célula do destinatário abre o preview do DANFE
  await firstRow.locator('td').nth(3).dblclick()
  await page.waitForTimeout(800)
  const dialogVisible = await page
    .getByRole('dialog')
    .waitFor({ state: 'visible', timeout: 10000 })
    .then(() => true)
    .catch(() => false)
  check('duplo clique abre o preview do documento', dialogVisible)
  await page.screenshot({ path: path.join(outDir, 'ui-check-06-preview.png') })
  await page.keyboard.press('Escape').catch(() => {})

  // Preset Hoje: entrada+ambas+resumo (3); CT-e antigo e saída de ontem somem
  await page
    .getByRole('button', { name: /^Hoje$/i })
    .click()
    .catch(async () => {
      await page.getByRole('button', { name: /Hoje/i }).first().click()
    })
  await page.waitForTimeout(600)
  const afterHoje = await page.locator('tr[data-doc-id]').count()
  check('preset Hoje lista 3 notas de hoje', afterHoje === 3, `rows=${afterHoje}`)
  await page.screenshot({ path: path.join(outDir, 'ui-check-07-hoje.png'), fullPage: true })

  // Largura menor: tabela continua sem overflow horizontal de página
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.waitForTimeout(700)
  const narrowOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  )
  check('sem overflow horizontal a 1024px', !narrowOverflow)
  await page.screenshot({ path: path.join(outDir, 'ui-check-08-1024px.png'), fullPage: true })

  check('sem erros de console/pageerror', errors.length === 0, errors.slice(0, 3).join(' | '))
  await browser.close()

  const failed = results.filter((r) => !r.ok)
  console.log(
    `\n${results.length - failed.length}/${results.length} checks OK; screenshots em ${outDir}`,
  )
  if (failed.length > 0) process.exitCode = 1
}

await main()
