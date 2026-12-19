import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  consumirPortal,
  LIMITE_SVRS_POR_HORA,
  portalBloqueadoAte,
  registrarBloqueioPortal,
} from '../../electron/main/dfe/repositories/dfe-portal-consumo'

describe('orçamento durável do Portal SVRS (por IP)', () => {
  it('permite o limite por janela e recusa a próxima', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      for (let i = 0; i < LIMITE_SVRS_POR_HORA; i++) {
        expect(consumirPortal(db, agora).permitido).toBe(true)
      }
      expect(consumirPortal(db, agora).permitido).toBe(false)
      // Janela seguinte libera.
      expect(consumirPortal(db, agora + 61 * 60_000).permitido).toBe(true)
    } finally {
      close()
    }
  })

  it('bloqueio sobrevive e escala em vez de reiniciar em 1h', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      const primeiro = registrarBloqueioPortal(db, agora, 60 * 60_000, 'múltiplas consultas')
      expect(portalBloqueadoAte(db, agora)).toBe(primeiro)
      expect(consumirPortal(db, agora).permitido).toBe(false)

      // Nova recusa durante o bloqueio: dobra a partir do fim atual.
      const segundo = registrarBloqueioPortal(
        db,
        agora + 10 * 60_000,
        60 * 60_000,
        'múltiplas consultas',
      )
      expect(Date.parse(segundo)).toBeGreaterThan(Date.parse(primeiro))

      // Após o bloqueio expirar, o serviço volta.
      expect(portalBloqueadoAte(db, Date.parse(segundo) + 1)).toBeNull()
      expect(consumirPortal(db, Date.parse(segundo) + 1).permitido).toBe(true)
    } finally {
      close()
    }
  })
})
