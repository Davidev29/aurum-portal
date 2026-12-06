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

describe('nfse handlers - validação Zod e assertEnabled', () => {
  beforeEach(() => vi.clearAllMocks())

  it('módulo desabilitado lança UNAVAILABLE em taxSettings.get', async () => {
    const { handlers } = makeDeps({ nfseModuleEnabled: false })
    await expect(invoke(handlers, 'nfse:taxSettings:get', { clientId: 'c1' })).rejects.toThrow()
  })

  it('nfse:taxSettings:save rejeita payload sem clientId', async () => {
    const { handlers } = makeDeps()
    await expect(invoke(handlers, 'nfse:taxSettings:save', {})).rejects.toThrow()
  })

  it('nfse:coletas:buscar rejeita clientId vazio', async () => {
    const { handlers } = makeDeps()
    await expect(invoke(handlers, 'nfse:coletas:buscar', { clientId: '' })).rejects.toThrow()
  })

  it('nfse:coletas:buscar canal registrado', async () => {
    const { handlers } = makeDeps()
    expect(handlers.has('nfse:coletas:buscar')).toBe(true)
  })

  it('nfse:cancelar rejeita chave curta', async () => {
    const { handlers } = makeDeps()
    await expect(
      invoke(handlers, 'nfse:cancelar', { chaveAcesso: 'x', motivo: 'erro' }),
    ).rejects.toThrow()
  })

  it('nfse:verificarStatus exige chave com >= 20 chars', async () => {
    const { handlers } = makeDeps()
    await expect(invoke(handlers, 'nfse:verificarStatus', { chave: 'curta' })).rejects.toThrow()
  })

  it('nfse:profiles:createVersion rejeita payloadJson inválido', async () => {
    const { handlers } = makeDeps()
    await expect(
      invoke(handlers, 'nfse:profiles:createVersion', {
        profileId: 'p1',
        validFrom: '2026-01-01',
        payloadJson: 'not-object',
      }),
    ).rejects.toThrow()
  })

  it('nfse:clientsEnabled rejeita sem clientId', async () => {
    const { handlers } = makeDeps()
    await expect(invoke(handlers, 'nfse:clientsEnabled', { enabled: true })).rejects.toThrow()
  })

  it('todos os canais principais estão registrados', async () => {
    const { handlers } = makeDeps()
    const expected = [
      'nfse:status',
      'nfse:emitir',
      'nfse:preview',
      'nfse:reemitir',
      'nfse:cancelar',
      'nfse:verificarStatus',
      'nfse:taxSettings:get',
      'nfse:taxSettings:save',
      'nfse:coletas:list',
      'nfse:coletas:buscar',
      'nfse:coletas:import',
      'nfse:tomadores:list',
      'nfse:profiles:list',
      'nfse:clientsEnabled',
      'nfse:catalogos',
      'nfse:diagnostico:get',
      'nfse:paramMunicipal:get',
      'nfse:paramMunicipal:consultar',
    ]
    for (const ch of expected) {
      expect(handlers.has(ch), `canal ausente: ${ch}`).toBe(true)
    }
  })
})
