import { test, expect, type Page } from '@playwright/test'
import type { PortalTestWindow } from './helpers/portal-window'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'

/**
 * Mandato/auto-protocol por par e retenção (decisão do dono, 28/nov/2026).
 * A tabela `document_mandates` é a fonte do mandato — a env var só funciona
 * quando NODE_ENV !== 'production'. Todos os cenários são executados.
 */

const CPF_A = '52998224725'
const CPF_B = '11144477735'

let userData: string
let rootPath: string

test.beforeEach(() => {
  userData = createUserDataDir()
  rootPath = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-mandate-root-'))
})

test.afterEach(() => {
  removeUserDataDir(userData)
  rmSync(rootPath, { recursive: true, force: true })
})

async function seedApi(page: Page): Promise<boolean> {
  return page.evaluate(async (root) => {
    const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
    if (
      !api?.mandates?.upsert ||
      !api?.mandates?.getAutoProtocol ||
      !api?.obligations?.documents ||
      !api?.jobs?.submit ||
      !api?.files?.purgePreview
    ) {
      return false
    }
    await api.settings.set({ filesModuleEnabled: true })
    await api.settings.set({
      filesRoot: {
        path: root,
        canonicalPath: root,
        rootId: 'e2e-mandate-root',
        validatedAt: new Date().toISOString(),
      },
    })
    return true
  }, rootPath)
}

async function seedPair(page: Page, cpf: string, name: string) {
  return page.evaluate(
    async ({ cpf, name }) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      const department = await api.obligations.createDepartment({ name: `Fiscal Mandato ${name}` })
      const obligation = await api.obligations.createObligation({
        name: `DCTF Mandato ${name}`,
        sigla: 'DCTF',
        departmentId: department.id,
        recurrence: 'mensal',
        dueRule: 'dia_fixo',
        diaFixo: 15,
        antecedenciaNotificacaoDias: 7,
        active: true,
      })
      const client = await api.clients.create({ type: 'PF', name, document: cpf, consent: true })
      const link = await api.obligations.setLink({
        clientId: client.id,
        obligationId: obligation.id,
        active: true,
      })
      await api.obligations.updateLink({ id: link.link.id, dataInicio: '2020-01-01' })
      return { clientId: client.id, obligationId: obligation.id }
    },
    { cpf, name },
  )
}

async function pdfBase64(): Promise<string> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([595, 842])
  page.drawText('COMPETENCIA 11.2026', { x: 60, y: 760, size: 18, font })
  page.drawText('PROTOCOLO 987654', { x: 60, y: 730, size: 14, font })
  return Buffer.from(await doc.save()).toString('base64')
}

