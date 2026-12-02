import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { nfseTomadores, type NfseTomadorRow } from '../schema'

export interface NfseTomador {
  id: string
  clientId: string
  document: string
  name: string
  email: string | null
  phone: string | null
  tipo: string | null
  cep: string | null
  logradouro: string | null
  numero: string | null
  complemento: string | null
  bairro: string | null
  municipio: string | null
  cMun: string | null
  uf: string | null
  paisIso2: string | null
  nifExterior: string | null
  inscricaoMunicipal: string | null
  inscricaoEstadual: string | null
  observacao: string | null
  descricaoExtra: string | null
  addressJson: Record<string, unknown> | null
  createdAt: string
  updatedAt: string
}

export interface NfseTomadorInput {
  clientId: string
  document: string
  name: string
  email?: string | null
  phone?: string | null
  tipo?: string | null
  cep?: string | null
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  municipio?: string | null
  cMun?: string | null
  uf?: string | null
  paisIso2?: string | null
  nifExterior?: string | null
  inscricaoMunicipal?: string | null
  inscricaoEstadual?: string | null
  observacao?: string | null
  descricaoExtra?: string | null
  addressJson?: Record<string, unknown> | null
}

function mapTomador(row: NfseTomadorRow): NfseTomador {
  const r = row as Record<string, unknown>
  const addressJson =
    (row.addressJson as Record<string, unknown> | null) ??
    (r['address_json'] as Record<string, unknown> | null) ??
    null
  return {
    id: row.id,
    clientId: row.clientId,
    document: row.document,
    name: row.name,
    email: row.email ?? null,
    phone: (r['phone'] as string | null) ?? (addressJson?.['phone'] as string | null) ?? null,
    tipo: (r['tipo'] as string | null) ?? (addressJson?.['tipo'] as string | null) ?? null,
    cep: (r['cep'] as string | null) ?? (addressJson?.['cep'] as string | null) ?? null,
    logradouro:
      (r['logradouro'] as string | null) ?? (addressJson?.['logradouro'] as string | null) ?? null,
    numero: (r['numero'] as string | null) ?? (addressJson?.['numero'] as string | null) ?? null,
    complemento:
      (r['complemento'] as string | null) ??
      (addressJson?.['complemento'] as string | null) ??
      null,
    bairro: (r['bairro'] as string | null) ?? (addressJson?.['bairro'] as string | null) ?? null,
    municipio:
      (r['municipio'] as string | null) ?? (addressJson?.['municipio'] as string | null) ?? null,
    cMun: (r['cMun'] as string | null) ?? (addressJson?.['cMun'] as string | null) ?? null,
    uf: (r['uf'] as string | null) ?? (addressJson?.['uf'] as string | null) ?? null,
    paisIso2:
      (r['paisIso2'] as string | null) ?? (addressJson?.['paisIso2'] as string | null) ?? null,
    nifExterior:
      (r['nifExterior'] as string | null) ??
      (addressJson?.['nifExterior'] as string | null) ??
      null,
    inscricaoMunicipal:
      (r['inscricaoMunicipal'] as string | null) ??
      (addressJson?.['inscricaoMunicipal'] as string | null) ??
      null,
    inscricaoEstadual:
      (r['inscricaoEstadual'] as string | null) ??
      (addressJson?.['inscricaoEstadual'] as string | null) ??
      null,
    observacao:
      (r['observacao'] as string | null) ?? (addressJson?.['observacao'] as string | null) ?? null,
    descricaoExtra:
      (r['descricaoExtra'] as string | null) ??
      (addressJson?.['descricaoExtra'] as string | null) ??
      null,
    addressJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function listByClient(db: AppDatabase, clientId: string): NfseTomador[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseTomadores)
    .where(eq(nfseTomadores.clientId, clientId))
    .all()
    .map(mapTomador)
}

export function getById(db: AppDatabase, id: string): NfseTomador | null {
  const row = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  return row ? mapTomador(row) : null
}

export function create(db: AppDatabase, input: NfseTomadorInput): NfseTomador {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.document) throw new AppError('VALIDATION', 'documento obrigatorio')
  if (!input.name) throw new AppError('VALIDATION', 'nome obrigatorio')
  const now = new Date().toISOString()
  // Mantém compat: espelha os campos novos também em address_json para
  // bancos que ainda não aplicaram a v24 (leitura tolerante em mapTomador).
  const addressJson: Record<string, unknown> = {
    ...((input.addressJson ?? {}) as Record<string, unknown>),
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.tipo ? { tipo: input.tipo } : {}),
    ...(input.cep ? { cep: input.cep } : {}),
    ...(input.logradouro ? { logradouro: input.logradouro } : {}),
    ...(input.numero ? { numero: input.numero } : {}),
    ...(input.complemento ? { complemento: input.complemento } : {}),
    ...(input.bairro ? { bairro: input.bairro } : {}),
    ...(input.municipio ? { municipio: input.municipio } : {}),
    ...(input.cMun ? { cMun: input.cMun } : {}),
    ...(input.uf ? { uf: input.uf } : {}),
    ...(input.paisIso2 ? { paisIso2: input.paisIso2 } : {}),
    ...(input.nifExterior ? { nifExterior: input.nifExterior } : {}),
    ...(input.inscricaoMunicipal ? { inscricaoMunicipal: input.inscricaoMunicipal } : {}),
    ...(input.inscricaoEstadual ? { inscricaoEstadual: input.inscricaoEstadual } : {}),
    ...(input.observacao ? { observacao: input.observacao } : {}),
    ...(input.descricaoExtra ? { descricaoExtra: input.descricaoExtra } : {}),
  }
  const row = {
    id: randomUUID(),
    clientId: input.clientId,
    document: input.document.replace(/\D/g, ''),
    name: input.name.trim(),
    email: input.email ?? null,
    phone: input.phone ?? null,
    tipo: (input.tipo as 'PF' | 'PJ' | 'EXTERIOR' | 'NAO_IDENTIFICADO' | null) ?? null,
    cep: input.cep ? input.cep.replace(/\D/g, '') : null,
    logradouro: input.logradouro ?? null,
    numero: input.numero ?? null,
    complemento: input.complemento ?? null,
    bairro: input.bairro ?? null,
    municipio: input.municipio ?? null,
    cMun: input.cMun ? input.cMun.replace(/\D/g, '') : null,
    uf: input.uf ? input.uf.toUpperCase() : null,
    paisIso2: input.paisIso2 ? input.paisIso2.toUpperCase() : null,
    nifExterior: input.nifExterior ?? null,
    inscricaoMunicipal: input.inscricaoMunicipal ?? null,
    inscricaoEstadual: input.inscricaoEstadual ?? null,
    observacao: input.observacao ?? null,
    descricaoExtra: input.descricaoExtra ?? null,
    addressJson: Object.keys(addressJson).length ? addressJson : null,
    createdAt: now,
    updatedAt: now,
  } as unknown as NfseTomadorRow
  // Preenche colunas v24 quando existirem (banco migrado); ignora em banco antigo.
  const full = row as unknown as Record<string, unknown>
  try {
    db.insert(nfseTomadores).values(row).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Tomador ja cadastrado para este cliente/documento')
    }
    // Banco sem colunas v24: tenta de novo só com o núcleo.
    if (error instanceof Error && /no such column/i.test(error.message)) {
      const fallback = {
        id: row.id,
        clientId: row.clientId,
        document: row.document,
        name: row.name,
        email: row.email,
        addressJson: row.addressJson,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      } as unknown as NfseTomadorRow
      try {
        db.insert(nfseTomadores).values(fallback).run()
        return mapTomador({ ...fallback, ...full } as unknown as NfseTomadorRow)
      } catch (inner) {
        if (inner instanceof Error && /UNIQUE constraint failed/i.test(inner.message)) {
          throw new AppError('CONFLICT', 'Tomador ja cadastrado para este cliente/documento')
        }
        throw inner
      }
    }
    throw error
  }
  return mapTomador(row)
}

