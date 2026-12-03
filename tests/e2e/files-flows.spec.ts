import { test, expect, type Page } from '@playwright/test'
import type { PortalTestWindow } from './helpers/portal-window'
import type { AurumBitPortalApi } from '../../shared/contracts'
import type { ArchivePreview, FileEntry } from '../../shared/types'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { createDatabase } from '../../electron/main/db/database'
import { auditEvents } from '../../electron/main/db/schema'
import { createUserDataDir, launchAurumBitPortal, removeUserDataDir } from './helpers/app'

/**
 * Fluxos E2E do módulo de arquivos (plano §9.2/F-15..F-23).
 * A3 expôs files/templates/jobs/obligations no preload — não há mais `skip`.
 * Nenhum portal real, mTLS, TSA ou serviço externo é usado.
 */

const CPF_A = '52998224725'
const CPF_B = '11144477735'
const MANDATE_ID = 'e2e-mandate-1'
const SENTINELS = ['PFXPASS-SENTINEL-7', 'CPF-SENTINEL-123', 'C:\\Clientes\\segredo\\']

interface Seeded {
  clientId: string
  obligationId: string
}

interface LaunchOptions {
  mandate?: boolean
  autoProtocol?: boolean
}

function competenceNow(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

async function pdfBase64(
  competence: string,
  marker = '',
): Promise<{ bytes: string; hash: string }> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const page = doc.addPage([595, 842])
  const period = `${competence.slice(5)}.${competence.slice(0, 4)}`
  page.drawText('DCTF', { x: 60, y: 800, size: 12, font })
  page.drawText('COMPETENCIA', { x: 60, y: 770, size: 12, font })
  page.drawText(period, { x: 60, y: 742, size: 18, font })
  page.drawText('PROTOCOLO', { x: 60, y: 710, size: 12, font })
  page.drawText('123456', { x: 60, y: 682, size: 16, font })
  // Fora das âncoras: só muda o SHA-256 para gerar um job distinto (colisão/conflictos).
  if (marker) page.drawText(marker, { x: 60, y: 100, size: 9, font })
  const bytes = Buffer.from(await doc.save())
  return { bytes: bytes.toString('base64'), hash: createHash('sha256').update(bytes).digest('hex') }
}

/** Âncora aceita por `templates.create` (mantém literais do schema). */
type TemplateAnchorInput = Parameters<
  NonNullable<AurumBitPortalApi['templates']>['create']
>[0]['anchors'][number]

/** Bboxes das duas âncoras de `pdfBase64` — regiões separadas do rótulo. */
function templateAnchors(): TemplateAnchorInput[] {
  return [
    {
      page: 1,
      bbox: { x: 0.05, y: 0.092, width: 0.45, height: 0.034 },
      fieldName: 'competencia',
      type: 'competence',
      strategy: 'region-text',
      multiline: true,
      confidence: 'high',
    },
    {
      page: 1,
      bbox: { x: 0.05, y: 0.165, width: 0.45, height: 0.032 },
      fieldName: 'protocolo',
      type: 'protocol',
      strategy: 'region-text',
      multiline: true,
      confidence: 'high',
    },
  ]
}

async function seedApi(page: Page, rootPath: string, options: LaunchOptions): Promise<boolean> {
  return page.evaluate(
    async ({ root, auto }) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (
        !api?.files?.list ||
        !api?.templates?.create ||
        !api?.jobs?.submit ||
        !api?.obligations?.documents
      ) {
        return false
      }
      await api.settings.set({ filesModuleEnabled: true, autoProtocolEnabledDefault: auto })
      await api.settings.set({
        filesRoot: {
          path: root,
          canonicalPath: root,
          rootId: 'e2e-root-id',
          validatedAt: new Date().toISOString(),
        },
      })
      return true
    },
    { root: rootPath, auto: options.autoProtocol === true },
  )
}

