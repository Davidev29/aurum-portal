import { describe, expect, it } from 'vitest'
import {
  decideCertificateRegistration,
  validateCertificateDocument,
  validateClientDraft,
} from '../../shared/client-registration-gate'

const CPF_OK = '52998224725'
const CNPJ_OK = '11222333000181'
const CNPJ_INVALIDO = '11222333000182'

describe('portão de cadastro de clientes', () => {
  describe('validateClientDraft', () => {
    it('aceita CPF para PF e CNPJ para PJ', () => {
      expect(
        validateClientDraft({ type: 'PF', document: '529.982.247-25', name: 'Fulano' }),
      ).toMatchObject({
        ok: true,
        documentType: 'CPF',
      })
      expect(
        validateClientDraft({ type: 'PJ', document: CNPJ_OK, allowGeneratedName: true }),
      ).toMatchObject({
        ok: true,
        documentType: 'CNPJ',
      })
    })

    it('rejeita dígitos verificadores errados', () => {
      expect(validateClientDraft({ type: 'PJ', document: CNPJ_INVALIDO })).toMatchObject({
        ok: false,
        field: 'document',
      })
      expect(validateClientDraft({ type: 'PF', document: '52998224726' })).toMatchObject({
        ok: false,
        field: 'document',
      })
    })

    it('rejeita tipo incompatível com o documento', () => {
      expect(validateClientDraft({ type: 'PF', document: CNPJ_OK })).toMatchObject({
        ok: false,
        field: 'document',
      })
      expect(validateClientDraft({ type: 'PJ', document: CPF_OK })).toMatchObject({
        ok: false,
        field: 'document',
      })
    })

    it('exige nome para PF, mas permite nome gerado para PJ', () => {
      expect(validateClientDraft({ type: 'PF', document: CPF_OK })).toMatchObject({
        ok: false,
        field: 'name',
      })
      expect(
        validateClientDraft({
          type: 'PJ',
          document: CNPJ_OK,
          name: '  ',
          allowGeneratedName: true,
        }),
      ).toMatchObject({ ok: true })
    })
  })

  describe('validateCertificateDocument', () => {
    it('rejeita documento ausente ou inválido', () => {
      expect(validateCertificateDocument(null).ok).toBe(false)
      expect(validateCertificateDocument('12345678909'.slice(0, 10)).ok).toBe(false)
      expect(validateCertificateDocument(CNPJ_INVALIDO).ok).toBe(false)
      expect(validateCertificateDocument(CPF_OK)).toMatchObject({ ok: true, documentType: 'CPF' })
    })
  })

  describe('decideCertificateRegistration', () => {
    it('reaproveita cliente existente sem consultar a Brasil API', () => {
      const decision = decideCertificateRegistration({
        document: CNPJ_OK,
        holderName: 'Nome do Titular',
        existingClientId: 'cliente-existente',
        consent: true,
      })
      expect(decision).toMatchObject({
        action: 'link',
        reason: 'existing-client',
        clientId: 'cliente-existente',
        consultBrasilApi: false,
        documentType: 'CNPJ',
      })
    })

    it('CNPJ novo consulta a Brasil API; CPF novo não consulta', () => {
      const company = decideCertificateRegistration({
        document: CNPJ_OK,
        holderName: 'Titular',
        consent: true,
      })
      expect(company).toMatchObject({
        action: 'create',
        consultBrasilApi: true,
        documentType: 'CNPJ',
        name: 'Titular',
      })

      const person = decideCertificateRegistration({
        document: CPF_OK,
        holderName: 'Fulano Silva',
        consent: true,
      })
      expect(person).toMatchObject({
        action: 'create',
        consultBrasilApi: false,
        documentType: 'CPF',
        name: 'Fulano Silva',
      })
    })

    it('usa nome provisório quando o certificado não traz titular', () => {
      expect(
        decideCertificateRegistration({ document: CPF_OK, holderName: '  ', consent: true }),
      ).toMatchObject({ action: 'create', name: `Cliente ${CPF_OK}` })
    })

    it('recusa documento inválido antes de qualquer vínculo', () => {
      const decision = decideCertificateRegistration({
        document: CNPJ_INVALIDO,
        holderName: 'Titular',
        existingClientId: 'cliente-existente',
        consent: true,
      })
      expect(decision).toMatchObject({ action: 'reject', reason: 'invalid-document' })
    })

    it('recusa sem consentimento', () => {
      const decision = decideCertificateRegistration({
        document: CNPJ_OK,
        holderName: 'Titular',
        consent: false,
      })
      expect(decision).toMatchObject({ action: 'reject', reason: 'consent-required' })
    })
  })
})
