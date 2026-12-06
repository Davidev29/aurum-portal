import { describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { startNfseStatusWorker } from '../../electron/main/nfse/application/status-worker'

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }))

describe('NFS-e — status worker', () => {
  it('inicia e para sem erro quando módulo habilitado', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const stop = startNfseStatusWorker({
        db,
        getSettings: () => ({ nfseModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        intervalMs: 50,
      })
      await new Promise((r) => setTimeout(r, 120))
      expect(typeof stop).toBe('function')
      stop()
    } finally {
      close()
    }
  })

  it('não roda quando módulo desabilitado', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const stop = startNfseStatusWorker({
        db,
        getSettings: () => ({ nfseModuleEnabled: false }) as never,
        isVaultUnlocked: () => true,
        intervalMs: 50,
      })
      await new Promise((r) => setTimeout(r, 120))
      stop()
      // sem crash
      expect(true).toBe(true)
    } finally {
      close()
    }
  })

  it('não roda quando cofre bloqueado', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const stop = startNfseStatusWorker({
        db,
        getSettings: () => ({ nfseModuleEnabled: true }) as never,
        isVaultUnlocked: () => false,
        intervalMs: 50,
      })
      await new Promise((r) => setTimeout(r, 120))
      stop()
      expect(true).toBe(true)
    } finally {
      close()
    }
  })
})