async function createClientAndObligation(page: Page, cpf: string, name: string): Promise<Seeded> {
  return page.evaluate(
    async ({ cpf, name }) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      const department = await api.obligations.createDepartment({ name: `Fiscal E2E ${name}` })
      const obligation = await api.obligations.createObligation({
        name: 'DCTF E2E',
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

interface Archived {
  preview: ArchivePreview
  file: FileEntry
}

/** Mandato em tabela — a env var só vale quando NODE_ENV !== 'production'. */
async function seedMandate(page: Page, seeded: Seeded, autoProtocol: boolean): Promise<void> {
  await page.evaluate(
    async ({ seeded, autoProtocol }) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      const mandates = api.mandates
      if (!mandates) throw new Error('API mandates indisponivel no preload de teste')
      await mandates.upsert({
        ...seeded,
        mandateId: 'MANDATO-E2E-FLOW',
        finalidade: 'Protocolo de obrigações fiscais',
        consentAt: new Date().toISOString(),
      })
      if (autoProtocol) await mandates.setAutoProtocol({ ...seeded, enabled: true })
    },
    { seeded, autoProtocol },
  )
}

async function archiveSample(
  page: Page,
  seeded: Seeded,
  bytes: string,
  templateId?: string,
  mode: 'review' | 'direct' = 'review',
): Promise<Archived> {
  return page.evaluate(
    async ({ seeded, bytes, templateId, mode }) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      const jobs = api.jobs
      if (!jobs) throw new Error('API jobs indisponivel no preload de teste')
      const upload = await jobs.upload({ fileName: 'anchor-basic.pdf', bytesBase64: bytes })
      const preview = await jobs.submit({
        kind: 'archive',
        clientId: seeded.clientId,
        obligationId: seeded.obligationId,
        templateId,
        sourcePath: upload.stagingPath,
        preconfirm: true,
      })
      if (!('jobId' in preview)) throw new Error('submit nao retornou preview com jobId')
      const file = await jobs.commit({ jobId: preview.jobId, mode })
      return { preview, file }
    },
    { seeded, bytes, templateId, mode },
  )
}

let userData: string
let rootPath: string

test.beforeEach(() => {
  userData = createUserDataDir()
  rootPath = mkdtempSync(path.join(os.tmpdir(), 'aurumbit-files-root-'))
})

test.afterEach(() => {
  removeUserDataDir(userData)
  rmSync(rootPath, { recursive: true, force: true })
})

async function openWithFlag(options: LaunchOptions = {}) {
  const { app, page } = await launchAurumBitPortal({
    userData,
    extraEnv: options.mandate ? { AURUMBIT_FILES_MANDATE_ID: MANDATE_ID } : {},
  })
  const ready = await seedApi(page, rootPath, options)
  return { app, page, ready }
}

/**
 * Auditoria do MÓDULO: nenhum segredo, caminho absoluto, basename ou CPF em
 * metadata_json. Eventos legados de cliente/departamento (fora do módulo)
 * são excluídos — o vazamento de nome nesses eventos é achado preexistente.
 */
function assertAuditIsRedacted(secrets: string[]): void {
  const context = createDatabase(path.join(userData, 'aurumbit-portal.db'))
  try {
    const rows = context.db
      .select()
      .from(auditEvents)
      .all()
      .filter((row) => /^(file\.|files\.|template\.|delivery\.)/.test(row.type))
    expect(rows.length).toBeGreaterThan(0)
    const serialized = JSON.stringify(rows.map((row) => row.metadata)).toLowerCase()
    for (const secret of [...SENTINELS, ...secrets]) {
      expect(serialized).not.toContain(secret.toLowerCase())
    }
    expect(serialized).not.toContain('c:\\clientes\\')
    expect(serialized).not.toContain('anchor-basic.pdf')
    expect(serialized).not.toContain('staging\\')
  } finally {
    context.close()
  }
}

test('criar âncora: editor abre com gesto contínuo e aceita tamanho livre', async () => {
  const { app, page, ready } = await openWithFlag()
  expect(ready).toBe(true)
  try {
    await page.getByRole('link', { name: 'Arquivos' }).click()
    await page.getByRole('button', { name: 'Novo modelo' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText('Arraste para marcar o campo').first()).toBeVisible()
    await expect(dialog.getByText(/de um caractere à página inteira/)).toBeVisible()
    const surface = dialog.getByLabel('Página do documento com âncoras')
    await expect(surface).toBeVisible()
    await expect(dialog.getByRole('switch', { name: 'Ajustar ao texto detectado' })).toBeVisible()
    await dialog.screenshot({ path: path.join(os.tmpdir(), 'aurumbit-anchor-editor.png') })

    // Tamanho livre também é validado pela fronteira IPC: 1 caractere (0,05%)
    // e página inteira (0,9 × 0,9) no mesmo template, com sobreposição.
    const anchors = await page.evaluate(async () => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      const templates = api.templates
      if (!templates) throw new Error('API templates indisponivel no preload de teste')
      const tiny = {
        page: 1,
        bbox: { x: 0.1, y: 0.1, width: 0.0005, height: 0.0005 },
        fieldName: 'um-caractere',
        type: 'free' as const,
        strategy: 'region-text' as const,
      }
      const full = {
        page: 1,
        bbox: { x: 0.05, y: 0.05, width: 0.9, height: 0.9 },
        fieldName: 'pagina-inteira',
        type: 'free' as const,
        strategy: 'region-text' as const,
      }
      const created = await templates.create({
        name: 'Modelo tamanho livre E2E',
        anchors: [tiny, full],
        sourceHash: 'a'.repeat(64),
      })
      const found = await templates.get(created.id)
      if (!found) throw new Error('Template criado nao encontrado')
      return found.anchors
    })
    expect(anchors).toHaveLength(2)
    expect(anchors[0]?.bbox.width).toBeCloseTo(0.0005, 6)
    expect(anchors[1]?.bbox.width).toBeCloseTo(0.9, 6)
    expect(anchors[1]?.bbox.height).toBeCloseTo(0.9, 6)
  } finally {
    await app.close()
  }
})

test('protocolar direto: guardrails com mandato, 1 clique e nome lógico/físico', async () => {
  const { app, page, ready } = await openWithFlag({ mandate: true, autoProtocol: true })
  expect(ready).toBe(true)
  const competence = competenceNow()
  const sample = await pdfBase64(competence)
  try {
    const seeded = await createClientAndObligation(page, CPF_A, 'Empresa Alfa')
    await seedMandate(page, seeded, true)
    const templateId = await page.evaluate(
      async ({ anchors, hash }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.templates) throw new Error('API templates indisponivel no preload de teste')
        return (await api.templates.create({ name: 'DCTF E2E', anchors, sourceHash: hash })).id
      },
      { anchors: templateAnchors(), hash: sample.hash },
    )
    const { preview, file } = await archiveSample(page, seeded, sample.bytes, templateId, 'direct')
    expect(preview.competence).toBe(competence)
    expect(preview.confidence).toBeGreaterThanOrEqual(90)
    expect(preview.attentionReason).toBeNull()
    expect(preview.autoProtocolEligible).toBe(true)
    expect(String(preview.documentType)).toContain(' -> ')
    expect(file.reviewStatus).toBe('direct')
    expect(file.protocolStatus).toBe('registered')
    expect(file.deliveryId).toBeTruthy()
    expect(file.storedName).toBe(`DCTF - ${competence.slice(5)}.${competence.slice(0, 4)}.pdf`)
    expect(file.storedName).not.toContain('->')
    expect(String(file.relativePath)).not.toContain('C:\\')
    expect(Object.keys(file)).not.toContain('absolutePath')

    // Colisão: nunca sobrescreve — sufixo " (2)" antes da extensão.
    const variant = await pdfBase64(competence, 'VIA 2')
    const second = await archiveSample(page, seeded, variant.bytes, templateId, 'review')
    expect(second.file.storedName).toBe(
      `DCTF - ${competence.slice(5)}.${competence.slice(0, 4)} (2).pdf`,
    )

    const panel = await page.evaluate(
      async ({ seeded, competence }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.obligations.documents) {
          throw new Error('API obligations.documents indisponivel no preload de teste')
        }
        return api.obligations.documents({
          clientId: seeded.clientId,
          obligationId: seeded.obligationId,
          competence,
        })
      },
      { seeded, competence },
    )
    expect(panel.ready).toHaveLength(0)
    expect(panel.delivery?.completedAt).toBeTruthy()
  } finally {
    await app.close()
  }
  assertAuditIsRedacted([CPF_A, 'Empresa Alfa'])
})

