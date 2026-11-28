import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { seedBuiltins } from '../../electron/main/db/seed'
import {
  canonicalServiceKey,
  dedupeBuiltinServices,
  planServiceDedupe,
} from '../../electron/main/db/dedupe-services'
import {
  auditEvents,
  clients,
  credentials,
  recipes,
  services,
  sessions,
} from '../../electron/main/db/schema'
import { BUILTIN_SERVICES } from '../../shared/builtins'
import type { RecipeDefinition } from '../../shared/recipe'

const SIMPLES = BUILTIN_SERVICES.find((seed) => seed.slug === 'simples-nacional')!
const now = () => new Date().toISOString()

type DB = ReturnType<typeof createDatabase>['db']

function insertCustom(db: DB, id: string, slug: string, baseUrl: string): void {
  db.insert(services)
    .values({
      id,
      slug,
      name: `Portal ${slug}`,
      category: 'Outros',
      baseUrl,
      allowedDomains: ['www8.receita.fazenda.gov.br', '*.receita.fazenda.gov.br'],
      authMethods: ['password'],
      defaultAuth: 'password',
      notes: null,
      isBuiltin: false,
      enabled: true,
      favorite: false,
      sortOrder: 999,
      createdAt: now(),
      updatedAt: now(),
    })
    .run()
}

function insertRecipe(db: DB, serviceId: string, definition: RecipeDefinition): void {
  db.insert(recipes)
    .values({
      id: `recipe-${serviceId}`,
      serviceId,
      version: 1,
      definition,
      autoSubmit: true,
      status: 'broken',
      lastVerifiedAt: null,
      createdAt: now(),
      updatedAt: now(),
    })
    .run()
}

describe('deduplicação de portais', () => {
  it('chave canônica ignora www, barra final, hash e parâmetros efêmeros', () => {
    expect(
      canonicalServiceKey(
        'https://WWW8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx?grp=t&area=1#x',
      ),
    ).toBe(canonicalServiceKey(SIMPLES.baseUrl))
    expect(canonicalServiceKey('https://sso.acesso.gov.br/login?state=abc&client_id=fgts')).toBe(
      canonicalServiceKey('https://sso.acesso.gov.br/login?state=xyz&client_id=fgts'),
    )
    expect(canonicalServiceKey('https://sso.acesso.gov.br/login?client_id=fgts')).not.toBe(
      canonicalServiceKey('https://sso.acesso.gov.br/login?client_id=outro'),
    )
  })

  it('remove duplicatas do nativo preservando credencial, sessão e receita gravada', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      seedBuiltins(db)
      const clientId = 'cliente-teste'
      db.insert(clients)
        .values({
          id: clientId,
          type: 'PJ',
          name: 'Empresa Teste',
          document: '33853823000119',
          email: null,
          phone: null,
          notes: null,
          honorariosCents: null,
          tags: [],
          status: 'active',
          consentAt: null,
          createdAt: now(),
          updatedAt: now(),
        })
        .run()

      const dup1 = 'custom-simples-1'
      const dup2 = 'custom-simples-2'
      insertCustom(db, dup1, 'portal-do-simples-nacional', SIMPLES.baseUrl)
      insertCustom(
        db,
        dup2,
        'portal-do-simples-nacional-2',
        'https://www8.receita.fazenda.gov.br/SimplesNacional/Servicos/Grupo.aspx/?grp=t&area=1',
      )

      db.insert(credentials)
        .values({
          id: 'cred-teste',
          clientId,
          serviceId: dup2,
          label: 'Simples Nacional',
          username: '33853823000119',
          usernameType: 'cnpj',
          passwordEnc: 'x',
          passwordFingerprint: 'y',
          notes: null,
          fields: null,
          isDefault: true,
          lastUsedAt: null,
          passwordChangedAt: null,
          createdAt: now(),
          updatedAt: now(),
        })
        .run()
      db.insert(sessions)
        .values({
          id: 'sess-teste',
          clientId,
          certificateId: null,
          serviceId: dup1,
          credentialId: 'cred-teste',
          authMethod: 'password',
          partition: 'persist:test',
          status: 'closed',
          openedAt: now(),
          closedAt: now(),
          lastError: null,
        })
        .run()

      const recordedSteps: RecipeDefinition['steps'] = [
        { action: 'fill', selectors: ['#cpf'], value: '{{credential.username}}' },
        { action: 'click', selectors: ['#entrar'] },
      ]
      const recorded: RecipeDefinition = {
        version: 1,
        service: 'portal-do-simples-nacional',
        auth: 'password',
        steps: recordedSteps,
        postLogin: { selectors: ['text=Sair'], timeoutMs: 10_000 },
        autoSubmit: true,
        onFailure: 'manual',
        origin: 'recorded',
      }
      insertRecipe(db, dup2, recorded)
      db.insert(auditEvents)
        .values({
          id: 'audit-teste',
          type: 'recipe.recorded',
          entity: 'recipe',
          entityId: `recipe-${dup2}`,
          metadata: { serviceId: dup2, slug: 'portal-do-simples-nacional-2' },
          createdAt: now(),
        })
        .run()

      expect(planServiceDedupe(db)).toHaveLength(2)
      const result = dedupeBuiltinServices(db)
      expect(result.removed).toHaveLength(2)
      expect(result.migratedCredentials).toBe(1)
      expect(result.migratedSessions).toBe(1)
      expect(result.preservedPasswordRecipe).toBe(1)

      const remaining = db.select().from(services).all()
      expect(remaining.filter((row) => row.isBuiltin)).toHaveLength(BUILTIN_SERVICES.length)
      expect(remaining.some((row) => row.id === dup1 || row.id === dup2)).toBe(false)

      expect(db.select().from(credentials).all()[0]?.serviceId).toBe(SIMPLES.id)
      expect(db.select().from(sessions).all()[0]?.serviceId).toBe(SIMPLES.id)
      const canonicalRecipe = db
        .select()
        .from(recipes)
        .where(eq(recipes.serviceId, SIMPLES.id))
        .get()
      expect(canonicalRecipe?.definition.passwordSteps).toEqual(recordedSteps)
      expect(canonicalRecipe?.definition.seedRevision).toBe(2)
      expect(db.select().from(recipes).where(eq(recipes.serviceId, dup2)).all()).toHaveLength(0)
      // Histórico append-only: o evento antigo permanece com o ID original.
      const audit = db.select().from(auditEvents).all()[0]
      expect(audit?.metadata).toMatchObject({ serviceId: dup2 })

      // Idempotente: nada mais a remover na segunda execução.
      expect(dedupeBuiltinServices(db).removed).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('não toca um serviço personalizado legítimo (URL distinta)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      seedBuiltins(db)
      insertCustom(
        db,
        'iss-custom',
        'iss-fortaleza',
        'https://iss.fortaleza.ce.gov.br/grpfor/login.seam',
      )
      expect(planServiceDedupe(db)).toHaveLength(0)
      expect(dedupeBuiltinServices(db).removed).toHaveLength(0)
      expect(db.select().from(services).where(eq(services.id, 'iss-custom')).all()).toHaveLength(1)
    } finally {
      close()
    }
  })
})
