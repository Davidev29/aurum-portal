import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppSettings } from '../../../shared/types'
import { BUILTIN_SERVICES } from '../../../shared/builtins'
import { buildAutoRecipe } from '../../../shared/custom-service'
import { stripVolatileQueryParams } from '../../../shared/custom-service'
import { coerceSettings, DEFAULT_SETTINGS } from '../../../shared/settings'
import { logger } from '../logger'
import type { AppDatabase } from './database'
import { clients, recipes, services, settings } from './schema'

/** Revisão de um definition de receita (0 para receitas antigas/ gravadas). */
export function recipeRevision(definition: unknown): number {
  if (!definition || typeof definition !== 'object') return 0
  const raw = (definition as { seedRevision?: unknown }).seedRevision
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
}

/**
 * Uma receita nativa desatualizada precisa ser reconciliada mesmo quando o
 * operador a marcou como `verified` — foi exatamente o que manteve o FGTS
 * Digital com a receita genérica do gov.br após a correção do fluxo.
 */
export function shouldHealBuiltinRecipe(
  storedDefinition: unknown,
  storedStatus: string,
  seedDefinition: unknown,
): boolean {
  if (JSON.stringify(storedDefinition) === JSON.stringify(seedDefinition)) return false
  if (storedStatus === 'broken' || storedStatus === 'draft') return true
  return recipeRevision(storedDefinition) < recipeRevision(seedDefinition)
}

/**
 * URLs-base antigas de serviços nativos quebradas por mudança de rota do
 * portal: curadas no boot somente quando a URL atual é exatamente a legada
 * (uma URL personalizada pelo operador nunca é sobrescrita).
 */
const LEGACY_BUILTIN_BASE_URLS: Record<string, string[]> = {
  // DT-e: #/certificado redireciona para o plugin Lacuna Web PKI; a raiz tem
  // o CTA "Acesso GOV.BR", que dispara o SSO e o mTLS do app.
  'builtin-dte-sefaz-ce': ['https://portal-dte.sefaz.ce.gov.br/#/certificado'],
}