export function update(db: AppDatabase, id: string, input: Partial<NfseTomadorInput>): NfseTomador {
  const current = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Tomador nao encontrado')
  const now = new Date().toISOString()
  const prevAddress = ((current as unknown as Record<string, unknown>)['addressJson'] ??
    (current.addressJson as Record<string, unknown> | null) ??
    {}) as Record<string, unknown>
  const nextAddress: Record<string, unknown> = { ...prevAddress }
  const touch = (key: string, value: unknown) => {
    if (value !== undefined) {
      if (value === null || value === '') delete nextAddress[key]
      else nextAddress[key] = value
    }
  }
  touch('phone', input.phone)
  touch('tipo', input.tipo)
  touch('cep', input.cep)
  touch('logradouro', input.logradouro)
  touch('numero', input.numero)
  touch('complemento', input.complemento)
  touch('bairro', input.bairro)
  touch('municipio', input.municipio)
  touch('cMun', input.cMun)
  touch('uf', input.uf)
  touch('paisIso2', input.paisIso2)
  touch('nifExterior', input.nifExterior)
  touch('inscricaoMunicipal', input.inscricaoMunicipal)
  touch('inscricaoEstadual', input.inscricaoEstadual)
  touch('observacao', input.observacao)
  touch('descricaoExtra', input.descricaoExtra)
  if (input.addressJson) Object.assign(nextAddress, input.addressJson)
  const next: NfseTomadorRow = {
    ...current,
    clientId: input.clientId ?? current.clientId,
    document: input.document ? input.document.replace(/\D/g, '') : current.document,
    name: input.name ? input.name.trim() : current.name,
    email: input.email === undefined ? current.email : input.email,
    addressJson: Object.keys(nextAddress).length ? nextAddress : null,
    updatedAt: now,
  }
  const full = next as unknown as Record<string, unknown>
  const cur = current as unknown as Record<string, unknown>
  const pick = (key: string, value: unknown, prevKey?: string) => {
    if (value !== undefined) full[key] = value
    else if (prevKey && cur[prevKey] !== undefined) full[key] = cur[prevKey]
  }
  pick('phone', input.phone)
  pick('tipo', input.tipo)
  pick('cep', input.cep ? String(input.cep).replace(/\D/g, '') : input.cep)
  pick('logradouro', input.logradouro)
  pick('numero', input.numero)
  pick('complemento', input.complemento)
  pick('bairro', input.bairro)
  pick('municipio', input.municipio)
  pick('cMun', input.cMun ? String(input.cMun).replace(/\D/g, '') : input.cMun)
  pick('uf', input.uf ? String(input.uf).toUpperCase() : input.uf)
  pick('paisIso2', input.paisIso2 ? String(input.paisIso2).toUpperCase() : input.paisIso2)
  pick('nifExterior', input.nifExterior)
  pick('inscricaoMunicipal', input.inscricaoMunicipal)
  pick('inscricaoEstadual', input.inscricaoEstadual)
  pick('observacao', input.observacao)
  pick('descricaoExtra', input.descricaoExtra)
  try {
    db.update(nfseTomadores).set(next).where(eq(nfseTomadores.id, id)).run()
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
      throw new AppError('CONFLICT', 'Tomador ja cadastrado para este cliente/documento')
    }
    throw error
  }
  return mapTomador(next)
}

export function remove(db: AppDatabase, id: string): { deleted: true } {
  const current = db.select().from(nfseTomadores).where(eq(nfseTomadores.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Tomador nao encontrado')
  db.delete(nfseTomadores).where(eq(nfseTomadores.id, id)).run()
  return { deleted: true }
}

// aliases
export const deleteTomador = remove
