import { test, expect } from '@playwright/test'
import type { PortalTestWindow } from './helpers/portal-window'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'

let userData: string
let rootPath: string
let nextRoot: string

test.beforeEach(() => {
  userData = createUserDataDir()
  rootPath = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-explorer-e2e-'))
  nextRoot = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-next-root-'))
})

test.afterEach(() => {
  removeUserDataDir(userData)
  rmSync(rootPath, { recursive: true, force: true })
  rmSync(nextRoot, { recursive: true, force: true })
})

test('explorador cria pasta, copia/cola e a troca de raiz confere pastas existentes', async () => {
  const clientName = 'Empresa Alfa LTDA'
  const nextDoc = path.join(nextRoot, clientName, 'ARMAZENAMENTO', 'doc.pdf')
  mkdirSync(path.dirname(nextDoc), { recursive: true })
  writeFileSync(nextDoc, 'original')

  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    const ready = await page.evaluate(
      async ({ root }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api?.files?.explorer?.createFolder || !api?.files?.rootPreview) return false
        await api.settings.set({ filesModuleEnabled: true })
        await api.clients.create({
          type: 'PJ',
          name: 'Empresa Alfa LTDA',
          document: '11222333000181',
          consent: true,
        })
        await api.files.setRoot({ path: root })
        return true
      },
      { root: rootPath },
    )
    expect(ready).toBe(true)

    await page.getByRole('link', { name: 'Arquivos' }).click()
    const explorer = page.getByRole('region', { name: 'Explorador de arquivos' })
    await expect(explorer).toBeVisible()

    // O nome real é o do mapeamento (pode ter sufixo de colisão).
    const tree = await page.evaluate(async () => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.files) throw new Error('API files indisponivel no preload de teste')
      return api.files.foldersTree()
    })
    const firstTree = tree[0]
    if (!firstTree) throw new Error('Arvore de pastas vazia no teste')
    const clientFolder: string = firstTree.clientFolder

    // Cria um documento na pasta já semeada e atualiza o explorador.
    const docPath = path.join(rootPath, clientFolder, 'ARMAZENAMENTO', 'doc.pdf')
    mkdirSync(path.dirname(docPath), { recursive: true })
    writeFileSync(docPath, '%PDF-1.4\ne2e')
    await explorer.getByRole('button', { name: 'Atualizar explorador' }).click()

    const list = explorer.getByTestId('explorer-list')

    // Navega até a pasta semeada do cliente (duplo-clique no ícone, padrão do explorador).
    await list.getByText(clientFolder, { exact: true }).dblclick()
    await expect(page.getByRole('navigation', { name: 'Caminho do explorador' })).toContainText(
      clientFolder,
    )
    await list.getByText('ARMAZENAMENTO', { exact: true }).dblclick()
    await expect(page.getByRole('navigation', { name: 'Caminho do explorador' })).toContainText(
      'ARMAZENAMENTO',
    )

    // Menu de contexto: criar pasta dentro do cliente.
    await list.getByText('doc.pdf', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Nova pasta/ }).click()
    await page.getByRole('textbox', { name: 'Nome da nova pasta' }).fill('E2E')
    await page.getByRole('button', { name: 'Criar', exact: true }).click()
    expect(existsSync(path.join(rootPath, clientFolder, 'ARMAZENAMENTO', 'E2E'))).toBe(true)

    // Copiar/colar com colisão: sufixo (2), sem sobrescrever.
    await list.getByText('doc.pdf', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Copiar/ }).click()
    await list.getByText('E2E', { exact: true }).dblclick()
    const pasteButton = explorer.getByRole('button', { name: /Colar/ })
    await pasteButton.first().click()
    await expect(list.getByText('doc.pdf', { exact: true })).toBeVisible()
    expect(existsSync(path.join(rootPath, clientFolder, 'ARMAZENAMENTO', 'E2E', 'doc.pdf'))).toBe(
      true,
    )

    // A conferência da nova raiz é somente leitura e detecta a pasta existente.
    const report = await page.evaluate(
      async ({ root }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.files) throw new Error('API files indisponivel no preload de teste')
        return api.files.rootPreview({ path: root })
      },
      { root: nextRoot },
    )
    expect(report.valid).toBe(true)
    const firstClient = report.clients[0]
    if (!firstClient) throw new Error('Previa de raiz sem clientes no teste')
    expect(firstClient).toMatchObject({ foundFolder: clientName, fileCount: 1 })
    expect(['adopt', 'match']).toContain(firstClient.status)

    await page.evaluate(
      async ({ root }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.files) throw new Error('API files indisponivel no preload de teste')
        await api.files.setRoot({ path: root, adopt: true })
      },
      { root: nextRoot },
    )
    expect(
      await page.evaluate(async () => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.files) throw new Error('API files indisponivel no preload de teste')
        return (await api.files.foldersTree()).length
      }),
    ).toBe(1)
    expect(existsSync(path.join(nextRoot, clientName, 'DEPARTAMENTOS', 'FISCAL'))).toBe(true)
    expect(existsSync(path.join(nextRoot, `${clientName} (2)`))).toBe(false)
    expect(existsSync(nextDoc)).toBe(true)
  } finally {
    await app.close()
  }
})