test('conflito de protocolo: Substituir / Complementar / Manter atual sem sobrescrever', async () => {
  const { app, page, ready } = await openWithFlag({ mandate: true, autoProtocol: true })
  expect(ready).toBe(true)
  const competence = competenceNow()
  const sample = await pdfBase64(competence)
  try {
    const seeded = await createClientAndObligation(page, CPF_B, 'Empresa Beta')
    await seedMandate(page, seeded, true)
    const templateId = await page.evaluate(
      async ({ anchors, hash }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.templates) throw new Error('API templates indisponivel no preload de teste')
        return (
          await api.templates.create({ name: 'DCTF Conflito E2E', anchors, sourceHash: hash })
        ).id
      },
      { anchors: templateAnchors(), hash: sample.hash },
    )
    const original = await archiveSample(page, seeded, sample.bytes, templateId, 'review')
    await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.obligations.protocol) {
        throw new Error('API obligations.protocol indisponivel no preload de teste')
      }
      await api.obligations.protocol({ fileId, decision: 'register' })
    }, String(original.file.id))

    const incomingSample = await pdfBase64(competence, 'VIA 2')
    const incoming = await archiveSample(page, seeded, incomingSample.bytes, templateId, 'review')
    expect(incoming.preview.attentionReason).toBe('protocol-exists')
    const conflictMessage = await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.obligations.protocol) {
        throw new Error('API obligations.protocol indisponivel no preload de teste')
      }
      try {
        await api.obligations.protocol({ fileId, decision: 'register' })
        return null
      } catch (error) {
        return (error as { message?: string }).message ?? 'unknown'
      }
    }, String(incoming.file.id))
    expect(conflictMessage).toContain('Já existe protocolo')

    const replaced = await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.obligations.protocol) {
        throw new Error('API obligations.protocol indisponivel no preload de teste')
      }
      return api.obligations.protocol({ fileId, decision: 'replace' })
    }, String(incoming.file.id))
    expect(replaced.file.protocolStatus).toBe('registered')
    expect(replaced.file.protocolDecision).toBe('replace')
    const oldStatus = await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.files) throw new Error('API files indisponivel no preload de teste')
      return (await api.files.list({ limit: 50 })).items.find((item) => item.id === fileId)
        ?.protocolStatus
    }, String(original.file.id))
    expect(oldStatus).toBe('superseded')

    const thirdSample = await pdfBase64(competence, 'VIA 3')
    const third = await archiveSample(page, seeded, thirdSample.bytes, templateId, 'review')
    const complemented = await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.obligations.protocol) {
        throw new Error('API obligations.protocol indisponivel no preload de teste')
      }
      return api.obligations.protocol({ fileId, decision: 'complement' })
    }, String(third.file.id))
    expect(complemented.file.protocolStatus).toBe('complemented')
    expect(complemented.file.parentFileId).toBe(incoming.file.id)

    const fourthSample = await pdfBase64(competence, 'VIA 4')
    const fourth = await archiveSample(page, seeded, fourthSample.bytes, templateId, 'review')
    const kept = await page.evaluate(async (fileId: string) => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      if (!api.obligations.protocol) {
        throw new Error('API obligations.protocol indisponivel no preload de teste')
      }
      return api.obligations.protocol({ fileId, decision: 'keep' })
    }, String(fourth.file.id))
    expect(kept.file.protocolStatus).toBe('pending')
    expect(kept.file.protocolDecision).toBe('keep')

    await page.getByRole('link', { name: 'Obrigações' }).first().click()
    const now = new Date()
    const dueLabel = `${String(15).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`
    await page.getByRole('button', { name: new RegExp(`em ${dueLabel}`) }).click()
    const dayDialog = page.getByRole('dialog').last()
    await dayDialog
      .locator('li', { hasText: 'Empresa Beta' })
      .getByRole('button', { name: 'Documentos' })
      .click()
    const panel = page.getByRole('dialog').last()
    await expect(panel.getByText('Documentos da obrigação')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Substituir' }).first()).toBeVisible()
    await panel.getByRole('button', { name: 'Substituir' }).first().click()
    const dialog = page.getByRole('dialog').last()
    await expect(dialog.getByText('Protocolo existente')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Substituir' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Complementar' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Manter atual' })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('isolamento A/B: a visão de A não mostra arquivos de B e a auditoria é limpa', async () => {
  const { app, page, ready } = await openWithFlag()
  expect(ready).toBe(true)
  try {
    const a = await createClientAndObligation(page, CPF_A, 'Empresa Alfa')
    const b = await createClientAndObligation(page, CPF_B, 'Empresa Beta')
    expect(a.clientId).not.toBe(b.clientId)
    const sample = await pdfBase64(competenceNow())
    await archiveSample(page, a, sample.bytes)
    await archiveSample(page, b, sample.bytes)

    const lists = await page.evaluate(
      async ({ a, b }) => {
        const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
        if (!api.files) throw new Error('API files indisponivel no preload de teste')
        const filesA = await api.files.list({ clientId: a.clientId, limit: 50 })
        const filesB = await api.files.list({ clientId: b.clientId, limit: 50 })
        return {
          countA: filesA.items.length,
          countB: filesB.items.length,
          leaked: filesA.items.some((file) => file.clientId === b.clientId),
          leakedBack: filesB.items.some((file) => file.clientId === a.clientId),
          absoluteLeak: JSON.stringify([...filesA.items, ...filesB.items]).includes('C:\\'),
        }
      },
      { a, b },
    )
    expect(lists.countA).toBeGreaterThan(0)
    expect(lists.countB).toBeGreaterThan(0)
    expect(lists.leaked).toBe(false)
    expect(lists.leakedBack).toBe(false)
    expect(lists.absoluteLeak).toBe(false)
  } finally {
    await app.close()
  }
  assertAuditIsRedacted([CPF_A, CPF_B, 'Empresa Alfa', 'Empresa Beta'])
})

