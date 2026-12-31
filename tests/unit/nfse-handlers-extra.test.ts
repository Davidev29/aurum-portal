import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

import { registerNfseHandlers } from '../../electron/main/nfse/handlers'

type Handler = (input: unknown, event?: unknown) => Promise<unknown>

function makeDeps(settings: Record<string, unknown> = {}) {
  const handlers = new Map<string, { schema: unknown; fn: Handler }>()
  const deps = {
    handle: (channel: string, schema: unknown, fn: Handler) => {
      handlers.set(channel, { schema, fn })
    },
    db: {} as never,
    getSettings: () =>
      ({
        nfseModuleEnabled: true,
        nfseRealTransportEnabled: false,
        nfseProductionEnabled: false,
        ...settings,
      }) as never,
    isVaultUnlocked: () => true,
    audit: vi.fn(),
  }
  registerNfseHandlers(deps as never)
  return { handlers, deps }
}

async function invoke(
  handlers: Map<string, { schema: unknown; fn: Handler }>,
  channel: string,
  input: unknown,
) {
  const entry = handlers.get(channel)
  if (!entry) throw new Error(`handler not registered: ${channel}`)
  const schema = entry.schema as { parse?: (v: unknown) => unknown } | null
  const parsed = schema?.parse ? schema.parse(input) : input
  return entry.fn(parsed)
}

describe('nfse handlers - superfície somente coleta', () => {
  beforeEach(() => vi.clearAllMocks())

  it('nfse:coletas:buscar rejeita clientId vazio', async () => {
    const { handlers } = makeDeps()
    await expect(invoke(handlers, 'nfse:coletas:buscar', { clientId: '' })).rejects.toThrow()
  })

  it('registra os canais mantidos (coleta, saúde, status e dados tributários)', () => {
    const { handlers } = makeDeps()
    const expected = [
      'nfse:status',
      'nfse:coletas:list',
      'nfse:coletas:buscar',
      'nfse:coletas:import',
      'nfse:coletas:get',
      'nfse:coletas:remove',
      'nfse:coletas:regenerarPdf',
      'nfse:coletas:recuperarArquivos',
      'nfse:coletas:health',
    ]
    for (const ch of expected) {
      expect(handlers.has(ch), `canal ausente: ${ch}`).toBe(true)
    }
  })

  it('não registra mais canais de emissão', () => {
    const { handlers } = makeDeps()
    const removed = [
      'nfse:emitir',
      'nfse:preview',
      'nfse:reemitir',
      'nfse:cancelar',
      'nfse:verificarStatus',
      'nfse:tomadores:list',
      'nfse:profiles:list',
      'nfse:clientsEnabled',
      'nfse:catalogos',
      'nfse:diagnostico:get',
      'nfse:paramMunicipal:get',
      'nfse:window:open',
      'nfse:taxSettings:get',
      'nfse:taxSettings:save',
    ]
    for (const ch of removed) {
      expect(handlers.has(ch), `canal ainda registrado: ${ch}`).toBe(false)
    }
  })
})
