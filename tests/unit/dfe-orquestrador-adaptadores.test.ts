import { afterEach, describe, expect, it } from 'vitest'
import type { AppSettings } from '../../shared/types'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeDocuments, dfeStatusChecks } from '../../electron/main/db/schema'
import { criarEspecialistas } from '../../electron/main/dfe/orquestrador/adaptadores'
import type { ContextoAcao, FatosDoCaso } from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = '2026-12-19T12:00:00.000Z'
const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function fatos(companyId: string): FatosDoCaso {
  return {
    caso: {
      id: 'caso-1',
      tipo: 'chave',
      companyId,
      ambiente: 'producao',
      chaveAcesso: CHAVE,
      modelo: '55',
      competencia: null,
      direcao: 'SAIDA',
      estado: 'em_coleta',
      tentativas: 0,
      versao: 1,
    },
    agoraMs: Date.parse(AGORA),
    documento: { status: 'CANCELADO', xmlPath: null },
    filaChave: null,
    competencia: null,
    statusCheck: { situacao: 'cancelada', proximaConsultaAt: null },
    ultimaFalha: null,
    janela: { bloqueadoAte: null, cotaRestante: null },
    leaseLivre: true,
    censoAberto: 0,
    cnpjConsulta: CNPJ,
    ipPortal: null,
    certificadoId: null,
  }
}

function contexto(): ContextoAcao {
  return {
    agora: new Date(AGORA),
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 1, certificadoId: 'cert-1', dono: 'teste' },
  }
}

describe('adaptadores de produção', () => {
  it('verificador recebe o protocolo persistido e aceita terminal com prova', async () => {
    const { db, close } = createDatabase(':memory:')
    cleanup = close
    const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
    db.insert(dfeDocuments)
      .values({
        id: 'doc-1',
        companyId: client.id,
        chaveAcesso: CHAVE,
        modelo: '55',
        tipo: 'NF-e',
        status: 'CANCELADO',
        createdAt: AGORA,
        updatedAt: AGORA,
      })
      .run()
    db.insert(dfeStatusChecks)
      .values({
        companyId: client.id,
        chaveAcesso: CHAVE,
        ambiente: 'producao',
        situacao: 'cancelada',
        cstat: '101',
        nprot: '135260000000001',
        createdAt: AGORA,
        updatedAt: AGORA,
      })
      .run()

    const especialistas = criarEspecialistas({
      db,
      getSettings: () => ({ dfeModuleEnabled: true }) as AppSettings,
      isVaultUnlocked: () => true,
      agora: () => new Date(AGORA),
    })
    const verificador = especialistas.find((e) => e.id === 'verificador')
    expect(verificador).toBeDefined()
    // Oráculo sem fonte independente não é registrado: nada de despachar stub.
    expect(especialistas.some((e) => e.id === 'oraculo-conciliacao')).toBe(false)

    const desfecho = await verificador!.agir(fatos(client.id), contexto())
    expect(desfecho).toEqual({ tipo: 'resolvido', evidencia: 'terminal-com-evidencia' })
  })
})
