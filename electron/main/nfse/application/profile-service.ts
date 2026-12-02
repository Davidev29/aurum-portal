import type { AppDatabase } from '../../db/database'
import * as profilesRepo from '../../db/repositories/nfse-service-profiles'

export function listProfiles(db: AppDatabase, clientId: string) {
  return profilesRepo.listByClient(db, clientId)
}

export function createProfile(db: AppDatabase, input: profilesRepo.CreateProfileInput) {
  return profilesRepo.createProfile(db, input)
}

export function updateProfile(
  db: AppDatabase,
  id: string,
  input: { name?: string; slug?: string },
) {
  return profilesRepo.updateProfile(db, id, input)
}

export function deleteProfile(db: AppDatabase, id: string) {
  return profilesRepo.deleteProfile(db, id)
}

export function listVersions(db: AppDatabase, profileId: string) {
  return profilesRepo.listVersions(db, profileId)
}

export function createVersion(db: AppDatabase, input: profilesRepo.CreateVersionInput) {
  return profilesRepo.createVersion(db, input)
}

export function resolveVersionByCompetence(
  db: AppDatabase,
  profileId: string,
  competencia: string,
) {
  return profilesRepo.resolveVersionByCompetence(db, profileId, competencia)
}
