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

export interface SequenciaPortalInput extends AllocateInput {
  nsu: string
  ultimoNumeroPortal: number
}

/**
 * Alinha a sequência local com a numeração oficial do portal nacional.
 * Nunca retrocede: se o portal estiver atrás do local, preserva o local.
 */
export function sincronizarComPortal(
  db: AppDatabase,
  input: SequenciaPortalInput,
): { local: number; portal: number; alinhado: number } {
  const now = new Date().toISOString()
  const row = db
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
    db.insert(nfseDpsSequences)
      .values({
        id: randomUUID(),
        clientId: input.clientId,
        serie: input.serie,
        ambiente: input.ambiente,
        leiaute: input.leiaute,
        nextNumber: input.ultimoNumeroPortal + 1,
        nsu: input.nsu,
        ultimoNumeroPortal: input.ultimoNumeroPortal,
        sincronizadoEm: now,
        updatedAt: now,
      } as NfseDpsSequenceRow)
      .run()
    return {
      local: 0,
      portal: input.ultimoNumeroPortal,
      alinhado: input.ultimoNumeroPortal + 1,
    }
  }
  const alinhado = Math.max(row.nextNumber, input.ultimoNumeroPortal + 1)
  db.update(nfseDpsSequences)
    .set({
      nextNumber: alinhado,
      nsu: input.nsu,
      ultimoNumeroPortal: input.ultimoNumeroPortal,
      sincronizadoEm: now,
      updatedAt: now,
    })
    .where(eq(nfseDpsSequences.id, row.id))
    .run()
  return { local: row.nextNumber, portal: input.ultimoNumeroPortal, alinhado }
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
        nsu: null,
        ultimoNumeroPortal: null,
        sincronizadoEm: null,
        updatedAt: now,
      }
      txDb.insert(nfseDpsSequences).values(newRow).run()
      return { allocated: 1, ...input }
    }
    const allocated = Math.max(row.nextNumber, (row.ultimoNumeroPortal ?? 0) + 1)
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
