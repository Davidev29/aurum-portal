import type { AppDatabase } from '../../db/database'
import * as tomadoresRepo from '../../db/repositories/nfse-tomadores'

export function listTomadores(db: AppDatabase, clientId: string) {
  return tomadoresRepo.listByClient(db, clientId)
}

export function createTomador(db: AppDatabase, input: tomadoresRepo.NfseTomadorInput) {
  return tomadoresRepo.create(db, input)
}

export function updateTomador(
  db: AppDatabase,
  id: string,
  input: Partial<tomadoresRepo.NfseTomadorInput>,
) {
  return tomadoresRepo.update(db, id, input)
}

export function deleteTomador(db: AppDatabase, id: string) {
  return tomadoresRepo.remove(db, id)
}
