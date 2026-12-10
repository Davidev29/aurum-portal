import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { seedBuiltins } from '../../electron/main/db/seed'
import { services } from '../../electron/main/db/schema'

const DTE_ID = 'builtin-dte-sefaz-ce'
const LEGACY_WEBPKI_ROUTE = 'https://portal-dte.sefaz.ce.gov.br/#/certificado'
const GOVBR_ROOT = 'https://portal-dte.sefaz.ce.gov.br/'

describe('seed nativo — URL base do DT-e', () => {
  it('cura a rota legada #/certificado (Web PKI) para a raiz com o CTA gov.br', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      seedBuiltins(db)
      // Simula uma instalação criada antes da correção.
      db.update(services).set({ baseUrl: LEGACY_WEBPKI_ROUTE }).where(eq(services.id, DTE_ID)).run()

      seedBuiltins(db)

      const row = db.select().from(services).where(eq(services.id, DTE_ID)).get()
      expect(row?.baseUrl).toBe(GOVBR_ROOT)
    } finally {
      close()
    }
  })

  it('não sobrescreve uma URL personalizada pelo operador', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      seedBuiltins(db)
      const custom = 'https://portal-dte.sefaz.ce.gov.br/#/minha-rota'
      db.update(services).set({ baseUrl: custom }).where(eq(services.id, DTE_ID)).run()

      seedBuiltins(db)

      const row = db.select().from(services).where(eq(services.id, DTE_ID)).get()
      expect(row?.baseUrl).toBe(custom)
    } finally {
      close()
    }
  })
})
