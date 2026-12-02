'use client'

import { z } from 'zod'

// Schemas leves para os formulários do módulo NFS-e. Seguem o padrão do app:
// validação local antes do IPC; o Main reaplica a regra antes de gravar.

export const nfseTomadorSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  documento: z.string().min(11, 'Documento inválido'),
  nome: z.string().min(1, 'Nome obrigatório').max(150, 'Nome muito longo'),
  email: z.string().email('E-mail inválido').optional().or(z.literal('')),
  telefone: z.string().optional(),
  endereco: z
    .object({
      cep: z.string().optional(),
      logradouro: z.string().optional(),
      numero: z.string().optional(),
      complemento: z.string().optional(),
      bairro: z.string().optional(),
      municipio: z.string().optional(),
      uf: z.string().length(2).optional().or(z.literal('')),
    })
    .optional(),
})

export type NfseTomadorDraft = z.infer<typeof nfseTomadorSchema>

export const nfseProfileSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  nome: z.string().min(1, 'Nome do perfil obrigatório').max(120, 'Nome muito longo'),
  codigoServico: z.string().min(1, 'Código de serviço obrigatório'),
  descricao: z.string().min(1, 'Descrição obrigatória').max(600, 'Descrição muito longa'),
  aliquotaIss: z.number().min(0).max(100).optional(),
  competencia: z.string().regex(/^\d{2}\/\d{4}$/, 'Competência no formato MM/AAAA'),
})

export type NfseProfileDraft = z.infer<typeof nfseProfileSchema>

export const nfseEmissaoSchema = z.object({
  clientId: z.string().min(1, 'Cliente obrigatório'),
  tomadorId: z.string().min(1, 'Tomador obrigatório'),
  profileId: z.string().min(1, 'Perfil de serviço obrigatório'),
  competencia: z.string().regex(/^\d{2}\/\d{4}$/, 'Competência no formato MM/AAAA'),
  valorServicos: z.number().positive('Valor deve ser maior que zero'),
  descricao: z.string().min(1, 'Descrição obrigatória').max(600, 'Descrição muito longa'),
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

/**
 * Helper para uso com useState: devolve o primeiro erro de campo, se houver.
 * Mantém a UI simples (sem react-hook-form).
 */
export function firstFieldError(schema: z.ZodTypeAny, input: unknown): string | null {
  const parsed = schema.safeParse(input)
  if (parsed.success) return null
  return parsed.error.issues[0]?.message ?? null
}
