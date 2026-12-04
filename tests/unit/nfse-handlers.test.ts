import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

import { registerNfseHandlers } from '../../electron/main/nfse/handlers'
import { NFSE_VERSIONS } from '../../electron/main/nfse/infrastructure/dps-builder'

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
  // Simula validação Zod como o main faria (mínimo para testar aceite de schema).
  const schema = entry.schema as { parse?: (v: unknown) => unknown } | null
  const parsed = schema?.parse ? schema.parse(input) : input
  return entry.fn(parsed)
}

describe('nfse handlers - status e compat', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('nfse:status reflete estado real (não hardcoded simulado/homolog)', async () => {
    const { handlers } = makeDeps({
      nfseModuleEnabled: true,
      nfseRealTransportEnabled: false,
      nfseProductionEnabled: false,
    })
    const res = (await invoke(handlers, 'nfse:status', null)) as Record<string, unknown>

    expect(res.ok).toBe(true)
    expect(res.module).toBe('nfse')
    expect(res.enabled).toBe(true)
    expect(res.ambiente).toBe('homologacao')
    expect(res.ambienteDefault).toBe('homologacao')
    expect(res.realTransportEnabled).toBe(false)
    expect(res.productionEnabled).toBe(false)
    expect(res.simulatedTransport).toBe(true)
    expect(res.simulado).toBe(true)
    expect(res.leiaute).toBe(NFSE_VERSIONS.leiauteVersion)
    expect(res.versoes).toEqual(NFSE_VERSIONS)
  })

  it('nfse:status com transporte real habilitado não marca simulado em homolog', async () => {
    const { handlers } = makeDeps({
      nfseRealTransportEnabled: true,
      nfseProductionEnabled: false,
    })
    const res = (await invoke(handlers, 'nfse:status', null)) as Record<string, unknown>
    expect(res.realTransportEnabled).toBe(true)
    expect(res.simulatedTransport).toBe(false)
    expect(res.simulado).toBe(false)
    expect(res.ambienteDefault).toBe('homologacao')
  })

  it('nfse:status em produção sem transporte real é fail-closed (não simulado)', async () => {
    const { handlers } = makeDeps({
      nfseRealTransportEnabled: false,
      nfseProductionEnabled: true,
    })
    const res = (await invoke(handlers, 'nfse:status', null)) as Record<string, unknown>
    expect(res.productionEnabled).toBe(true)
    expect(res.ambienteDefault).toBe('producao')
    expect(res.ambiente).toBe('producao')
    expect(res.simulatedTransport).toBe(false)
    expect(res.simulado).toBe(false)
  })

  it('nfse:status em produção com transporte real habilitado', async () => {
    const { handlers } = makeDeps({
      nfseRealTransportEnabled: true,
      nfseProductionEnabled: true,
    })
    const res = (await invoke(handlers, 'nfse:status', null)) as Record<string, unknown>
    expect(res.productionEnabled).toBe(true)
    expect(res.realTransportEnabled).toBe(true)
    expect(res.simulatedTransport).toBe(false)
  })

  it('handlers auxiliares aceitam ambiente/certificateId opcionais (compat)', () => {
    const { handlers } = makeDeps()

    const cancelar = handlers.get('nfse:cancelar')?.schema as { parse: (v: unknown) => unknown }
    expect(() =>
      cancelar.parse({ chaveAcesso: '12345678901234567890', motivo: 'teste motivo' }),
    ).not.toThrow()
    expect(() =>
      cancelar.parse({
        chaveAcesso: '12345678901234567890',
        motivo: 'teste motivo',
        ambiente: 'homologacao',
        certificateId: 'cert-1',
      }),
    ).not.toThrow()

    const registrar = handlers.get('nfse:registrarEvento')?.schema as {
      parse: (v: unknown) => unknown
    }
    expect(() =>
      registrar.parse({ chaveAcesso: '12345678901234567890', tipo: '101101' }),
    ).not.toThrow()
    expect(() =>
      registrar.parse({
        chaveAcesso: '12345678901234567890',
        tipo: '101101',
        payload: {},
        ambiente: 'producao',
        certificateId: 'cert-1',
      }),
    ).not.toThrow()

    const consultar = handlers.get('nfse:consultarDps')?.schema as {
      parse: (v: unknown) => unknown
    }
    expect(() => consultar.parse({ dpsId: 'DPS1' })).not.toThrow()
    expect(() =>
      consultar.parse({ dpsId: 'DPS1', ambiente: 'homologacao', certificateId: 'cert-1' }),
    ).not.toThrow()

    const verificar = handlers.get('nfse:verificarStatus')?.schema as {
      parse: (v: unknown) => unknown
    }
    expect(() => verificar.parse({ chaveAcesso: '12345678901234567890' })).not.toThrow()
    expect(() =>
      verificar.parse({
        chaveAcesso: '12345678901234567890',
        ambiente: 'producao',
        certificateId: 'cert-1',
      }),
    ).not.toThrow()
  })

  it('nfse:reemitir schema aceita ambiente/certificateId opcionais', () => {
    const { handlers } = makeDeps()
    const schema = handlers.get('nfse:reemitir')?.schema as { parse: (v: unknown) => unknown }
    expect(() =>
      schema.parse({ noteId: 'n1', motivo: 'erro_emissao', xMotivo: 'motivo valido' }),
    ).not.toThrow()
    expect(() =>
      schema.parse({
        noteId: 'n1',
        motivo: 'erro_emissao',
        xMotivo: 'motivo valido',
        ambiente: 'homologacao',
        certificateId: 'cert-1',
      }),
    ).not.toThrow()
  })
})
