import { eq } from 'drizzle-orm'
import { BUILTIN_SERVICES } from '../../../shared/builtins'
import { recipeDefinitionSchema, type RecipeDefinition } from '../../../shared/recipe'
import { logger } from '../logger'
import type { AppDatabase } from './database'
import { credentials, recipes, services, sessions } from './schema'

/** Parâmetros efêmeros de SSO/OAuth que não identificam o portal. */
const VOLATILE_PARAMS = new Set([
  'session_code',
  'tab_id',
  'client_data',
  'authorization_id',
  'code',
  'state',
  'nonce',
  'token',
  '_csrf',
  'timestamp',
  't',
])

/**
 * Chave canônica de um portal: host (sem www) + path sem barra final + query
 * estável ordenada. Usada para detectar um serviço personalizado que repete
 * um portal nativo (ex.: "Portal do Simples Nacional" duplicando o builtin).
 */
export function canonicalServiceKey(baseUrl: string): string {
  try {
    const url = new URL(baseUrl)
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    const path = (url.pathname || '/').replace(/\/+$/, '').toLowerCase() || '/'
    const pairs = Array.from(url.searchParams.entries())
      .filter(([key]) => !VOLATILE_PARAMS.has(key.toLowerCase()))
      .map(([key, value]) => `${key.toLowerCase()}=${value}`)
      .sort()
    return `${host}${path}${pairs.length > 0 ? `?${pairs.join('&')}` : ''}`
  } catch {
    return baseUrl.trim().toLowerCase()
  }
}

export interface DuplicateServicePlan {
  duplicateId: string
  duplicateName: string
  duplicateSlug: string
  canonicalId: string
  canonicalName: string
  reason: 'url' | 'slug'
}

/** Enumera serviços personalizados que duplicam um portal nativo. */
export function planServiceDedupe(db: AppDatabase): DuplicateServicePlan[] {
  const all = db.select().from(services).all()
  const natives = all.filter((row) =>
    BUILTIN_SERVICES.some((seed) => seed.id === row.id && seed.baseUrl === row.baseUrl),
  )
  const custom = all.filter((row) => !row.isBuiltin)
  const byUrl = new Map(natives.map((row) => [canonicalServiceKey(row.baseUrl), row]))
  const bySlug = new Map(natives.map((row) => [row.slug.toLowerCase(), row]))
  const plan: DuplicateServicePlan[] = []
  for (const row of custom) {
    const canonical =
      byUrl.get(canonicalServiceKey(row.baseUrl)) ?? bySlug.get(row.slug.toLowerCase())
    if (!canonical) continue
    plan.push({
      duplicateId: row.id,
      duplicateName: row.name,
      duplicateSlug: row.slug,
      canonicalId: canonical.id,
      canonicalName: canonical.name,
      reason: byUrl.has(canonicalServiceKey(row.baseUrl)) ? 'url' : 'slug',
    })
  }
  return plan
}

function parseRecipe(raw: unknown): RecipeDefinition | null {
  const parsed = recipeDefinitionSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export interface DedupeResult {
  removed: DuplicateServicePlan[]
  migratedCredentials: number
  migratedSessions: number
  preservedPasswordRecipe: number
}

/**
 * Remove portais duplicados preservando os dados do operador:
 * credenciais e sessões são reatribuídas ao portal nativo; uma receita gravada
 * de senha é aproveitada como `passwordSteps` da receita nativa (que continua
 * com o método padrão parametrizado em `shared/builtins.ts`).
 */
export function dedupeBuiltinServices(db: AppDatabase): DedupeResult {
  const plan = planServiceDedupe(db)
  const result: DedupeResult = {
    removed: [],
    migratedCredentials: 0,
    migratedSessions: 0,
    preservedPasswordRecipe: 0,
  }
  if (plan.length === 0) return result

  db.transaction((tx) => {
    for (const item of plan) {
      const credentialRows = tx
        .select()
        .from(credentials)
        .where(eq(credentials.serviceId, item.duplicateId))
        .all()
      for (const row of credentialRows) {
        tx.update(credentials)
          .set({ serviceId: item.canonicalId })
          .where(eq(credentials.id, row.id))
          .run()
        result.migratedCredentials += 1
      }

      const sessionRows = tx
        .select()
        .from(sessions)
        .where(eq(sessions.serviceId, item.duplicateId))
        .all()
      for (const row of sessionRows) {
        tx.update(sessions)
          .set({ serviceId: item.canonicalId })
          .where(eq(sessions.id, row.id))
          .run()
        result.migratedSessions += 1
      }

      const duplicateRecipe = tx
        .select()
        .from(recipes)
        .where(eq(recipes.serviceId, item.duplicateId))
        .get()
      if (duplicateRecipe) {
        const canonicalRecipe = tx
          .select()
          .from(recipes)
          .where(eq(recipes.serviceId, item.canonicalId))
          .get()
        const incoming = parseRecipe(duplicateRecipe.definition)
        if (canonicalRecipe && incoming && incoming.steps.length > 0) {
          const current = parseRecipe(canonicalRecipe.definition)
          // Quando mais de uma duplicata tem receita, a GRAVADA pelo usuário
          // prevalece sobre a automática — independente da ordem de exames.
          const preferIncoming =
            incoming.origin === 'recorded' ||
            (current?.origin !== 'recorded' && !current?.passwordSteps?.length)
          const passwordSteps = preferIncoming
            ? incoming.steps
            : (current?.passwordSteps ?? incoming.steps)
          const merged: RecipeDefinition = {
            ...(current ?? incoming),
            // A receita nativa é a fonte canônica; os passos gravados de senha
            // são preservados sem alterar o método padrão do portal.
            passwordSteps,
            ...(incoming.fields?.length && !current?.fields?.length
              ? { fields: incoming.fields }
              : {}),
            // Impede que o seed reescreva a receita mesclada no próximo boot.
            seedRevision: Math.max(current?.seedRevision ?? 1, 2),
          }
          tx.update(recipes)
            .set({ definition: merged, updatedAt: new Date().toISOString() })
            .where(eq(recipes.id, canonicalRecipe.id))
            .run()
          result.preservedPasswordRecipe += 1
        }
        tx.delete(recipes).where(eq(recipes.id, duplicateRecipe.id)).run()
      }

      // audit_events é APPEND-ONLY (trigger no banco): o histórico permanece
      // intacto; a consolidação é registrada como um evento novo pelo chamador.

      tx.delete(services).where(eq(services.id, item.duplicateId)).run()
      result.removed.push(item)
      logger.info('duplicate_service_removed', {
        duplicateId: item.duplicateId,
        canonicalId: item.canonicalId,
        reason: item.reason,
      })
    }
  })

  return result
}
