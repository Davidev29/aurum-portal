import { test, expect } from '@playwright/test'
import type { PortalTestWindow } from './helpers/portal-window'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'

let userData: string
let rootPath: string

test.beforeEach(() => {
  userData = createUserDataDir()
  rootPath = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-folders-tree-'))
})

test.afterEach(() => {
  removeUserDataDir(userData)
  rmSync(rootPath, { recursive: true, force: true })
})

test('sincronizar pastas cria a árvore e reflete imediatamente na tela', async () => {
  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    const ready = await page.evaluate(
      async ({ root }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api?.files?.setRoot || !api?.files?.foldersTree) return false
        await api.settings.set({ filesModuleEnabled: true })
        await api.clients.create({
          type: 'PJ',
          name: 'Empresa Alfa LTDA',
          document: '11222333000181',
          consent: true,
        })
        // Canal real: valida, salva e semeia — emite os eventos que a tela usa.
        await api.files.setRoot({ path: root })
        return true
      },
      { root: rootPath },
    )
    expect(ready).toBe(true)

    expect(existsSync(path.join(rootPath, 'Empresa Alfa LTDA', 'ARMAZENAMENTO'))).toBe(true)
    expect(
      existsSync(path.join(rootPath, 'Empresa Alfa LTDA', 'DOCUMENTAÇÃO SOCIAL', 'sócios')),
    ).toBe(true)

    await page.getByRole('link', { name: 'Arquivos' }).click()
    const explorer = page.getByRole('region', { name: 'Explorador de arquivos' })
    await expect(explorer).toBeVisible()

    // A grade do explorador mostra a pasta do cliente (sem barra lateral).
    const list = explorer.getByTestId('explorer-list')
    await expect(list.getByText('Empresa Alfa LTDA', { exact: true })).toBeVisible()

    const tree = await page.evaluate(async () => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.files) throw new Error('API files indisponivel no preload de teste')
      return api.files.foldersTree()
    })
    expect(tree).toHaveLength(1)
    const first = tree[0]
    if (!first) throw new Error('Arvore de pastas vazia no teste')
    expect(first.folders.length).toBeGreaterThanOrEqual(9)

    // A sincronização é idempotente e fica em Configurações → Diretório e pastas.
    await page.getByRole('link', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: /Diretório e pastas dos clientes/ }).click()
    await page.getByRole('button', { name: 'Sincronizar pastas' }).click()
    await expect(page.getByLabel('Andamento da criação das pastas')).toBeVisible()
    await page.screenshot({ path: 'test-results/folders-tree-seeding.png' })
    await expect(page.getByText('Arquitetura de pastas pronta')).toBeVisible()
    await page.getByRole('link', { name: 'Arquivos' }).click()
    const explorerAfter = page.getByRole('region', { name: 'Explorador de arquivos' })
    await expect(
      explorerAfter.getByTestId('explorer-list').getByText('Empresa Alfa LTDA', { exact: true }),
    ).toBeVisible()
    await page.screenshot({ path: 'test-results/folders-tree-ready.png' })
  } finally {
    await app.close()
  }
})
