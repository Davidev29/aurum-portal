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
    anchors: row.anchors,
    layoutSignature: row.layoutSignature,
    regime: row.regime,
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

/** Cria a versão 1. Zod revalida no repositório (fronteira dupla). */
export function createTemplate(db: AppDatabase, input: CreateTemplateInput): DocumentTemplate {
  const parsed = templatesCreateSchema.parse(input)
  const now = new Date().toISOString()
  const row: DocumentTemplateRow = {
    id: randomUUID(),
    name: parsed.name,
    version: 1,
    serviceId: parsed.serviceId ?? null,
    obligationId: parsed.obligationId ?? null,
    anchors: parsed.anchors,
    layoutSignature: computeLayoutSignature(parsed.anchors, parsed.regime),
    regime: parsed.regime,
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

export function getTemplateByNameAndVersion(
  db: AppDatabase,
  name: string,
  version: number,
): DocumentTemplate | null {
  const row = db
    .select()
    .from(documentTemplates)
    .where(and(eq(documentTemplates.name, name), eq(documentTemplates.version, version)))
    .get()
  return row ? mapDocumentTemplate(row) : null
}

/** Com `clientId`, lista somente os templates vinculados àquele cliente. */
export function listTemplates(db: AppDatabase, clientId?: string): DocumentTemplate[] {
  if (!clientId) {
    return db
      .select()
      .from(documentTemplates)
      .orderBy(asc(documentTemplates.name), asc(documentTemplates.version))
      .all()
      .map(mapDocumentTemplate)
  }
  return db
    .select({ template: documentTemplates })
    .from(documentTemplateClients)
    .innerJoin(documentTemplates, eq(documentTemplateClients.templateId, documentTemplates.id))
    .where(eq(documentTemplateClients.clientId, clientId))
    .orderBy(asc(documentTemplates.name), asc(documentTemplates.version))
    .all()
    .map((row) => mapDocumentTemplate(row.template))
}

/**
 * Edição NUNCA sobrescreve uma versão em uso: cria `version + 1` e mantém
 * os vínculos antigos na versão anterior (D11).
 */
export function updateTemplateVersion(
  db: AppDatabase,
  input: z.input<typeof templatesUpdateSchema>,
): DocumentTemplate {
  let parsed: z.output<typeof templatesUpdateSchema>
  try {
    parsed = templatesUpdateSchema.parse(input)
  } catch (error) {
    throw new AppError('VALIDATION', (error as ZodError).issues[0]?.message ?? 'Dados inválidos')
  }
  const current = getTemplate(db, parsed.id)
  if (!current) throw new AppError('NOT_FOUND', 'Template não encontrado')
  const nextVersion = current.version + 1
  const name = parsed.name ?? current.name
  if (getTemplateByNameAndVersion(db, name, nextVersion)) {
    throw new AppError('CONFLICT', 'Versão de template já existe')
  }
  const anchors = parsed.anchors ?? current.anchors
  const regime = parsed.regime ?? current.regime
  const now = new Date().toISOString()
  const row: DocumentTemplateRow = {
    ...current,
    id: randomUUID(),
    name,
    version: nextVersion,
    serviceId: current.serviceId,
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
    createdBy: parsed.createdBy ?? current.createdBy,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(documentTemplates).values(row).run()
  return mapDocumentTemplate(row)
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
