import { test, expect } from '@playwright/test'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'
import type { PortalTestWindow } from './helpers/portal-window'

test('detalhe do cliente mostra dados, anotações e seção tributária editável', async () => {
  const userData = createUserDataDir()
  let app: Awaited<ReturnType<typeof launchAurumBitPortal>>['app'] | undefined
  try {
    const launched = await launchAurumBitPortal({ userData })
    app = launched.app
    const page = launched.page

    const created = await page.evaluate(async () => {
      const api = (window as unknown as PortalTestWindow).aurumBitPortal
      return api.clients.create({ document: '00000000000191', consent: true })
    })

    await page
      .getByRole('link', { name: /^Clientes$/ })
      .first()
      .click()
    const horizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(horizontalOverflow).toBeLessThanOrEqual(0)
    await page
      .getByRole('link', { name: new RegExp(created.name) })
      .first()
      .click()

    await expect(page.getByText('Dados do cliente')).toBeVisible()
    await expect(page.getByText('Observações', { exact: true })).toBeVisible()

    await page.getByRole('tab', { name: 'Tributário' }).click()
    await expect(page.getByText('Regime tributário', { exact: true })).toBeVisible()
    await expect(page.getByText('Dados do prestador', { exact: true })).toBeVisible()
    await expect(page.getByText('Alíquotas e retenções', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Fator R', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Anexo', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Faixa', { exact: true })).toHaveCount(0)

    const regime = page.getByRole('button', { name: 'Editar Regime do cliente' })
    await regime.hover()
    await regime.click()
    await page
      .getByRole('combobox', { name: 'Regime do cliente' })
      .selectOption('simples_nacional|hibrido')
    await page.getByRole('button', { name: 'Salvar Regime do cliente' }).click()
    await expect(page.getByText('Simples Nacional — Híbrido')).toBeVisible()

    await page.getByRole('tab', { name: 'Contatos' }).click()
    await page.getByRole('textbox', { name: 'Contato' }).fill('João Responsável')
    await page.getByRole('textbox', { name: 'Celular com DDD (WhatsApp)' }).fill('85999998888')
    await page.getByRole('button', { name: 'Adicionar' }).click()
    await expect(page.getByText('João Responsável')).toBeVisible()

    await page.getByRole('textbox', { name: 'Contato' }).fill('Maria Financeira')
    await page.getByRole('textbox', { name: 'E-mail' }).fill('maria@empresa.com.br')
    await page.getByRole('button', { name: 'Adicionar' }).click()
    await expect(page.getByText('Maria Financeira')).toBeVisible()
    await expect(page.getByText('João Responsável')).toBeVisible()

    await page.screenshot({ path: 'test-results/client-detail-sections.png', fullPage: true })
  } finally {
    await app?.close()
    removeUserDataDir(userData)
  }
})
