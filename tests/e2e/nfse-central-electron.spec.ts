import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as coletasRepo from '../../electron/main/db/repositories/nfse-collected-notes'

const EVIDENCE_DIR = path.resolve(__dirname, '../../docs/evidencias/dfe-recuperacao')

/**
 * Fluxo real no Electron: semeia NFS-e no banco de verdade, abre o app e
 * confere a aba NFS-e da Central (contador, tabela, filtros por direção e o
 * seletor de empresa da gestão). Nenhuma rede é tocada.
 */
test('Central NFS-e no app real: contador, tabela e filtros por direção', async () => {
  const userData = createUserDataDir()
  const database = createDatabase(path.join(userData, 'aurumbit-portal.db'))
  try {
    const client = createClient(database.db, {
      type: 'PJ',
      name: 'Empresa E2E NFS-e',
      document: '11222333000181',
    })
    coletasRepo.upsert(database.db, {
      clientId: client.id,
      chaveAcesso: '1'.repeat(50),
      numero: '101',
      competencia: '2026-11',
      emitenteNome: 'Prestadora E2E',
      situacao: 'coletada',
      direcao: 'entrada',
    })
    coletasRepo.upsert(database.db, {
      clientId: client.id,
      chaveAcesso: '2'.repeat(50),
      numero: '102',
      competencia: '2026-11',
      emitenteNome: 'Empresa E2E NFS-e',
      situacao: 'coletada',
      direcao: 'saida',
    })
  } finally {
    database.close()
  }

  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    await page.getByRole('link', { name: 'Central de notas fiscais' }).click()
    await expect(page.getByRole('heading', { name: 'Central de notas fiscais' })).toBeVisible()

    // Contador da aba vem do handler nfse:coletas:counts (banco real).
    const nfseTab = page.getByRole('tab', { name: /NFS-e/ })
    await expect(nfseTab).toContainText('2')
    await nfseTab.click()

    await expect(page.getByText('Prestadora E2E')).toBeVisible()
    await expect(page.getByRole('button', { name: /Entradas \(1\)/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Saídas \(1\)/ })).toBeVisible()

    // Filtro por direção: a nota de entrada some da tabela.
    await page.getByRole('button', { name: /Saídas \(1\)/ }).click()
    await expect(page.getByText('Prestadora E2E')).toHaveCount(0)

    // Gestão de coletas: seletor de empresa embutido (sem tela de cards).
    await page.getByRole('link', { name: /Gerenciar/ }).click()
    await expect(
      page.getByRole('button', { name: 'Empresa da gestão de coletas NFS-e' }),
    ).toBeVisible()
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }
})

test('Buscar novas notas roda global e o dock persiste ao sair da Central', async () => {
  const userData = createUserDataDir()
  const database = createDatabase(path.join(userData, 'aurumbit-portal.db'))
  try {
    createClient(database.db, {
      type: 'PJ',
      name: 'Empresa E2E Busca',
      document: '11222333000181',
    })
  } finally {
    database.close()
  }

  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    await page.getByRole('link', { name: 'Central de notas fiscais' }).click()
    await page.getByRole('button', { name: /Buscar novas notas/ }).click()

    const dock = page.getByRole('status', { name: 'Busca de novas notas' })
    await expect(dock).toBeVisible()
    // Os quatro passos do orquestrador (todos os modelos + emitidas).
    for (const label of ['NF-e (55)', 'CT-e (57)', 'NFS-e', 'Emitidas (saída)']) {
      await expect(dock.getByText(label)).toBeVisible()
    }

    // Sai da tela de notas: o fluxo continua no módulo e o dock permanece.
    await page.getByRole('link', { name: 'Clientes' }).click()
    await expect(page.getByRole('heading', { name: 'Clientes' })).toBeVisible()
    const dockForaDaCentral = page.getByRole('status', { name: 'Busca de novas notas' })
    await expect(dockForaDaCentral).toBeVisible()

    // A busca termina (sem certificados no banco de teste, sem rede) e o
    // painel continua fixo até o usuário fechar.
    await expect(page.getByRole('button', { name: 'Fechar busca de novas notas' })).toBeVisible({
      timeout: 90_000,
    })
    await expect(dockForaDaCentral.getByText('Busca concluída')).toBeVisible()
    await expect(dockForaDaCentral.getByText('Empresa E2E Busca')).toBeVisible()
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    await page.screenshot({
      path: path.join(EVIDENCE_DIR, 'buscar-novas-notas-dock.png'),
    })
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }
})
