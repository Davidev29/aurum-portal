'use client'

import { z } from 'zod'
import { isValidDocument } from '@shared/validation'

const docRefine = (v: string) =>
  isValidDocument(v) || /^[A-Z0-9]{12}\d{2}$/.test(v.toUpperCase().replace(/[^A-Z0-9]/g, ''))

// Front espelha o main: competência sempre AAAA-MM.
export const nfseTomadorSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  documento: z
    .string()
    .min(1, 'Documento obrigatório')
    .refine(docRefine, 'Documento inválido (dígito verificador)'),
  nome: z.string().min(1, 'Nome obrigatório').max(150, 'Nome muito longo'),
  email: z.string().email('E-mail inválido').max(254).optional().or(z.literal('')),
  telefone: z.string().max(20).optional(),
  endereco: z
    .object({
      cep: z
        .string()
        .regex(/^\d{8}$/, 'CEP com 8 dígitos')
        .optional()
        .or(z.literal('')),
      logradouro: z.string().max(120).optional(),
      numero: z.string().max(20).optional(),
      complemento: z.string().max(60).optional(),
      bairro: z.string().max(80).optional(),
      municipio: z.string().max(120).optional(),
      cMun: z
        .string()
        .regex(/^\d{7}$/, 'cMun com 7 dígitos')
        .optional()
        .or(z.literal('')),
      uf: z
        .string()
        .regex(/^[A-Za-z]{2}$/, 'UF com 2 letras')
        .optional()
        .or(z.literal('')),
    })
    .optional(),
})

export type NfseTomadorDraft = z.infer<typeof nfseTomadorSchema>

export const nfseProfileSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  nome: z.string().min(1, 'Nome do perfil obrigatório').max(120, 'Nome muito longo'),
  codigoServico: z.string().min(1, 'Código de serviço obrigatório'),
  descricao: z.string().min(1, 'Descrição obrigatória').max(2000, 'Descrição muito longa'),
  aliquotaIss: z.number().min(2).max(5).optional(),
  competencia: z.string().regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/, 'Competência no formato AAAA-MM'),
})

export type NfseProfileDraft = z.infer<typeof nfseProfileSchema>

export const nfseEmissaoSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  tomadorId: z.string().min(1, 'Tomador obrigatório'),
  profileId: z.string().min(1, 'Perfil de serviço obrigatório'),
  competencia: z.string().regex(/^(19|20)\d{2}-(0[1-9]|1[0-2])$/, 'Competência no formato AAAA-MM'),
  valorServicos: z.number().positive('Valor deve ser maior que zero'),
  descricao: z.string().min(1, 'Descrição obrigatória').max(2000, 'Descrição muito longa'),
  observacao: z.string().max(2000, 'Observação muito longa').optional(),
})

export type NfseEmissaoDraft = z.infer<typeof nfseEmissaoSchema>

export type DraftValidationResult = { ok: true } | { ok: false; message: string }

export function validateNfseTomadorDraft(input: unknown): DraftValidationResult {
  const parsed = nfseTomadorSchema.safeParse(input)
  if (parsed.success) return { ok: true }
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos' }
}

export function validateNfseProfileDraft(input: unknown): DraftValidationResult {
  const parsed = nfseProfileSchema.safeParse(input)
  if (parsed.success) return { ok: true }
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos' }
}

export function validateNfseEmissaoDraft(input: unknown): DraftValidationResult {
  const parsed = nfseEmissaoSchema.safeParse(input)
  if (parsed.success) return { ok: true }
  return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos' }
}

export function firstFieldError(schema: z.ZodTypeAny, input: unknown): string | null {
  const parsed = schema.safeParse(input)
  if (parsed.success) return null
  return parsed.error.issues[0]?.message ?? null
}
