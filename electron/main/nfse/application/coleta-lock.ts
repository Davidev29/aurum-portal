import { AppError } from '../../errors'

/**
 * Lock em memória da coleta NFS-e.
 *
 * O Worker DF-e e o gatilho manual rodam no MESMO processo main, então um
 * conjunto em memória basta para garantir uma única consulta ao ADN por
 * (empresa, ambiente). Sem isso, o sweep e o botão "Buscar agora" poderiam
 * consultar o mesmo cursor em paralelo, duplicar documentos ou abrir lacuna
 * no NSU.
 */
const emAndamento = new Set<string>()

export function coletaKey(clientId: string, ambiente: string): string {
  return `${clientId}:${ambiente}`
}

export function isColetaEmAndamento(key: string): boolean {
  return emAndamento.has(key)
}

export function tryAcquireColeta(key: string): boolean {
  if (emAndamento.has(key)) return false
  emAndamento.add(key)
  return true
}

export function releaseColeta(key: string): void {
  emAndamento.delete(key)
}

/** Executa com lock; chamada concorrente falha com CONFLICT (nunca duplica). */
export async function withColeta<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (!tryAcquireColeta(key)) {
    throw new AppError('CONFLICT', 'Coleta NFS-e já em andamento para esta empresa.')
  }
  try {
    return await fn()
  } finally {
    releaseColeta(key)
  }
}
