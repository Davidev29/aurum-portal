/**
 * Portão único de validação do cadastro de clientes.
 *
 * Usado pelo processo principal (importação de certificado, criação individual
 * e em lote) e pelo renderer (desabilita ações inválidas antes do IPC). A regra
 * central: documento válido + tipo coerente + consentimento, e **cliente
 * existente é sempre reaproveitado sem nova consulta externa**.
 */
import {
  getDocumentType,
  isValidCNPJ,
  isValidCPF,
  maskDocument,
  onlyDigits,
  type DocumentType,
} from './validation'

export interface ClientDraftInput {
  type?: 'PF' | 'PJ' | null
  document: string | null | undefined
  name?: string | null
  /** PJ pode nascer com nome provisório (preenchido depois pela Brasil API). */
  allowGeneratedName?: boolean
}

export type ClientDraftValidation =
  | { ok: true; document: string; documentType: DocumentType }
  | { ok: false; field: 'document' | 'name'; message: string }

/**
 * Valida o rascunho do formulário de cliente antes de qualquer escrita ou
 * consulta externa. Não confunde "14 dígitos" com CNPJ válido: os dígitos
 * verificadores são conferidos aqui e novamente no schema Zod do IPC.
 */
export function validateClientDraft(input: ClientDraftInput): ClientDraftValidation {
  const document = onlyDigits(input.document ?? '')
  const expected = input.type === 'PF' ? 11 : input.type === 'PJ' ? 14 : null
  const documentType = getDocumentType(document)

  if (!documentType) {
    return {
      ok: false,
      field: 'document',
      message:
        expected === 11
          ? 'Informe um CPF válido (11 dígitos).'
          : expected === 14
            ? 'Informe um CNPJ válido (14 dígitos).'
            : 'Informe um CPF ou CNPJ válido.',
    }
  }
  if (expected !== null && (expected === 11 ? documentType !== 'CPF' : documentType !== 'CNPJ')) {
    return {
      ok: false,
      field: 'document',
      message:
        documentType === 'CPF'
          ? 'O documento informado é um CPF. Selecione Pessoa Física.'
          : 'O documento informado é um CNPJ. Selecione Pessoa Jurídica.',
    }
  }
  if (!input.allowGeneratedName && !(input.name ?? '').trim()) {
    return { ok: false, field: 'name', message: 'Informe o nome do cliente.' }
  }
  return { ok: true, document, documentType }
}

/** Aceita somente CPF/CNPJ com dígitos verificadores corretos. */
export function validateCertificateDocument(
  document: string | null | undefined,
): { ok: true; document: string; documentType: DocumentType } | { ok: false; message: string } {
  const digits = onlyDigits(document ?? '')
  const documentType = getDocumentType(digits)
  if (documentType === 'CPF' && isValidCPF(digits))
    return { ok: true, document: digits, documentType }
  if (documentType === 'CNPJ' && isValidCNPJ(digits)) {
    return { ok: true, document: digits, documentType }
  }
  return {
    ok: false,
    message:
      'Certificado recusado: o documento do titular não é um CPF/CNPJ válido ' +
      `(dígitos verificadores ou tamanho incorretos${digits ? `, ${maskDocument(digits)}` : ''}).`,
  }
}

export interface CertificateRegistrationInput {
  document: string | null | undefined
  holderName?: string | null
  /** Cliente já cadastrado com o mesmo documento, se houver. */
  existingClientId?: string | null
  consent: boolean
}

export type CertificateRegistrationDecision =
  | {
      action: 'reject'
      reason: 'invalid-document' | 'consent-required'
      message: string
      document: string | null
      documentType: null
      clientId: null
      consultBrasilApi: false
      name: null
    }
  | {
      action: 'link' | 'create'
      reason: 'existing-client' | 'new-client'
      message: string
      document: string
      documentType: DocumentType
      clientId: string | null
      /** CNPJ novo consulta a Brasil API; cliente existente nunca consulta. */
      consultBrasilApi: boolean
      name: string | null
    }

/**
 * Decide o que fazer com o documento de um certificado importado.
 *
 * - documento inválido/ausente: rejeita a importação (fail closed);
 * - sem consentimento: não cria nem vincula cadastro;
 * - cliente já cadastrado: apenas vincula, sem consultar a Brasil API;
 * - CNPJ novo: consulta a Brasil API (somente os 14 dígitos saem da estação);
 * - CPF novo: cadastra nome + CPF a partir do titular do certificado.
 */
export function decideCertificateRegistration(
  input: CertificateRegistrationInput,
): CertificateRegistrationDecision {
  const validated = validateCertificateDocument(input.document)
  if (!validated.ok) {
    return {
      action: 'reject',
      reason: 'invalid-document',
      message: validated.message,
      document: onlyDigits(input.document ?? '') || null,
      documentType: null,
      clientId: null,
      consultBrasilApi: false,
      name: null,
    }
  }

  if (!input.consent) {
    return {
      action: 'reject',
      reason: 'consent-required',
      message: 'Confirme a autorização do titular antes de criar ou vincular um cadastro.',
      document: validated.document,
      documentType: null,
      clientId: null,
      consultBrasilApi: false,
      name: null,
    }
  }

  if (input.existingClientId) {
    return {
      action: 'link',
      reason: 'existing-client',
      message: 'Cliente já cadastrado: certificado vinculado sem nova consulta externa.',
      document: validated.document,
      documentType: validated.documentType,
      clientId: input.existingClientId,
      consultBrasilApi: false,
      name: null,
    }
  }

  const fallbackName = input.holderName?.trim() || `Cliente ${validated.document}`
  return {
    action: 'create',
    reason: 'new-client',
    message:
      validated.documentType === 'CNPJ'
        ? 'CNPJ novo: razão social obtida da Brasil API.'
        : 'CPF novo: nome obtido do titular do certificado.',
    document: validated.document,
    documentType: validated.documentType,
    clientId: null,
    consultBrasilApi: validated.documentType === 'CNPJ',
    name: fallbackName,
  }
}
