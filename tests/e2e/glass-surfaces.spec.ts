import { test, expect } from '@playwright/test'
import { launchAurumBitPortal, createUserDataDir, removeUserDataDir } from './helpers/app'

// Gate visual do vidro (expo-glass-effect / liquid glass):
// - superfícies flutuantes (popover, dropdown, painel, modal) carregam o
//   material de vidro LOCAL (backdrop blur no próprio painel);
// - nenhuma camada de vidro full-screen é montada atrás de menus/popovers;
// - o scrim do modal tem blur contido (perf) e some ao fechar.
// Capturas before/after em test-results/glass/.

const OUT = 'test-results/glass'

interface Material {
  classes: string
  backdrop: string
  background: string
}

async function materialOf(page: import('@playwright/test').Page, selector: string) {
  return page.evaluate((sel): Material | null => {
    const el = document.querySelector(sel)
    if (!el) return null
    const style = getComputedStyle(el)
    return {
      classes: el.className,
      backdrop:
        style.backdropFilter ||
        (style as unknown as { webkitBackdropFilter: string }).webkitBackdropFilter,
      background: style.backgroundColor,
    }
  }, selector)
}

async function fullScreenGlassCount(page: import('@playwright/test').Page): Promise<number> {
  return page.evaluate(() => {
    const vw = window.innerWidth
    const vh = window.innerHeight
    return [...document.querySelectorAll('.expo-glass-effect')].filter((el) => {
      const rect = el.getBoundingClientRect()
      return rect.width >= vw - 2 && rect.height >= vh - 2
    }).length
  })
}

test('glass: material local nas superfícies flutuantes, sem camada full-screen', async () => {
  const userData = createUserDataDir()
  const { app, page } = await launchAurumBitPortal({ userData })
  const violations: string[] = []

  try {
    await page.waitForTimeout(2500)
    await page.screenshot({ path: `${OUT}/home-claro.png` })

    // 1) Popover do Bot DF-e -------------------------------------------------
    await page.getByRole('button', { name: /Bot DF-e/ }).click()
    const botPanel = page.getByLabel('Status do Bot DF-e')
    await expect(botPanel).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/bot-popover.png` })
    if ((await fullScreenGlassCount(page)) > 0) {
      violations.push('popover do Bot monta vidro full-screen')
    }
    const botMaterial = await materialOf(page, '[aria-label="Status do Bot DF-e"]')
    if (!botMaterial?.backdrop.includes('blur')) {
      violations.push('popover do Bot sem material de vidro próprio')
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    // 2) Central de avisos ---------------------------------------------------
    await page.getByRole('button', { name: /Central de avisos/ }).click()
    await expect(page.locator('#pv-notification-panel')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/avisos.png` })
    if ((await fullScreenGlassCount(page)) > 0) {
      violations.push('Central de avisos monta vidro full-screen')
    }
    const anvisosMaterial = await materialOf(page, '#pv-notification-panel')
    if (!anvisosMaterial?.backdrop.includes('blur')) {
      violations.push('painel da Central de avisos sem material de vidro próprio')
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(350)
    if ((await fullScreenGlassCount(page)) > 0) {
      violations.push('vidro permanece montado após fechar a Central de avisos')
    }

    // 3) Dropdown de ações do acesso ----------------------------------------
    await page.getByRole('button', { name: 'Mais ações' }).first().click()
    await expect(page.getByText('Ações do acesso')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/dropdown.png` })
    if ((await fullScreenGlassCount(page)) > 0) {
      violations.push('dropdown monta vidro full-screen')
    }
    const dropdownMaterial = await materialOf(page, '[role="menu"]')
    if (!dropdownMaterial?.backdrop.includes('blur')) {
      violations.push('dropdown sem material de vidro próprio')
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)

    // 4) Modal "Novo acesso" -------------------------------------------------
    await page.getByRole('button', { name: 'Novo acesso' }).click()
    await expect(page.getByRole('dialog').first()).toBeVisible()
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/modal.png` })
    const dialogMaterial = await materialOf(page, '[role="dialog"]')
    if (!dialogMaterial?.backdrop.includes('blur')) {
      violations.push('painel do modal sem material de vidro')
    }
    const scrimBlur = await page.evaluate(() => {
      const scrim = document.querySelector('.pv-overlay .expo-glass-effect')
      return scrim ? getComputedStyle(scrim).backdropFilter : 'none'
    })
    const blurPx = Number(/blur\(([\d.]+)px\)/.exec(scrimBlur)?.[1] ?? 0)
    if (blurPx > 12) violations.push(`scrim do modal com blur excessivo (${blurPx}px)`)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    // 5) Tema escuro ---------------------------------------------------------
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(700)
    await page.getByRole('button', { name: /Bot DF-e/ }).click()
    await expect(page.getByLabel('Status do Bot DF-e')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/bot-popover-escuro.png` })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    await page.getByRole('button', { name: /Central de avisos/ }).click()
    await expect(page.locator('#pv-notification-panel')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/avisos-escuro.png` })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)

    // 6) Janela compacta (768, largura mínima do Electron) -------------------
    await page.setViewportSize({ width: 768, height: 680 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${OUT}/home-768.png` })
    await page.getByRole('button', { name: /Bot DF-e/ }).click()
    await expect(page.getByLabel('Status do Bot DF-e')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/bot-popover-768.png` })
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)

    // 7) Intermediário (1024) ------------------------------------------------
    await page.setViewportSize({ width: 1024, height: 680 })
    await page.waitForTimeout(400)
    await page.getByRole('button', { name: /Bot DF-e/ }).click()
    await expect(page.getByLabel('Status do Bot DF-e')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${OUT}/bot-popover-1024.png` })
    await page.keyboard.press('Escape')
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }

  expect(violations, violations.join('\n')).toEqual([])
})
