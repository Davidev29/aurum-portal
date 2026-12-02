import { eq, and } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseDpsSequences, type NfseDpsSequenceRow } from '../schema'

export interface AllocateInput {
  clientId: string
  serie: string
  ambiente: string
  leiaute: string
}

export interface AllocatedNumber {
  serie: string
  number: number
  ambiente: string
  leiaute: string
}

export function allocateNext(db: AppDatabase, input: AllocateInput): AllocatedNumber {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.serie) throw new AppError('VALIDATION', 'serie obrigatoria')
  if (!input.ambiente) throw new AppError('VALIDATION', 'ambiente obrigatorio')
  if (!input.leiaute) throw new AppError('VALIDATION', 'leiaute obrigatorio')

  const now = new Date().toISOString()
  // transactional increment
  const tx = db.transaction((txDb: AppDatabase) => {
    const row = txDb
      .select()
      .from(nfseDpsSequences)
      .where(
        and(
          eq(nfseDpsSequences.clientId, input.clientId),
          eq(nfseDpsSequences.serie, input.serie),
          eq(nfseDpsSequences.ambiente, input.ambiente),
          eq(nfseDpsSequences.leiaute, input.leiaute),
        ),
      )
      .get()

    if (!row) {
      const newRow: NfseDpsSequenceRow = {
        id: randomUUID(),
        clientId: input.clientId,
        serie: input.serie,
        ambiente: input.ambiente,
        leiaute: input.leiaute,
        nextNumber: 2,
        updatedAt: now,
      }
      txDb.insert(nfseDpsSequences).values(newRow).run()
      return { allocated: 1, ...input }
    }
    const allocated = row.nextNumber
    txDb
      .update(nfseDpsSequences)
      .set({ nextNumber: allocated + 1, updatedAt: now })
      .where(eq(nfseDpsSequences.id, row.id))
      .run()
    return { allocated, ...input }
  })

  const result = tx as unknown as {
    allocated: number
    clientId: string
    serie: string
    ambiente: string
    leiaute: string
  }
  return {
    serie: result.serie,
    number: result.allocated,
    ambiente: result.ambiente,
    leiaute: result.leiaute,
  }
}
