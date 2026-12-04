import { eq, desc } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import {
  nfseServiceProfiles,
  nfseServiceProfileVersions,
  type NfseServiceProfileRow,
  type NfseServiceProfileVersionRow,
} from '../schema'

export interface NfseServiceProfile {
  id: string
  clientId: string
  slug: string
  name: string
  createdAt: string
  updatedAt: string
}

export interface NfseServiceProfileVersion {
  id: string
  profileId: string
  version: number
  validFrom: string
  validTo: string | null
  payloadJson: Record<string, unknown> | null
  createdAt: string
}

export interface CreateProfileInput {
  clientId: string
  slug: string
  name: string
}

export interface CreateVersionInput {
  profileId: string
  version?: number
  validFrom: string
  validTo?: string | null
  payloadJson?: Record<string, unknown> | null
}

function mapProfile(row: NfseServiceProfileRow): NfseServiceProfile {
  return {
    id: row.id,
    clientId: row.clientId,
    slug: row.slug,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapVersion(row: NfseServiceProfileVersionRow): NfseServiceProfileVersion {
  return {
    id: row.id,
    profileId: row.profileId,
    version: row.version,
    validFrom: row.validFrom,
    validTo: row.validTo ?? null,
    payloadJson: (row.payloadJson as Record<string, unknown> | null) ?? null,
    createdAt: row.createdAt,
  }
}

export function listByClient(db: AppDatabase, clientId: string): NfseServiceProfile[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseServiceProfiles)
    .where(eq(nfseServiceProfiles.clientId, clientId))
    .all()
    .map(mapProfile)
}

export function getProfile(db: AppDatabase, id: string): NfseServiceProfile | null {
  const row = db.select().from(nfseServiceProfiles).where(eq(nfseServiceProfiles.id, id)).get()
  return row ? mapProfile(row) : null
}

export function createProfile(db: AppDatabase, input: CreateProfileInput): NfseServiceProfile {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.slug) throw new AppError('VALIDATION', 'slug obrigatorio')
  if (!input.name) throw new AppError('VALIDATION', 'name obrigatorio')
  const now = new Date().toISOString()
  const row: NfseServiceProfileRow = {
    id: randomUUID(),
    clientId: input.clientId,
    slug: input.slug.trim(),
    name: input.name.trim(),
    createdAt: now,
    updatedAt: now,
  }
  try {
    db.insert(nfseServiceProfiles).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Perfil ja cadastrado para este cliente/slug')
    }
    throw error
  }
  return mapProfile(row)
}

export function updateProfile(
  db: AppDatabase,
  id: string,
  input: { name?: string; slug?: string },
): NfseServiceProfile {
  const current = db.select().from(nfseServiceProfiles).where(eq(nfseServiceProfiles.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Perfil nao encontrado')
  const now = new Date().toISOString()
  const next: NfseServiceProfileRow = {
    ...current,
    name: input.name ? input.name.trim() : current.name,
    slug: input.slug ? input.slug.trim() : current.slug,
    updatedAt: now,
  }
  try {
    db.update(nfseServiceProfiles).set(next).where(eq(nfseServiceProfiles.id, id)).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Perfil ja cadastrado para este cliente/slug')
    }
    throw error
  }
  return mapProfile(next)
}

export function deleteProfile(db: AppDatabase, id: string): { deleted: true } {
  const current = db.select().from(nfseServiceProfiles).where(eq(nfseServiceProfiles.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Perfil nao encontrado')
  db.delete(nfseServiceProfileVersions).where(eq(nfseServiceProfileVersions.profileId, id)).run()
  db.delete(nfseServiceProfiles).where(eq(nfseServiceProfiles.id, id)).run()
  return { deleted: true }
}

export function listVersions(db: AppDatabase, profileId: string): NfseServiceProfileVersion[] {
  if (!profileId) throw new AppError('VALIDATION', 'profileId obrigatorio')
  return db
    .select()
    .from(nfseServiceProfileVersions)
    .where(eq(nfseServiceProfileVersions.profileId, profileId))
    .orderBy(desc(nfseServiceProfileVersions.version))
    .all()
    .map(mapVersion)
}

export function createVersion(
  db: AppDatabase,
  input: CreateVersionInput,
): NfseServiceProfileVersion {
  if (!input.profileId) throw new AppError('VALIDATION', 'profileId obrigatorio')
  if (!input.validFrom) throw new AppError('VALIDATION', 'validFrom obrigatorio')
  const profile = db
    .select()
    .from(nfseServiceProfiles)
    .where(eq(nfseServiceProfiles.id, input.profileId))
    .get()
  if (!profile) throw new AppError('NOT_FOUND', 'Perfil nao encontrado')
  const versions = listVersions(db, input.profileId)
  const version = input.version ?? (versions.length ? versions[0]!.version + 1 : 1)
  const row: NfseServiceProfileVersionRow = {
    id: randomUUID(),
    profileId: input.profileId,
    version,
    validFrom: input.validFrom,
    validTo: input.validTo ?? null,
    payloadJson: input.payloadJson ?? null,
    createdAt: new Date().toISOString(),
  }
  try {
    db.insert(nfseServiceProfileVersions).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Versao ja existe para este perfil')
    }
    throw error
  }
  return mapVersion(row)
}

export function resolveVersionByCompetence(
  db: AppDatabase,
  profileId: string,
  competencia: string,
): NfseServiceProfileVersion | null {
  const versions = listVersions(db, profileId)
  // valid_from <= competencia <= valid_to (or valid_to null)
  const comp = competencia.slice(0, 7)
  const matches = versions.filter((v) => {
    const from = String(v.validFrom ?? '').slice(0, 7)
    const to = v.validTo ? String(v.validTo).slice(0, 7) : null
    if (from && comp < from) return false
    if (to && comp > to) return false
    return true
  })
  if (matches.length === 0) return null
  // most recent validFrom / highest version
  matches.sort((a, b) =>
    a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : b.version - a.version,
  )
  return matches[0] ?? null
}
