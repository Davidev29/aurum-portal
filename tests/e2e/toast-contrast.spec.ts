import { test, expect } from '@playwright/test'
import { launchAurumBitPortal, createUserDataDir, removeUserDataDir } from './helpers/app'

interface ToastContrast {
  dark: boolean
  bg: string
  titleColor: string
  ratio: number
}

/** Contraste (WCAG) texto×fundo computados do toast e do título. */
async function toastContrast(page: import('@playwright/test').Page): Promise<ToastContrast> {
  return page.evaluate(() => {
    const toast = document.querySelector('[data-sonner-toast]')
    const title = toast?.querySelector('[data-title]')
    if (!toast || !title) throw new Error('toast/título ausentes')
    const parse = (rgb: string) =>
      rgb
        .match(/[\d.]+/g)
        ?.slice(0, 3)
        .map(Number) ?? [0, 0, 0]
    const luminance = (rgb: string) => {
      const [r = 0, g = 0, b = 0] = parse(rgb).map((v) => {
        const c = v / 255
        return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
      })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const bg = getComputedStyle(toast).backgroundColor
    const titleColor = getComputedStyle(title).color
    const lBg = luminance(bg)
    const lText = luminance(titleColor)
    const ratio = (Math.max(lBg, lText) + 0.05) / (Math.min(lBg, lText) + 0.05)
    return {
      dark: document.documentElement.classList.contains('dark'),
      bg,
      titleColor,
      ratio: Math.round(ratio * 100) / 100,
    }
  })
}

// Regressão (2026-12-08): com theme={undefined} o Sonner assumia 'light' e
// injetava --normal-bg:#fff por cima do tema escuro — toast branco com
// texto off-white. O toast precisa manter contraste ≥4.5 nos dois temas.
test('toast mantém contraste título×fundo no tema claro e no escuro', async () => {
  const userData = createUserDataDir()
  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    await page.waitForTimeout(2500)

    await page.getByRole('button', { name: 'Restaurar nativos' }).first().click()
    await page.locator('[data-sonner-toast]').first().waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(400)
    const light = await toastContrast(page)
    expect(light.dark).toBe(false)
    expect(light.ratio).toBeGreaterThanOrEqual(4.5)
    await page.waitForTimeout(5000) // deixa o toast expirar

    // SO escuro + tema "system" (padrão) → ThemeSync aplica .dark
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.waitForTimeout(800)
    await page.getByRole('button', { name: 'Restaurar nativos' }).first().click()
    await page.locator('[data-sonner-toast]').first().waitFor({ state: 'visible', timeout: 8000 })
    await page.waitForTimeout(400)
    const dark = await toastContrast(page)
    expect(dark.dark).toBe(true)
    expect(dark.bg).not.toBe('rgb(255, 255, 255)')
    expect(dark.ratio).toBeGreaterThanOrEqual(4.5)
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }
})
