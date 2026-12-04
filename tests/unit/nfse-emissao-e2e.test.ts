import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createDatabase } from '../../electron/main/db/database'
import { certificates } from '../../electron/main/db/schema'
import { createClient, setNfseEmissionEnabled } from '../../electron/main/db/repositories/clients'
import * as authzRepo from '../../electron/main/db/repositories/nfse-authorizations'
import * as profilesRepo from '../../electron/main/db/repositories/nfse-service-profiles'
import * as jobsRepo from '../../electron/main/db/repositories/nfse-jobs'
import * as taxSettingsRepo from '../../electron/main/db/repositories/nfse-tax-settings'
import { emitir } from '../../electron/main/nfse/application/emission-service'

const CNPJ_PREST = '11222333000181'
const CNPJ_TOMA = '04252011000110'

describe('E2E homologação — emitir ponta a ponta (fail-closed + idempotência)', () => {
  it('emite, congela versões, assina, grava job/nota e reenvio não duplica', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prestador E2E', document: CNPJ_PREST })
      setNfseEmissionEnabled(db, cli.id, true, 'piloto', 'aprovador-1')
      taxSettingsRepo.save(db, {
        clientId: cli.id,
        regimeTributario: 'simples_nacional',
        prestadorCMun: '3550308',
        prestadorUf: 'SP',
      })
      const now = new Date().toISOString()
      db.insert(certificates)
        .values({
          id: 'cert-e2e',
          clientId: cli.id,
          label: 'Cert E2E',
          holderName: 'Prestador E2E',
          document: CNPJ_PREST,
          documentType: 'CNPJ',
          subjectDn: 'CN=Prest',
          issuerDn: 'CN=AC',
          serialHex: '01',
          thumbprintSha1: 'AA',
          thumbprintSha256: 'CERT-E2E-THUMB',
          validFrom: '2026-01-01',
          validTo: '2027-01-01',
          source: 'pfx',
          installed: false,
          createdAt: now,
          updatedAt: now,
        })
        .run()
      authzRepo.create(db, {
        clientId: cli.id,
        provider: 'RFB-NFSe',
        externalRef: 'proc-e2e',
        outorganteDocument: CNPJ_PREST,
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        outorganteName: null,
        procuradorName: null,
        procuradorDocument: null,
        serviceName: null,
        evidenceHash: 'ev-e2e',
      })
      const prof = profilesRepo.createProfile(db, {
        clientId: cli.id,
        slug: 'consultoria',
        name: 'Consultoria',
      })
      profilesRepo.createVersion(db, {
        profileId: prof.id,
        validFrom: '2026-01-01',
        payloadJson: { regimeTributario: 'simples_nacional' },
      })

      const deps = {
        getSettings: () => ({ nfseModuleEnabled: true, filesRoot: undefined }) as never,
        isVaultUnlocked: () => true,
        audit: () => undefined,
        vault: null,
      }
      const idempotencyKey = randomUUID()
      const input = {
        idempotencyKey,
        clientId: cli.id,
        profileId: prof.id,
        tomador: {
          tipo: 'identificado',
          documento: CNPJ_TOMA,
          nome: 'Tomador E2E',
          cep: '01310100',
          logradouro: 'Av Paulista',
          numero: '1000',
          municipio: 'São Paulo',
          cMun: '3550308',
          uf: 'SP',
        },
        competencia: '2026-11',
        dhEmi: '2026-11-20T10:00:00-03:00',
        serie: '00001',
        ambiente: 'homologacao',
        leiaute: '1.01',
        servico: { cTribNac: '010101', nbs: '101011100', xDesc: 'Consultoria E2E' },
        valores: { vServ: 1000, pAliq: 5, issRetido: false },
        ibsCbs: { cst: '000', cClassTrib: '000001', cIndOp: '100301' },
        certificateId: 'cert-e2e',
      }
      const out1 = (await emitir(db, deps, input)) as {
        dpsId: string
        chaveAcesso: string | null
        note: { id: string }
      }
      expect(out1.dpsId).toMatch(/^DPS/)
      expect(out1.chaveAcesso).toMatch(/^SIM-/)

      // Reenvio mesma intenção: não consome nova sequência (job existente)
      const jobsBefore = jobsRepo.list(db, { clientId: cli.id })
      const out2 = (await emitir(db, deps, { ...input })) as { dpsId: string }
      const jobsAfter = jobsRepo.list(db, { clientId: cli.id })
      expect(jobsAfter.length).toBe(jobsBefore.length)
      expect(out2.dpsId).toBe(out1.dpsId)
    } finally {
      close()
    }
  })

  it('produção sem transporte real aborta (fail-closed)', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cli = createClient(db, { type: 'PJ', name: 'Prest Prod', document: CNPJ_PREST })
      setNfseEmissionEnabled(db, cli.id, true, 'x', 'aprovador-1')
      taxSettingsRepo.save(db, {
        clientId: cli.id,
        regimeTributario: 'simples_nacional',
        prestadorCMun: '3550308',
        prestadorUf: 'SP',
      })
      {
        const now2 = new Date().toISOString()
        db.insert(certificates)
          .values({
            id: 'cert-p',
            clientId: cli.id,
            label: 'Cert P',
            holderName: 'Prest Prod',
            document: CNPJ_PREST,
            documentType: 'CNPJ',
            subjectDn: 'CN=Prest',
            issuerDn: 'CN=AC',
            serialHex: '02',
            thumbprintSha1: 'BB',
            thumbprintSha256: 'CERT-P-THUMB',
            validFrom: '2026-01-01',
            validTo: '2027-01-01',
            source: 'pfx',
            installed: false,
            createdAt: now2,
            updatedAt: now2,
          })
          .run()
      }
      authzRepo.create(db, {
        clientId: cli.id,
        provider: 'RFB-NFSe',
        externalRef: 'proc-p',
        outorganteDocument: CNPJ_PREST,
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
        outorganteName: null,
        procuradorName: null,
        procuradorDocument: null,
        serviceName: null,
        evidenceHash: 'ev',
      })
      const prof = profilesRepo.createProfile(db, { clientId: cli.id, slug: 'c2', name: 'C2' })
      profilesRepo.createVersion(db, {
        profileId: prof.id,
        validFrom: '2026-01-01',
        payloadJson: { regimeTributario: 'simples_nacional' },
      })
      const deps = {
        getSettings: () => ({ nfseModuleEnabled: true }) as never,
        isVaultUnlocked: () => true,
        audit: () => undefined,
        vault: null,
      }
      await expect(
        emitir(db, deps, {
          idempotencyKey: randomUUID(),
          clientId: cli.id,
          profileId: prof.id,
          tomador: { tipo: 'nao_identificado' },
          competencia: '2026-11',
          dhEmi: '2026-11-20T10:00:00-03:00',
          serie: '00001',
          ambiente: 'producao',
          leiaute: '1.01',
          servico: { cTribNac: '010101', nbs: '101011100', xDesc: 'S' },
          valores: { vServ: 100, pAliq: 5, issRetido: false },
          ibsCbs: { cst: '000', cClassTrib: '000001', cIndOp: '100301' },
          certificateId: 'cert-p',
        }),
      ).rejects.toThrow()
    } finally {
      close()
    }
  })
})
