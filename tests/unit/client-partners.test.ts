import { describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient, listClients } from '../../electron/main/db/repositories/clients'
import {
  attachCertificateToPartner,
  findPartnerByDocument,
  linkPartner,
  listPartners,
  unlinkPartner,
} from '../../electron/main/db/repositories/client-partners'
import { certificateClients, certificates } from '../../electron/main/db/schema'
import { CertificateService } from '../../electron/main/certificates/service'
import type { WindowsCertificateRecord } from '../../electron/main/certificates/windows-store'
import type { VaultService } from '../../electron/main/vault/service'

const CNPJ = '11222333000181'
const CNPJ_OUTRA = '22233344472000'
const CPF = '52998224725'
const CPF_OUTRO = '11144477735'

function makeCompany(db: ReturnType<typeof createDatabase>['db'], document = CNPJ) {
  return createClient(db, {
    type: 'PJ',
    name: `Empresa ${document}`,
    document,
    consent: true,
  })
}

function insertCertificate(
  db: ReturnType<typeof createDatabase>['db'],
  input: {
    id: string
    document: string
    holderName: string
    sha1?: string
    sha256?: string
  },
) {
  db.insert(certificates)
    .values({
      id: input.id,
      clientId: null,
      label: input.holderName,
      holderName: input.holderName,
      document: input.document,
      documentType: 'CPF',
      subjectDn: `CN=${input.holderName}`,
      issuerDn: 'CN=AC Teste',
      serialHex: input.id.toUpperCase(),
      thumbprintSha1: input.sha1 ?? 'A'.repeat(40),
      thumbprintSha256: input.sha256 ?? 'B'.repeat(64),
      validFrom: '2025-01-01T00:00:00.000Z',
      validTo: '2027-01-01T00:00:00.000Z',
      source: 'pfx',
      installed: true,
      createdAt: '2025-01-01T00:00:00.000Z',
      updatedAt: '2025-01-01T00:00:00.000Z',
    })
    .run()
  return input.id
}

function windowsRecord(
  overrides: Partial<WindowsCertificateRecord> = {},
): WindowsCertificateRecord {
  return {
    thumbprintSha1: 'C'.repeat(40),
    thumbprintSha256: 'D'.repeat(64),
    subject: 'CN=SOCIO TESTE',
    issuer: 'CN=AC Teste',
    holderName: 'SOCIO TESTE',
    document: CPF,
    documentType: 'CPF',
    notBefore: '2025-01-01T00:00:00.000Z',
    notAfter: '2027-01-01T00:00:00.000Z',
    serialNumber: '01AC',
    hasPrivateKey: true,
    ...overrides,
  }
}