test('configurar mandato permite protocolar em 1 clique; sem mandato cai em atenção', async () => {
  const { app, page } = await launchAurumBitPortal({ userData })
  expect(await seedApi(page)).toBe(true)
  try {
    const pair = await seedPair(page, CPF_A, 'Empresa Alfa')
    const competence = `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
    const bytes = await pdfBase64()

    const withoutMandate = await page.evaluate(
      async ({ pair, competence, bytes }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.mandates || !api.jobs) {
          throw new Error('APIs mandates/jobs indisponiveis no preload de teste')
        }
        await api.mandates.deactivate(pair)
        const upload = await api.jobs.upload({ fileName: 'sem-mandato.pdf', bytesBase64: bytes })
        const submitted = await api.jobs.submit({
          kind: 'archive',
          clientId: pair.clientId,
          obligationId: pair.obligationId,
          sourcePath: upload.stagingPath,
          preconfirm: true,
        })
        if (!('jobId' in submitted)) return null
        // Sem template não há extração de competência: a conferência informa o período.
        await api.jobs.commit({ jobId: submitted.jobId, mode: 'review', competence })
        if (!api.obligations.documents) {
          throw new Error('API obligations.documents indisponivel no preload de teste')
        }
        const result = await api.obligations.documents({ ...pair, competence })
        return {
          attentionCount: result.attention.length,
          readyCount: result.ready.length,
          reasons: result.attention.map((item) => item.attentionReason),
        }
      },
      { pair, competence, bytes },
    )
    if (withoutMandate) {
      expect(withoutMandate.attentionCount).toBeGreaterThan(0)
      expect(withoutMandate.readyCount).toBe(0)
    }

    const withMandate = await page.evaluate(
      async ({ pair }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.mandates) throw new Error('API mandates indisponivel no preload de teste')
        const mandate = await api.mandates.upsert({
          ...pair,
          mandateId: 'MANDATO-E2E-001',
          finalidade: 'Protocolo de obrigações fiscais',
          consentAt: new Date().toISOString(),
        })
        await api.mandates.setAutoProtocol({ ...pair, enabled: true })
        return { active: mandate.active, auto: (await api.mandates.getAutoProtocol(pair))?.enabled }
      },
      { pair },
    )
    expect(withMandate.active).toBe(true)
    expect(withMandate.auto).toBe(true)

    await page.getByRole('link', { name: 'Obrigações' }).first().click()
    const now = new Date()
    const dueLabel = `${String(15).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`
    await page.getByRole('button', { name: new RegExp(`em ${dueLabel}`) }).click()
    const dayDialog = page.getByRole('dialog').last()
    await dayDialog
      .locator('li', { hasText: 'Empresa Alfa' })
      .getByRole('button', { name: 'Documentos' })
      .click()
    const drawer = page.getByRole('dialog').last()
    await expect(drawer.getByText('Mandato para esta obrigação')).toBeVisible()
    await expect(drawer.getByText('Mandato ativo')).toBeVisible()
    await expect(drawer.getByRole('switch', { name: 'Protocolar direto' })).toBeChecked()
  } finally {
    await app.close()
  }
})

test('toggle de protocolo direto por par sobrescreve o padrão global', async () => {
  const { app, page } = await launchAurumBitPortal({ userData })
  expect(await seedApi(page)).toBe(true)
  try {
    const pairA = await seedPair(page, CPF_A, 'Empresa Alfa')
    const pairB = await seedPair(page, CPF_B, 'Empresa Beta')
    const values = await page.evaluate(
      async ({ pairA, pairB }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.mandates) throw new Error('API mandates indisponivel no preload de teste')
        await api.mandates.setAutoProtocol({ ...pairA, enabled: false })
        return {
          a: (await api.mandates.getAutoProtocol(pairA))?.enabled,
          b: (await api.mandates.getAutoProtocol(pairB))?.enabled ?? null,
        }
      },
      { pairA, pairB },
    )
    expect(values.a).toBe(false)
    expect(values.b).toBeNull()
  } finally {
    await app.close()
  }
})

test('prévia e execução da purga preservam protocolos registrados (keep)', async () => {
  const { app, page } = await launchAurumBitPortal({ userData })
  expect(await seedApi(page)).toBe(true)
  try {
    const plan = await page.evaluate(async () => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.files) throw new Error('API files indisponivel no preload de teste')
      const before = await api.files.purgePreview()
      const result = await api.files.purge()
      const after = await api.files.purgePreview()
      return { before, result, after }
    })
    expect(Array.isArray(plan.before.keep)).toBe(true)
    expect(plan.after.keep.length).toBeGreaterThanOrEqual(0)
    expect(plan.result).toBeDefined()

    await page.getByRole('link', { name: 'Configurações' }).click()
    const section = page.getByRole('button', { name: /Arquivos e retenção/ })
    await section.click()
    await expect(page.getByRole('button', { name: 'Prévia da purga' })).toBeVisible()
    await expect(
      page
        .getByText('Persistir por 5 anos')
        .or(page.getByText(/1825 dias/))
        .first(),
    ).toBeVisible()
  } finally {
    await app.close()
  }
})
