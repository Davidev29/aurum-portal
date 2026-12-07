import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db/database'
import { dfeSyncLogs } from '../../db/schema'

export interface DfeSyncLogInput {
  companyId: string
  /** Serviço de distribuição ('nfe' legado, 'cte', 'mdfe'). Default 'nfe'. */
  service?: string
  ultNsuInicio?: string | null
  ultNsuFim?: string | null
  qtdDocumentos?: number
  qtdEventos?: number
  cstat?: string | null
  erro?: string | null
  duracaoMs?: number | null
}

export function create(db: AppDatabase, input: DfeSyncLogInput): void {
  db.insert(dfeSyncLogs)
    .values({
      id: randomUUID(),
      companyId: input.companyId,
      service: input.service ?? 'nfe',
      ultNsuInicio: input.ultNsuInicio ?? null,
      ultNsuFim: input.ultNsuFim ?? null,
      qtdDocumentos: input.qtdDocumentos ?? 0,
      qtdEventos: input.qtdEventos ?? 0,
      cstat: input.cstat ?? null,
      erro: input.erro ?? null,
      duracaoMs: input.duracaoMs ?? null,
      createdAt: new Date().toISOString(),
    })
    .run()
}