describe('sócios (PF dentro de uma PJ)', () => {
  it('escolhe certificado A1 existente: preenche nome/CPF e vincula o A1 à empresa', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const company = makeCompany(db)
      const certificateId = insertCertificate(db, {
        id: 'cert-socio',
        document: CPF,
        holderName: 'MARIA DA SILVA',
      })

      const { partner, createdClient } = linkPartner(db, {
        companyId: company.id,
        document: CPF,
        certificateId,
        consent: true,
      })

      expect(createdClient).toBe(true)
      expect(partner.partnerName).toBe('MARIA DA SILVA')
      expect(partner.document).toBe(CPF)
      expect(partner.certificateId).toBe(certificateId)
      expect(listPartners(db, company.id)).toHaveLength(1)
      // O A1 do sócio passa a atender a empresa também.
      const links = db
        .select()
        .from(certificateClients)
        .where(eq(certificateClients.certificateId, certificateId))
        .all()
        .map((row) => row.clientId)
      expect(links).toContain(company.id)
      expect(links).toContain(partner.partnerId)
    } finally {
      close()
    }
  })

  it('cadastro manual Nome + CPF sem certificado: cliente PF sai da listagem principal', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const company = makeCompany(db)
      const { partner } = linkPartner(db, {
        companyId: company.id,
        name: 'JOSE SOUZA',
        document: CPF,
        consent: true,
      })
      expect(partner.partnerName).toBe('JOSE SOUZA')
      expect(partner.certificateId).toBeNull()

      expect(listClients(db).some((client) => client.id === partner.partnerId)).toBe(false)
      expect(
        listClients(db, { includePartners: true }).some(
          (client) => client.id === partner.partnerId,
        ),
      ).toBe(true)
      expect(findPartnerByDocument(db, CPF)?.companyId).toBe(company.id)
    } finally {
      close()
    }
  })

  it('desvincular o sócio devolve o CPF para a listagem principal', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const company = makeCompany(db)
      const { partner } = linkPartner(db, {
        companyId: company.id,
        name: 'JOSE SOUZA',
        document: CPF,
        consent: true,
      })
      expect(listClients(db).some((client) => client.id === partner.partnerId)).toBe(false)
      unlinkPartner(db, partner.id)
      expect(listClients(db).some((client) => client.id === partner.partnerId)).toBe(true)
      expect(listPartners(db, company.id)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('registra o A1 importado depois no vínculo do sócio com o mesmo CPF', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const company = makeCompany(db)
      linkPartner(db, {
        companyId: company.id,
        name: 'JOSE SOUZA',
        document: CPF,
        consent: true,
      })
      const certificateId = insertCertificate(db, {
        id: 'cert-futuro',
        document: CPF,
        holderName: 'JOSE SOUZA',
      })
      expect(attachCertificateToPartner(db, CPF, certificateId)).toBe(true)
      expect(findPartnerByDocument(db, CPF)?.certificateId).toBe(certificateId)
      expect(attachCertificateToPartner(db, CPF_OUTRO, certificateId)).toBe(false)
    } finally {
      close()
    }
  })

  it('importação futura de A1 com o CPF do sócio vincula o certificado à empresa', async () => {
    const { db, close } = createDatabase(':memory:')
    const service = new CertificateService({
      db,
      vault: {} as unknown as VaultService,
      windows: {
        list: async () => [windowsRecord()],
        install: async () => ({ ok: true, thumbprint: null, error: null }),
        remove: async () => ({ ok: true, error: null }),
      },
    })
    try {
      const company = makeCompany(db)
      linkPartner(db, {
        companyId: company.id,
        name: 'SOCIO TESTE',
        document: CPF,
        consent: true,
      })

      const report = await service.importFromWindows({ importAll: true, consent: true })
      expect(report.imported).toBe(1)
      const certificateId = report.items[0]?.certificateId as string
      const row = db.select().from(certificates).where(eq(certificates.id, certificateId)).get()
      expect(row?.clientId).toBe(company.id)
      expect(findPartnerByDocument(db, CPF)?.certificateId).toBe(certificateId)
      const links = db
        .select()
        .from(certificateClients)
        .where(eq(certificateClients.certificateId, certificateId))
        .all()
        .map((item) => item.clientId)
      expect(links).toContain(company.id)
    } finally {
      close()
    }
  })

  it('valida empresa PJ, CPF, consentimento e certificado do mesmo titular', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const company = makeCompany(db)
      const pf = createClient(db, {
        type: 'PF',
        name: 'Pessoa',
        document: CPF_OUTRO,
        consent: true,
      })
      const otherCompany = makeCompany(db, CNPJ_OUTRA)
      const certificateId = insertCertificate(db, {
        id: 'cert-outro',
        document: CPF_OUTRO,
        holderName: 'OUTRO TITULAR',
      })

      expect(() =>
        linkPartner(db, { companyId: pf.id, name: 'X', document: CPF, consent: true }),
      ).toThrow(/empresa/)
      expect(() =>
        linkPartner(db, {
          companyId: company.id,
          name: 'X',
          document: '12345678900',
          consent: true,
        }),
      ).toThrow(/CPF/)
      expect(() =>
        linkPartner(db, { companyId: company.id, name: 'X', document: CPF, consent: false }),
      ).toThrow(/Consentimento/)
      expect(() =>
        linkPartner(db, {
          companyId: company.id,
          name: 'X',
          document: CPF,
          certificateId,
          consent: true,
        }),
      ).toThrow(/nao pertence ao CPF/)

      linkPartner(db, { companyId: company.id, name: 'X', document: CPF, consent: true })
      // Um CPF pode ser sócio de várias empresas ao mesmo tempo (decisão do
      // dono, 2027-01-02): vincular à segunda empresa não é mais conflito.
      expect(
        linkPartner(db, { companyId: otherCompany.id, name: 'X', document: CPF, consent: true })
          .partner.companyId,
      ).toBe(otherCompany.id)
    } finally {
      close()
    }
  })
})
