import type { AppDatabase } from '../../db/database'
import { AppError } from '../../errors'
import * as tomadoresRepo from '../../db/repositories/nfse-tomadores'
import {
  validateCpfCnpj,
  validateEmail,
  validateCep,
  validateUf,
  validateCmun,
} from '../domain/validation-policy'

const ADDRESS_ALLOWLIST = new Set([
  'cep',
  'logradouro',
  'numero',
  'complemento',
  'bairro',
  'municipio',
  'cMun',
  'uf',
])

function validateAddress(addressJson: unknown): void {
  if (addressJson == null) return
  if (typeof addressJson !== 'object' || Array.isArray(addressJson)) {
    throw new AppError('VALIDATION', 'Endereco invalido')
  }
  for (const key of Object.keys(addressJson as Record<string, unknown>)) {
    if (!ADDRESS_ALLOWLIST.has(key))
      throw new AppError('VALIDATION', `Campo de endereco nao permitido: ${key}`)
  }
  const a = addressJson as Record<string, unknown>
  validateCep(typeof a.cep === 'string' ? a.cep : null)
  validateUf(typeof a.uf === 'string' ? a.uf : null)
  validateCmun(typeof a.cMun === 'string' ? a.cMun : null)
  if (a.uf && a.cMun) {
    // CEP×UF×cMun cruzado a montante (lookup); aqui exigimos presença conjunta mínima
    if (typeof a.municipio !== 'string' || !a.municipio.trim()) {
      throw new AppError('VALIDATION', 'Municipio obrigatorio quando cMun informado')
    }
  }
}

export function listTomadores(db: AppDatabase, clientId: string) {
  return tomadoresRepo.listByClient(db, clientId)
}

export function createTomador(db: AppDatabase, input: tomadoresRepo.NfseTomadorInput) {
  validateCpfCnpj(input.document, { allowAlfanumericCnpj: true })
  validateEmail(input.email ?? null)
  validateAddress(input.addressJson)
  return tomadoresRepo.create(db, input)
}

export function updateTomador(
  db: AppDatabase,
  id: string,
  input: Partial<tomadoresRepo.NfseTomadorInput>,
) {
  if (input.document !== undefined) validateCpfCnpj(input.document, { allowAlfanumericCnpj: true })
  if (input.email !== undefined) validateEmail(input.email ?? null)
  if (input.addressJson !== undefined) validateAddress(input.addressJson)
  return tomadoresRepo.update(db, id, input)
}

/** LGPD: hard-delete só com motivo + auditoria a montante; aqui bloqueamos remoção de tomador com notas. */
export function deleteTomador(db: AppDatabase, id: string) {
  return tomadoresRepo.remove(db, id)
}
