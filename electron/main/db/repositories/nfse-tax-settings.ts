import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { nfseTaxSettings, type NfseTaxSettingsRow } from '../schema'

export interface NfseTaxSettings {
  id: string
  clientId: string
  regimeTributario: string
  issAliquota: string | null
  simplesAnexo: string | null
  simplesFaixa: string | null
  simplesAliquota: string | null
  simplesParcelaDeducao: string | null
  simplesFatorR: string | null
  createdAt: string
  updatedAt: string
}

export interface NfseTaxSettingsInput {
  clientId: string
  regimeTributario?: string
  issAliquota?: string | null
  simplesAnexo?: string | null
  simplesFaixa?: string | null
  simplesAliquota?: string | null
  simplesParcelaDeducao?: string | null
  simplesFatorR?: string | null
}

function map(row: NfseTaxSettingsRow): NfseTaxSettings {
  return {
    id: row.id,
    clientId: row.clientId,
    regimeTributario: row.regimeTributario,
    issAliquota: row.issAliquota ?? null,
    simplesAnexo: row.simplesAnexo ?? null,
    simplesFaixa: row.simplesFaixa ?? null,
    simplesAliquota: row.simplesAliquota ?? null,
    simplesParcelaDeducao: row.simplesParcelaDeducao ?? null,
    simplesFatorR: row.simplesFatorR ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function getByClient(db: AppDatabase, clientId: string): NfseTaxSettings | null {
  if (!clientId) return null
  const row = db.select().from(nfseTaxSettings).where(eq(nfseTaxSettings.clientId, clientId)).get()
  return row ? map(row) : null
}

export function save(db: AppDatabase, input: NfseTaxSettingsInput): NfseTaxSettings {
  const now = new Date().toISOString()
  const current = getByClient(db, input.clientId)
  if (current) {
    const next: NfseTaxSettingsRow = {
      id: current.id,
      clientId: current.clientId,
      regimeTributario: input.regimeTributario ?? current.regimeTributario,
      issAliquota: input.issAliquota === undefined ? current.issAliquota : input.issAliquota,
      simplesAnexo: input.simplesAnexo === undefined ? current.simplesAnexo : input.simplesAnexo,
      simplesFaixa: input.simplesFaixa === undefined ? current.simplesFaixa : input.simplesFaixa,
      simplesAliquota:
        input.simplesAliquota === undefined ? current.simplesAliquota : input.simplesAliquota,
      simplesParcelaDeducao:
        input.simplesParcelaDeducao === undefined
          ? current.simplesParcelaDeducao
          : input.simplesParcelaDeducao,
      simplesFatorR:
        input.simplesFatorR === undefined ? current.simplesFatorR : input.simplesFatorR,
      createdAt: current.createdAt,
      updatedAt: now,
    }
    db.update(nfseTaxSettings).set(next).where(eq(nfseTaxSettings.id, current.id)).run()
    return map(next)
  }

  const row: NfseTaxSettingsRow = {
    id: randomUUID(),
    clientId: input.clientId,
    regimeTributario: input.regimeTributario ?? 'simples_nacional',
    issAliquota: input.issAliquota ?? null,
    simplesAnexo: input.simplesAnexo ?? null,
    simplesFaixa: input.simplesFaixa ?? null,
    simplesAliquota: input.simplesAliquota ?? null,
    simplesParcelaDeducao: input.simplesParcelaDeducao ?? null,
    simplesFatorR: input.simplesFatorR ?? null,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(nfseTaxSettings).values(row).run()
  return map(row)
}