test('flag desligada: canais negados e menu oculto após reinício', async () => {
  const { app, page, ready } = await openWithFlag()
  expect(ready).toBe(true)
  try {
    const codes = await page.evaluate(async () => {
      const api = (globalThis as unknown as PortalTestWindow).aurumBitPortal
      // Locais (não acesso direto): o narrowing do TS atravessa closures
      // apenas para `const` locais, nunca para acesso a propriedade.
      const files = api.files
      const templates = api.templates
      const jobs = api.jobs
      if (!files || !templates || !jobs) {
        throw new Error('APIs de arquivos indisponiveis no preload de teste')
      }
      const afterSet = await api.settings.set({ filesModuleEnabled: false })
      const messageOf = async (fn: () => Promise<unknown>): Promise<string | null> => {
        try {
          await fn()
          return null
        } catch (error) {
          return (error as { message?: string }).message ?? 'unknown'
        }
      }
      return {
        afterSetFlag: afterSet?.filesModuleEnabled,
        list: await messageOf(() => files.list({ limit: 10 })),
        templates: await messageOf(() => templates.list()),
        submit: await messageOf(() =>
          jobs.submit({
            kind: 'archive',
            clientId: 'x',
            obligationId: 'x',
            sourcePath: 'staging\\doc.pdf',
          }),
        ),
      }
    })
    expect(codes.afterSetFlag).toBe(false)
    // O contextBridge recria o Error no mundo principal e perde propriedades
    // customizadas (`code`); o código estável é provado nos testes de contrato
    // IPC. Aqui o observable é a mensagem ao operador.
    for (const message of [codes.list, codes.templates, codes.submit]) {
      expect(message).toContain('Módulo de arquivos desativado')
    }
  } finally {
    await app.close()
  }

  // Renderer novo lê a flag persistida: item "Arquivos" some (D18).
  const relaunched = await launchAurumBitPortal({ userData })
  try {
    await expect(relaunched.page.getByRole('link', { name: 'Arquivos' })).toHaveCount(0)
  } finally {
    await relaunched.app.close()
  }
})
