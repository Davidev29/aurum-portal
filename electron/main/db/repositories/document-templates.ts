import { createHash, randomUUID } from 'node:crypto'
import { and, asc, eq } from 'drizzle-orm'
import { z, type ZodError } from 'zod'
import { templatesCreateSchema, templatesUpdateSchema } from '../../../../shared/contracts'
import type { DocumentTemplate } from '../../../../shared/types'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import {
  clients,
  documentTemplateClients,
  documentTemplates,
  type DocumentTemplateRow,
} from '../schema'

export function mapDocumentTemplate(row: DocumentTemplateRow): DocumentTemplate {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    serviceId: row.serviceId,
    obligationId: row.obligationId ?? null,
    active: row.active,
    hasVisualSource: Boolean(row.visualSourcePath),
    sourceFileName: row.visualSourceName ?? null,
    anchors: row.anchors,
    layoutSignature: row.layoutSignature,
    regime: row.regime,
    revenueCollectionEnabled: row.revenueCollectionEnabled,
    revenueCollectionSources: row.revenueCollectionSources ?? [],
    revenueSourceLabel: row.revenueSourceLabel ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Assinatura de layout (D10): só texto-âncora + regime. Nunca o PDF de origem,
 * competência, protocolo ou valor extraído — o mesmo molde replicado para
 * outro cliente precisa produzir a mesma assinatura.
 */
export function computeLayoutSignature(
  anchors: Array<{ fieldName: string; type: string; anchorText?: string }>,
  regime: string,
): string {
  const payload = anchors.map((anchor) => ({
    fieldName: anchor.fieldName,
    type: anchor.type,
    anchorText: anchor.anchorText ?? null,
  }))
  return createHash('sha256')
    .update(JSON.stringify({ regime, anchors: payload }))
    .digest('hex')
}

export type CreateTemplateInput = z.input<typeof templatesCreateSchema> & {
  createdBy?: string
}

export interface CreateTemplateOptions {
  id?: string
  visualSourcePath?: string | null
  visualSourceName?: string | null
}

/** Cria a versão 1. Zod revalida no repositório (fronteira dupla). */
export function createTemplate(
  db: AppDatabase,
  input: CreateTemplateInput,
  options: CreateTemplateOptions = {},
): DocumentTemplate {
  const parsed = templatesCreateSchema.parse(input)
  const now = new Date().toISOString()
  const row: DocumentTemplateRow = {
    id: options.id ?? randomUUID(),
    name: parsed.name,
    version: 1,
    serviceId: parsed.serviceId ?? null,
    obligationId: parsed.obligationId ?? null,
    active: true,
    visualSourcePath: options.visualSourcePath ?? null,
    visualSourceName: options.visualSourceName ?? null,
    anchors: parsed.anchors,
    layoutSignature: computeLayoutSignature(parsed.anchors, parsed.regime),
    regime: parsed.regime,
    revenueCollectionEnabled: parsed.revenueCollectionEnabled ?? false,
    revenueCollectionSources: parsed.revenueCollectionSources ?? [],
    revenueSourceLabel: parsed.revenueSourceLabel ?? null,
    createdBy: input.createdBy ?? 'system',
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(documentTemplates).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Já existe um template com este nome e versão')
    }
    throw error
  }
  return mapDocumentTemplate(row)
}

export function getTemplate(db: AppDatabase, id: string): DocumentTemplate | null {
  const row = db.select().from(documentTemplates).where(eq(documentTemplates.id, id)).get()
  return row ? mapDocumentTemplate(row) : null
}

/** Caminho interno relativo; só o Main usa para abrir/substituir o documento visual. */
export function getTemplateVisualSource(
  db: AppDatabase,
  id: string,
): { path: string; fileName: string | null } | null {
  const row = db
    .select({
      path: documentTemplates.visualSourcePath,
      fileName: documentTemplates.visualSourceName,
    })
    .from(documentTemplates)
    .where(eq(documentTemplates.id, id))
    .get()
  return row?.path ? { path: row.path, fileName: row.fileName } : null
}

export function getTemplateByNameAndVersion(
  db: AppDatabase,
  name: string,
  version: number,
): DocumentTemplate | null {
  const row = db
    .select()
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.name, name),
        eq(documentTemplates.version, version),
        eq(documentTemplates.active, true),
      ),
    )
    .get()
  return row ? mapDocumentTemplate(row) : null
}

/** Com `clientId`, lista somente os templates vinculados àquele cliente. */
export function listTemplates(db: AppDatabase, clientId?: string): DocumentTemplate[] {
  if (!clientId) {
    return db
      .select()
      .from(documentTemplates)
      .where(eq(documentTemplates.active, true))
      .orderBy(asc(documentTemplates.name), asc(documentTemplates.version))
      .all()
      .map(mapDocumentTemplate)
  }
  return db
    .select({ template: documentTemplates })
    .from(documentTemplateClients)
    .innerJoin(documentTemplates, eq(documentTemplateClients.templateId, documentTemplates.id))
    .where(and(eq(documentTemplateClients.clientId, clientId), eq(documentTemplates.active, true)))
    .orderBy(asc(documentTemplates.name), asc(documentTemplates.version))
    .all()
    .map((row) => mapDocumentTemplate(row.template))
}

