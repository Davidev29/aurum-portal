import { test, expect } from '@playwright/test'
import { launchAurumBitPortal, createUserDataDir, removeUserDataDir } from './helpers/app'

// Gate visual permanente do shell (Fase 1 do plano de fluidez):
// - home/painel em claro e escuro (capturas em test-results/)
// - animações CSS do shell respeitam prefers-reduced-motion
//   (painel de avisos e conteúdo de abas sem animação quando reduzido)
test('shell: capturas claro/escuro e reduced-motion nas animações do shell', async () => {
  const userData = createUserDataDir()
  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    await page.waitForTimeout(2500)
    await page.screenshot({ path: 'test-results/shell-gate/home-claro.png' })

    // Painel da central de avisos (animação CSS pv-pop-in no tema normal)
    await page.getByRole('button', { name: /Central de avisos/ }).click()
    const panel = page.locator('#pv-notification-panel')
    await expect(panel).toBeVisible()
    await page.screenshot({ path: 'test-results/shell-gate/avisos-claro.png' })
    const panelAnimNormal = await panel.evaluate((el) => getComputedStyle(el).animationName)
    expect(panelAnimNormal).toContain('pv-pop-in')

    // Esc fecha com a saída CSS e devolve o foco ao sino
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)
    await expect(panel).toBeHidden()

    // Tema escuro (SO escuro + tema system → .dark): captura + painel legível
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(800)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains('dark')))
      .toBe(true)
    await page.screenshot({ path: 'test-results/shell-gate/home-escuro.png' })

    // Reduced motion: painel e itens sem animação
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByRole('button', { name: /Central de avisos/ }).click()
    await expect(panel).toBeVisible()
    const panelAnimReduced = await panel.evaluate((el) => getComputedStyle(el).animationName)
    expect(panelAnimReduced).toBe('none')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(400)

    // Abas: conteúdo anima (pv-slide-in-up) normalmente e não anima reduzido
    await page.getByRole('link', { name: 'Auditoria' }).first().click()
    await expect(page.getByRole('heading', { name: 'Auditoria' })).toBeVisible()
    const secondTab = page.getByRole('tab').nth(1)
    await secondTab.click()
    const tabContent = page.locator('.pv-tabs-content[data-state="active"]').first()
    await expect(tabContent).toBeVisible()
    const tabAnimReduced = await tabContent.evaluate((el) => getComputedStyle(el).animationName)
    expect(tabAnimReduced).toBe('none')
    await page.screenshot({ path: 'test-results/shell-gate/auditoria-reduced.png' })

    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.getByRole('tab').first().click()
    const tabAnimNormal = await page
      .locator('.pv-tabs-content[data-state="active"]')
      .first()
      .evaluate((el) => getComputedStyle(el).animationName)
    expect(tabAnimNormal).toContain('pv-slide-in-up')
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }
})
