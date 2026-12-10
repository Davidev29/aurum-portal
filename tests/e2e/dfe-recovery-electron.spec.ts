import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'

/**
 * Fluxo real no Electron da tela "Recuperar notas": enfileira chaves de acesso
 * e um período histórico no banco de verdade (sem rede) e confere a fila, o
 * progresso e o agrupamento dos baixados em pastas por competência/direção.
 */
const CHAVE_A = '1'.repeat(44)
const CHAVE_B = '2'.repeat(44)
const CHAVE_BAIXADA = '3'.repeat(44)
const EVIDENCE_DIR = path.resolve(__dirname, '../../docs/evidencias/dfe-recuperacao')

test('tela de recuperação enfileira chaves e período no app real', async () => {
  const userData = createUserDataDir()
  const database = createDatabase(path.join(userData, 'aurumbit-portal.db'))
  try {
    const client = createClient(database.db, {
      type: 'PJ',
      name: 'Empresa E2E Recuperação',
      document: '11222333000181',
    })
    // Uma chave já baixada, vinculada ao documento: deve aparecer na pasta
    // 2026-11 · Entradas (tomadas) assim que a tela abrir.
    const doc = docRepo.upsert(database.db, {
      companyId: client.id,
      chaveAcesso: CHAVE_BAIXADA,
      modelo: '55',
      tipo: 'NF-e',
      status: 'COMPLETO',
      emitenteCnpj: '12345678000199',
      emitenteNome: 'FORNECEDOR NACIONAL S/A',
      destinatarioCnpj: '11222333000181',
      destinatarioNome: 'Empresa E2E Recuperação',
      numero: '42',
      serie: '1',
      dataEmissao: '2026-11-05T10:00:00-03:00',
      xmlPath: 'Empresa E2E Recuperação/NF 55/2026/11/NF 42.xml',
    })
    chaveJobsRepo.enqueue(database.db, {
      companyId: client.id,
      cnpj: '11222333000181',
      chaves: [CHAVE_BAIXADA],
    })
    const baixada = chaveJobsRepo.list(database.db)[0]!
    chaveJobsRepo.patch(database.db, baixada.id, {
      status: 'baixado',
      documentId: doc.id,
      cstat: '138',
    })
  } finally {
    database.close()
  }

  const { app, page } = await launchAurumBitPortal({ userData })
  try {
    await page.getByRole('link', { name: 'Central de notas fiscais' }).click()
    await page.getByRole('button', { name: /Recuperar notas/ }).click()

    const dialog = page.getByRole('dialog', { name: /Recuperar notas/ })
    await expect(dialog).toBeVisible()

    // Empresa no seletor da recuperação.
    await dialog.getByRole('button', { name: 'Empresa da recuperação de notas' }).click()
    await page.getByRole('option', { name: /Empresa E2E Recuperação/ }).click()

    // Feedback de progresso + pasta do acervo da chave já baixada
    // (2026-11 · Entradas), organizada por competência e direção.
    await expect(
      dialog.getByRole('progressbar', { name: 'Progresso da recuperação por chave' }),
    ).toBeVisible()
    const pastaEntrada = dialog.locator('[data-pasta="2026-11|ENTRADA"]')
    await expect(pastaEntrada).toBeVisible()
    await expect(pastaEntrada.getByText('Entradas (tomadas)')).toBeVisible()
    await expect(pastaEntrada.getByText('NF 42.xml')).toBeVisible()

    // Fila por chave: duas chaves válidas.
    await dialog.getByLabel('Chaves de acesso para baixar').fill(`${CHAVE_A}\n${CHAVE_B}`)
    await dialog.getByRole('button', { name: /Enfileirar chaves/ }).click()
    await expect(dialog.getByText('1111 1111', { exact: false }).first()).toBeVisible()
    await expect(dialog.getByText('2222 2222', { exact: false }).first()).toBeVisible()
    await expect(dialog.getByText('Na fila').first()).toBeVisible()

    // Período histórico: 3 competências entram na cobertura.
    await dialog.getByLabel('Competência inicial').fill('2025-01')
    await dialog.getByLabel('Competência final').fill('2025-03')
    await dialog.getByRole('button', { name: /Recuperar período/ }).click()
    await expect(dialog.getByText('2025-01', { exact: true })).toBeVisible()
    await expect(dialog.getByText('2025-03', { exact: true })).toBeVisible()

    mkdirSync(EVIDENCE_DIR, { recursive: true })
    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'recuperar-notas.png') })
  } finally {
    await app.close().catch(() => undefined)
    removeUserDataDir(userData)
  }
})