/** Atualiza o mesmo molde/id. Versões sobem para referência, sem criar duplicata. */
export function updateTemplateVersion(
  db: AppDatabase,
  input: z.input<typeof templatesUpdateSchema>,
  source?: { visualSourcePath: string; visualSourceName: string },
): DocumentTemplate {
  let parsed: z.output<typeof templatesUpdateSchema>
  try {
    parsed = templatesUpdateSchema.parse(input)
  } catch (error) {
    throw new AppError('VALIDATION', (error as ZodError).issues[0]?.message ?? 'Dados inválidos')
  }
  const current = getTemplate(db, parsed.id)
  if (!current) throw new AppError('NOT_FOUND', 'Template não encontrado')
  const currentSource = getTemplateVisualSource(db, parsed.id)
  const name = parsed.name ?? current.name
  let nextVersion = current.version + 1
  while (true) {
    const collision = getTemplateByNameAndVersion(db, name, nextVersion)
    if (!collision || collision.id === current.id) break
    nextVersion += 1
  }
  const anchors = parsed.anchors ?? current.anchors
  const regime = parsed.regime ?? current.regime
  const now = new Date().toISOString()
  db.update(documentTemplates)
    .set({
      name,
      version: nextVersion,
      obligationId:
        parsed.obligationId !== undefined
          ? (parsed.obligationId ?? null)
          : (current.obligationId ?? null),
      anchors,
      layoutSignature:
        parsed.anchors || parsed.regime
          ? computeLayoutSignature(anchors, regime)
          : current.layoutSignature,
      regime,
      revenueCollectionEnabled: parsed.revenueCollectionEnabled ?? current.revenueCollectionEnabled,
      revenueCollectionSources: parsed.revenueCollectionSources ?? current.revenueCollectionSources,
      revenueSourceLabel: parsed.revenueSourceLabel ?? current.revenueSourceLabel,
      visualSourcePath: source?.visualSourcePath ?? currentSource?.path ?? null,
      visualSourceName: source?.visualSourceName ?? currentSource?.fileName ?? null,
      updatedAt: now,
    })
    .where(eq(documentTemplates.id, parsed.id))
    .run()
  const updated = getTemplate(db, parsed.id)
  if (!updated) throw new AppError('NOT_FOUND', 'Molde não encontrado após atualização')
  return updated
}

/** Arquiva o molde sem remover referências históricas de arquivos/auditoria. */
export function archiveTemplate(
  db: AppDatabase,
  id: string,
): { template: DocumentTemplate; visualSourcePath: string | null } {
  const current = getTemplate(db, id)
  if (!current) throw new AppError('NOT_FOUND', 'Molde não encontrado')
  const visualSourcePath = getTemplateVisualSource(db, id)?.path ?? null
  if (!current.active) return { template: current, visualSourcePath }
  db.update(documentTemplates)
    .set({
      active: false,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(documentTemplates.id, id))
    .run()
  const archived = getTemplate(db, id)
  if (!archived) throw new AppError('NOT_FOUND', 'Molde não encontrado após arquivamento')
  return { template: archived, visualSourcePath }
}

export function clearTemplateVisualSource(db: AppDatabase, id: string): void {
  db.update(documentTemplates)
    .set({
      visualSourcePath: null,
      visualSourceName: null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(documentTemplates.id, id))
    .run()
}

/** Um cliente por vez; falha individualmente não aborta o lote (F-04). */
export function linkTemplateToClient(
  db: AppDatabase,
  templateId: string,
  clientId: string,
): { created: boolean } {
  const client = db.select({ id: clients.id }).from(clients).where(eq(clients.id, clientId)).get()
  if (!client) return { created: false }
  const result = db
    .insert(documentTemplateClients)
    .values({ templateId, clientId, createdAt: new Date().toISOString() })
    .onConflictDoNothing()
    .returning({ templateId: documentTemplateClients.templateId })
    .all()
  return { created: result.length > 0 }
}

export function replicateTemplate(
  db: AppDatabase,
  templateId: string,
  clientIds: string[],
): { created: number; skipped: number } {
  if (!getTemplate(db, templateId)) throw new AppError('NOT_FOUND', 'Template não encontrado')
  let created = 0
  let skipped = 0
  for (const clientId of clientIds) {
    try {
      if (linkTemplateToClient(db, templateId, clientId).created) created += 1
      else skipped += 1
    } catch {
      // Replica é idempotente e tolerante a falha parcial: segue para o próximo.
      skipped += 1
    }
  }
  return { created, skipped }
}

export function listTemplateClientIds(db: AppDatabase, templateId: string): string[] {
  return db
    .select({ clientId: documentTemplateClients.clientId })
    .from(documentTemplateClients)
    .where(eq(documentTemplateClients.templateId, templateId))
    .all()
    .map((row) => row.clientId)
}
