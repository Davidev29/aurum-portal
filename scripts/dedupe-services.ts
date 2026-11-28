/**
 * Manutenção pontual: consolida serviços personalizados que duplicam portais
 * nativos (mesma URL canônica), preservando credenciais, sessões e a receita
 * gravada de senha. O mesmo código roda automaticamente no boot do app.
 */
import path from 'node:path'
import { createDatabase } from '../electron/main/db/database'
import { dedupeBuiltinServices } from '../electron/main/db/dedupe-services'
import { appendAuditEvent } from '../electron/main/db/repositories/audit'

const baseDir = process.env.APPDATA ?? path.join(process.env.USERPROFILE ?? '.', '.config')
const filename = path.join(baseDir, 'aurumbit-portal', 'aurumbit-portal.db')
const backup = `${filename}.bak-dedupe-${Date.now()}`

const context = createDatabase(filename)
try {
  context.sqlite.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`)
  console.log('backup:', backup)

  const result = dedupeBuiltinServices(context.db)
  if (result.removed.length > 0) {
    appendAuditEvent(context.db, {
      type: 'service.deleted',
      entity: 'service',
      entityId: null,
      metadata: {
        scope: 'duplicate-portals-removed',
        removed: result.removed.map((item) => `${item.duplicateSlug} -> ${item.canonicalName}`),
        canonical: result.removed[0]?.canonicalId ?? null,
        credentials: result.migratedCredentials,
        sessions: result.migratedSessions,
        passwordRecipes: result.preservedPasswordRecipe,
      },
    })
  }
  console.log(JSON.stringify(result, null, 2))
} finally {
  context.close()
}
