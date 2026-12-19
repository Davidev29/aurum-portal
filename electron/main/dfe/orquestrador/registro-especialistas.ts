import type { Especialista, EspecialistaId } from './tipos'

/** Registro fechado de especialistas: id desconhecido nunca vira exceção. */
export function criarRegistro(
  especialistas: Especialista[],
): (id: EspecialistaId) => Especialista | null {
  const mapa = new Map<EspecialistaId, Especialista>()
  for (const especialista of especialistas) {
    if (mapa.has(especialista.id)) {
      throw new Error(`especialista duplicado: ${especialista.id}`)
    }
    mapa.set(especialista.id, especialista)
  }
  return (id) => mapa.get(id) ?? null
}
