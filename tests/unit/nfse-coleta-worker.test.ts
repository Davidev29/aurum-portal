import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient } from '../../electron/main/db/repositories/clients'
import { runNfseColetaRound } from '../../electron/main/nfse/application/coleta-worker'
import {
  coletaKey,
  releaseColeta,
  tryAcquireColeta,
} from '../../electron/main/nfse/application/coleta-lock'
import * as nsuControlRepo from '../../electron/main/nfse/infrastructure/nfse-nsu-control'
import type {
  TomadaConsultada,
  TomadasFiltro,
} from '../../electron/main/nfse/infrastructure/sefin-adapter'

const CNPJ = '11222333000181'
const NOW = new Date('2026-12-09T12:00:00.000Z').getTime()

function chave(i: number): string {
  // Chave NFS-e nacional: 50 posições alfanuméricas.
  return String(i).padStart(50, '0')
}

function addCertificate(db: ReturnType<typeof createDatabase>['db'], clientId: string): void {
  const now = new Date().toISOString()
  db.insert(certificates)
    .values({
      id: 'cert-worker',
      clientId,
      label: 'A1 Worker',
      holderName: 'Empresa Worker',
      documentType: 'CNPJ',
      subjectDn: `CNPJ=${CNPJ}`,
      issuerDn: 'ICP-Brasil',
      serialHex: '01',
      thumbprintSha1: 'aa'.repeat(20),
      thumbprintSha256: 'bb'.repeat(32),
      validFrom: now,
      validTo: new Date(Date.now() + 86400000).toISOString(),
      source: 'pfx',
      pfxEnc: 'pfx-cifrado',
      pfxPasswordEnc: 'senha-cifrada',
      installed: false,
      createdAt: now,
      updatedAt: now,
    })
    .run()
}

function setup(overrides: Record<string, unknown> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'nfse-worker-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'Empresa Worker', document: CNPJ })
  const calls: number[] = []
  const gatewayFactory = () => ({
    consultarTomadas: async (filtro: TomadasFiltro) => {
      calls.push(Number(filtro.nsu ?? 0))
      // Página única no NSU 0; a partir do NSU 1 o ADN responde "sem dados".
      if (Number(filtro.nsu ?? 0) > 0) {
        return { status: 200, tomadas: [], raw: { simulado: false, semDados: true } }
      }
      const xml = `<NFSe><infNFSe><chNFSe>${chave(1)}</chNFSe><dCompet>2026-11-01</dCompet><vServ>10.00</vServ></infNFSe></NFSe>`
      const tomadas: TomadaConsultada[] = [
        {
          chaveAcesso: chave(1),
          nsu: 1,
          numero: '1',
          competencia: '2026-11',
          emitenteNome: 'Prestador',
          situacao: 'coletada',
          xmlBase64: Buffer.from(xml, 'utf8').toString('base64'),
          pdfBase64: Buffer.from('%PDF-fake', 'utf8').toString('base64'),
        },
      ]
      return { status: 200, tomadas, raw: { ultimoNSU: 1, simulado: false } }
    },
  })
  const settings = {
    nfseModuleEnabled: true,
    dfeNfseEnabled: true,
    nfseRealTransportEnabled: true,
    nfseProductionEnabled: true,
    filesRoot: {
      path: root,
      canonicalPath: root,
      rootId: 'root-test',
      validatedAt: new Date().toISOString(),
    },
    ...overrides,
  }
  const broadcast = vi.fn()
  const deps = {
    db,
    getSettings: () => settings as never,
    isVaultUnlocked: () => true,
    broadcast,
    audit: vi.fn(),
    vault: { openPfx: () => Buffer.from('pfx'), openPfxPassword: () => 'senha' },
    gatewayFactory,
    now: () => NOW,
  }
  return { db, close, client, deps, calls, settings, broadcast }
}