export function seedBuiltins(db: AppDatabase, force = false): void {
  const now = new Date().toISOString()
  for (const [index, seed] of BUILTIN_SERVICES.entries()) {
    const existing = db.select().from(services).where(eq(services.id, seed.id)).get()
    if (!existing) {
      db.insert(services)
        .values({
          id: seed.id,
          slug: seed.slug,
          name: seed.name,
          category: seed.category,
          baseUrl: seed.baseUrl,
          allowedDomains: seed.allowedDomains,
          authMethods: seed.authMethods,
          defaultAuth: seed.defaultAuth,
          notes: seed.notes,
          isBuiltin: true,
          enabled: true,
          favorite: false,
          sortOrder: index,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      const recipeId = `recipe-${seed.slug}`
      db.insert(recipes)
        .values({
          id: recipeId,
          serviceId: seed.id,
          version: 1,
          definition: seed.recipe,
          autoSubmit: seed.recipe.autoSubmit,
          status: 'draft',
          lastVerifiedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    } else if (existing.isBuiltin) {
      // Atualiza allowlist canônica sem apagar domínios adicionais que o
      // operador adicionou (portal próprio com SSO em subdomínio novo).
      const mergedDomains = Array.from(
        new Set([...seed.allowedDomains, ...existing.allowedDomains]),
      )
      const existingDomains = new Set(existing.allowedDomains)
      const domainsDiffer =
        mergedDomains.length !== existingDomains.size ||
        mergedDomains.some((domain) => !existingDomains.has(domain))
      const recipe = db.select().from(recipes).where(eq(recipes.serviceId, seed.id)).get()
      // Receitas quebradas/rascunho E receitas nativas com revisão de seed
      // mais antiga são restauradas para a definição atual do código.
      // A revisão explícita evita depender de re-sync manual (incidente #7).
      const shouldHealRecipe =
        recipe !== undefined &&
        recipe !== null &&
        shouldHealBuiltinRecipe(recipe.definition, recipe.status, seed.recipe)
      const staleVerified =
        recipe !== undefined &&
        recipe !== null &&
        recipe.status === 'verified' &&
        recipeRevision(recipe.definition) < recipeRevision(seed.recipe)
      const legacyBaseUrls = LEGACY_BUILTIN_BASE_URLS[seed.id] ?? []
      const shouldHealBaseUrl =
        existing.baseUrl !== seed.baseUrl && legacyBaseUrls.includes(existing.baseUrl)
      if (domainsDiffer || shouldHealRecipe || shouldHealBaseUrl) {
        if (domainsDiffer || shouldHealBaseUrl) {
          db.update(services)
            .set({
              ...(domainsDiffer ? { allowedDomains: mergedDomains } : {}),
              ...(shouldHealBaseUrl ? { baseUrl: seed.baseUrl } : {}),
              updatedAt: now,
            })
            .where(eq(services.id, seed.id))
            .run()
        }
        if (recipe && shouldHealRecipe) {
          db.update(recipes)
            .set({
              definition: seed.recipe,
              autoSubmit: seed.recipe.autoSubmit,
              ...(staleVerified ? { status: 'draft' as const } : {}),
              updatedAt: now,
            })
            .where(eq(recipes.id, recipe.id))
            .run()
        }
      }
      if (force) {
        db.update(services)
          .set({
            name: seed.name,
            category: seed.category,
            baseUrl: seed.baseUrl,
            allowedDomains: seed.allowedDomains,
            authMethods: seed.authMethods,
            defaultAuth: seed.defaultAuth,
            notes: seed.notes,
            enabled: true,
            updatedAt: now,
          })
          .where(eq(services.id, seed.id))
          .run()
        const recipe = db.select().from(recipes).where(eq(recipes.serviceId, seed.id)).get()
        if (recipe) {
          db.update(recipes)
            .set({
              definition: seed.recipe,
              autoSubmit: seed.recipe.autoSubmit,
              status: 'draft',
              updatedAt: now,
            })
            .where(eq(recipes.id, recipe.id))
            .run()
        } else {
          db.insert(recipes)
            .values({
              id: `recipe-${seed.slug}`,
              serviceId: seed.id,
              version: 1,
              definition: seed.recipe,
              autoSubmit: seed.recipe.autoSubmit,
              status: 'draft',
              createdAt: now,
              updatedAt: now,
            })
            .run()
        }
      }
    }
  }
}

/**
 * Automação retroativa: serviços personalizados
 *
 * 1. recebem a receita automática no boot quando não têm nenhuma (ex.: antes
 *    do cadastro simplificado);
 * 2. têm receitas auto-geradas DESATUALIZADAS regeneradas (comparando com o
 *    que o gerador produziria hoje). Receitas marcadas como `verified`
 *    (o login funcionou ao menos uma vez) nunca são tocadas. `autoSubmit`
 *    existente é preservado.
 *
 * Também limpa parâmetros de sessão efêmeros da URL base (ex.: ?cid=…), que
 * invalidam o acesso em sessões futuras. Idempotente; roda a cada boot.
 * Retorna quantos serviços foram curados/atualizados.
 */
export function healCustomServiceRecipes(db: AppDatabase): number {
  const now = new Date().toISOString()
  const customRows = db
    .select()
    .from(services)
    .all()
    .filter((row) => !row.isBuiltin)
  let healed = 0
  for (const row of customRows) {
    // Limpa parâmetros de sessão efêmeros da URL base (ex.: ISS Fortaleza com
    // ?cid=… ): eles invalidam o acesso em sessões futuras.
    const sanitized = stripVolatileQueryParams(row.baseUrl)
    let effectiveRow = row
    if (sanitized.url !== row.baseUrl) {
      db.update(services)
        .set({ baseUrl: sanitized.url, updatedAt: now })
        .where(eq(services.id, row.id))
        .run()
      effectiveRow = { ...row, baseUrl: sanitized.url }
    }
    const expected = buildAutoRecipe({
      slug: effectiveRow.slug,
      baseUrl: effectiveRow.baseUrl,
      authMethods: effectiveRow.authMethods,
    })
    const existing = db.select().from(recipes).where(eq(recipes.serviceId, effectiveRow.id)).get()
    if (existing) {
      if (existing.status === 'verified') continue
      // D10: receitas GRAVADAS pelo usuário (Gravação Assistida) jamais podem
      // ser sobrescritas pelo heal — o dano seria silencioso (o robô do
      // usuário sumia no boot seguinte).
      if (existing.definition.origin === 'recorded') continue
      if (existing.definition.steps.some((step) => step.source === 'recorded')) continue
      if (JSON.stringify(existing.definition) === JSON.stringify(expected)) continue
      try {
        db.update(recipes)
          .set({
            definition: expected,
            autoSubmit: existing.autoSubmit,
            status: 'draft',
            updatedAt: now,
          })
          .where(eq(recipes.id, existing.id))
          .run()
        healed += 1
      } catch (error) {
        logger.warn('seed.heal_recipe_failed', {
          serviceId: effectiveRow.id,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      continue
    }
    try {
      db.insert(recipes)
        .values({
          id: randomUUID(),
          serviceId: effectiveRow.id,
          version: 1,
          definition: expected,
          autoSubmit: expected.autoSubmit,
          status: 'draft',
          lastVerifiedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      healed += 1
    } catch (error) {
      // Nunca impede o boot; o usuário pode regenerar em Opções avançadas.
      logger.warn('seed.insert_recipe_failed', {
        serviceId: effectiveRow.id,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return healed
}

export function getSettings(db: AppDatabase): AppSettings {
  const row = db.select().from(settings).where(eq(settings.key, 'app')).get()
  return coerceSettings(row?.value)
}

export function saveSettings(
  db: AppDatabase,
  patch: Omit<Partial<AppSettings>, 'office' | 'letterhead'> & {
    office?: Partial<AppSettings['office']>
    letterhead?: Partial<AppSettings['letterhead']>
  },
): AppSettings {
  const current = getSettings(db)
  // `office`/`letterhead` são aninhados: mescla campo a campo para
  // atualizações parciais não apagarem o restante (logomarca, cores...).
  const nextOffice = patch.office ? { ...current.office, ...patch.office } : current.office
  const nextLetterhead = patch.letterhead
    ? { ...current.letterhead, ...patch.letterhead }
    : current.letterhead
  const next = coerceSettings({
    ...current,
    ...patch,
    office: nextOffice,
    letterhead: nextLetterhead,
  })
  db.insert(settings)
    .values({ key: 'app', value: next, updatedAt: new Date().toISOString() })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: next, updatedAt: new Date().toISOString() },
    })
    .run()
  return next
}

export function resetSettings(db: AppDatabase): AppSettings {
  // "Restaurar padrões" NÃO toca na raiz dos arquivos: assim como em
  // settings:set, a raiz só muda por files:setRoot (que valida o disco,
  // protege contra aninhamento, confere órfãos e reinicia o watcher).
  const current = getSettings(db)
  return saveSettings(db, { ...DEFAULT_SETTINGS, filesRoot: current.filesRoot })
}

export function countRows(db: AppDatabase): { clients: number; services: number } {
  const clientCount = db.select({ id: clients.id }).from(clients).all().length
  const serviceCount = db.select({ id: services.id }).from(services).all().length
  return { clients: clientCount, services: serviceCount }
}

export function archiveClientRecursively(db: AppDatabase, clientId: string): void {
  const now = new Date().toISOString()
  db.update(clients)
    .set({ status: 'archived', updatedAt: now })
    .where(eq(clients.id, clientId))
    .run()
}
