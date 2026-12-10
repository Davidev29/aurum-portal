import { beforeEach, describe, expect, it } from 'vitest'
import { useDfeSyncStore } from '../../src/lib/dfe-sync-store'
import type { DfeCnpjSyncTrackerItem } from '../../src/lib/dfe-sync-store'

function tracker(id: string, cnpj: string, state: DfeCnpjSyncTrackerItem['state']) {
  return {
    companyId: id,
    companyName: `Empresa ${id}`,
    cnpj,
    state,
    qtdDocumentos: 0,
    qtdEventos: 0,
  } satisfies DfeCnpjSyncTrackerItem
}

describe('store do pipeline de sincronização (painel no Bot)', () => {
  beforeEach(() => {
    useDfeSyncStore.getState().dismiss()
  })

  it('begin abre o painel e applyProgress avança o CNPJ corrente', () => {
    const store = useDfeSyncStore.getState()
    store.begin(
      [tracker('a', '11222333000181', 'consulting'), tracker('b', '12345678000195', 'waiting')],
      {
        totalCompanies: 2,
        processedCompanies: 0,
        totalLocated: 0,
        totalSaved: 0,
      },
    )
    expect(useDfeSyncStore.getState().visible).toBe(true)
    expect(useDfeSyncStore.getState().running).toBe(true)

    useDfeSyncStore.getState().applyProgress({
      stage: 'saving',
      companyId: 'a',
      cnpj: '11222333000181',
      locatedCount: 3,
      savedCount: 2,
      totalCompanies: 2,
      currentCompanyIndex: 1,
      message: 'Gravando XMLs',
    })
    const afterA = useDfeSyncStore.getState()
    expect(afterA.items[0]?.state).toBe('saving')
    expect(afterA.items[0]?.qtdDocumentos).toBe(2)
    expect(afterA.totals.totalSaved).toBe(2)
    expect(afterA.message).toBe('Gravando XMLs')

    useDfeSyncStore.getState().applyProgress({
      stage: 'fetching',
      companyId: 'b',
      cnpj: '12345678000195',
      totalCompanies: 2,
      currentCompanyIndex: 2,
    })
    const afterB = useDfeSyncStore.getState()
    // Ao avançar para a próxima empresa, a anterior em saving vira concluída.
    expect(afterB.items[0]?.state).toBe('completed')
    expect(afterB.items[1]?.state).toBe('consulting')
    expect(afterB.items).toHaveLength(2)
  })

  it('evento duplicado do mesmo CNPJ atualiza em vez de duplicar', () => {
    useDfeSyncStore.getState().begin([tracker('a', '11222333000181', 'consulting')], {
      totalCompanies: 1,
      processedCompanies: 0,
      totalLocated: 0,
      totalSaved: 0,
    })
    const ev = {
      stage: 'saving',
      companyId: 'a',
      cnpj: '11222333000181',
      savedCount: 1,
      message: 'Gravando',
    }
    useDfeSyncStore.getState().applyProgress(ev)
    useDfeSyncStore.getState().applyProgress(ev)
    expect(useDfeSyncStore.getState().items).toHaveLength(1)
  })

  it('finish encerra a execução mantendo o painel, e dismiss o recolhe', () => {
    useDfeSyncStore.getState().begin([tracker('a', '11222333000181', 'consulting')], {
      totalCompanies: 1,
      processedCompanies: 0,
      totalLocated: 0,
      totalSaved: 0,
    })
    useDfeSyncStore.getState().finish({
      items: [tracker('a', '11222333000181', 'completed')],
      totals: { processedCompanies: 1, totalSaved: 4 },
    })
    const done = useDfeSyncStore.getState()
    expect(done.running).toBe(false)
    expect(done.visible).toBe(true)
    expect(done.items[0]?.state).toBe('completed')
    expect(done.totals.totalSaved).toBe(4)

    useDfeSyncStore.getState().dismiss()
    expect(useDfeSyncStore.getState().visible).toBe(false)
  })

  it('fail marca as empresas em andamento como erro com a mensagem', () => {
    useDfeSyncStore.getState().begin([tracker('a', '11222333000181', 'consulting')], {
      totalCompanies: 1,
      processedCompanies: 0,
      totalLocated: 0,
      totalSaved: 0,
    })
    useDfeSyncStore.getState().fail('Falha mTLS')
    const failed = useDfeSyncStore.getState()
    expect(failed.running).toBe(false)
    expect(failed.items[0]?.state).toBe('error')
    expect(failed.items[0]?.statusDetail).toBe('Falha mTLS')
    expect(failed.message).toBe('Falha mTLS')
  })
})