describe('Worker NFS-e — passo de coleta do Worker DF-e', () => {
  it('não roda com o passo desligado nem sem transporte real (fail-closed)', async () => {
    const a = setup({ dfeNfseEnabled: false })
    try {
      const out = await runNfseColetaRound(a.deps)
      expect(out.ran).toBe(false)
      expect(out.reason).toMatch(/desativado/)
      expect(nsuControlRepo.listAll(a.db)).toHaveLength(0)
    } finally {
      a.close()
    }

    const b = setup({ nfseRealTransportEnabled: false })
    try {
      const out = await runNfseColetaRound(b.deps)
      expect(out.ran).toBe(false)
      expect(out.reason).toMatch(/transporte/i)
      expect(b.calls).toHaveLength(0)
    } finally {
      b.close()
    }
  })

  it('coleta com sucesso: grava cursor, contadores e broadcast', async () => {
    const { db, close, client, deps, calls, broadcast } = setup()
    try {
      addCertificate(db, client.id)
      const out = await runNfseColetaRound(deps)
      expect(out.ran).toBe(true)
      expect(out.empresasConsultadas).toBe(1)
      expect(out.novas).toBe(1)
      expect(calls).toEqual([0, 1])
      const cursor = nsuControlRepo.get(db, client.id, CNPJ, 'producao')
      expect(cursor?.ultNsu).toBe('1')
      expect(cursor?.lastSyncAt).toBe(new Date(NOW).toISOString())
      expect(cursor?.errorCount).toBe(0)
      expect(cursor?.backoffUntil).toBeNull()
      expect(broadcast).toHaveBeenCalledWith('nfse:changed', expect.anything())
    } finally {
      close()
    }
  })

  it('falha grava backoff exponencial e a ronda seguinte pula a empresa', async () => {
    const { db, close, client, deps } = setup()
    try {
      addCertificate(db, client.id)
      // Certificado presente, mas a consulta mTLS falha no ADN.
      deps.gatewayFactory = () => ({
        consultarTomadas: async () => {
          throw new Error('falha mTLS no ADN')
        },
      })
      const first = await runNfseColetaRound(deps)
      expect(first.empresasErro).toBe(1)
      const cursor = nsuControlRepo.get(db, client.id, CNPJ, 'producao')
      expect(cursor?.errorCount).toBe(1)
      expect(cursor?.backoffUntil).toBe(new Date(NOW + 60 * 60_000).toISOString())

      const second = await runNfseColetaRound(deps)
      expect(second.empresasConsultadas).toBe(0)
      expect(second.empresasPuladas).toBe(1)
      expect(second.perCompany[0]?.message).toMatch(/backoff/)
    } finally {
      close()
    }
  })

  it('pula empresa sem certificado A1 com PFX sem gravar backoff', async () => {
    const { db, close, client, deps } = setup()
    try {
      const out = await runNfseColetaRound(deps)
      expect(out.ran).toBe(true)
      expect(out.empresasConsultadas).toBe(0)
      expect(out.empresasErro).toBe(0)
      expect(out.empresasPuladas).toBe(1)
      expect(out.empresasSemCertificado).toBe(1)
      expect(out.perCompany[0]?.message).toMatch(/certificado/)
      expect(nsuControlRepo.get(db, client.id, CNPJ, 'producao')).toBeNull()
    } finally {
      close()
    }
  })

  it('respeita o cooldown entre coletas bem-sucedidas', async () => {
    const { db, close, client, deps, calls } = setup()
    try {
      addCertificate(db, client.id)
      await runNfseColetaRound(deps)
      expect(calls).toHaveLength(2)
      const second = await runNfseColetaRound(deps)
      expect(second.empresasPuladas).toBe(1)
      expect(calls).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('não roda a ronda sem pasta de arquivos configurada', async () => {
    const { db, close, client, deps } = setup({ filesRoot: null })
    try {
      addCertificate(db, client.id)
      const out = await runNfseColetaRound(deps)
      expect(out.ran).toBe(false)
      expect(out.reason).toMatch(/Pasta de arquivos/)
    } finally {
      close()
    }
  })

  it('não consulta o ADN se o lock da empresa já está tomado (manual × worker)', async () => {
    const { db, close, client, deps, calls } = setup()
    const key = coletaKey(client.id, 'producao')
    try {
      addCertificate(db, client.id)
      expect(tryAcquireColeta(key)).toBe(true)
      const out = await runNfseColetaRound(deps)
      expect(out.empresasConsultadas).toBe(0)
      expect(out.empresasPuladas).toBe(1)
      expect(calls).toHaveLength(0)
    } finally {
      releaseColeta(key)
      close()
    }
  })
})
