import { eq } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { nfseTaxSettings, type NfseTaxSettingsRow } from '../schema'

export interface NfseTaxSettings {
  id: string
  clientId: string
  regimeTributario: string
  issAliquota: string | null
  simplesAnexo: string | null
  simplesFaixa: string | null
  simplesAliquota: string | null
  simplesParcelaDeducao: string | null
  simplesFatorR: string | null
  /** Sistemática IBS/CBS do Simples (v25). */
  simplesSistematica: string | null
  ibsAliquota: string | null
  cbsAliquota: string | null
  pisAliquota: string | null
  cofinsAliquota: string | null
  csllAliquota: string | null
  irrfAliquota: string | null
  inssAliquota: string | null
  issRetidoPadrao: string | null
  /** Dados do prestador (empresa emissora) para DPS/NFS-e. */
  prestadorCMun: string | null
  prestadorUf: string | null
  prestadorInscricaoMunicipal: string | null
  prestadorLogradouro: string | null
  prestadorNumero: string | null
  prestadorComplemento: string | null
  prestadorBairro: string | null
  prestadorCep: string | null
  prestadorMunicipio: string | null
  createdAt: string
  updatedAt: string
}

export interface NfseTaxSettingsInput {
  clientId: string
  regimeTributario?: string
  issAliquota?: string | null
  simplesAnexo?: string | null
  simplesFaixa?: string | null
  simplesAliquota?: string | null
  simplesParcelaDeducao?: string | null
  simplesFatorR?: string | null
  simplesSistematica?: string | null
  ibsAliquota?: string | null
  cbsAliquota?: string | null
  pisAliquota?: string | null
  cofinsAliquota?: string | null
  csllAliquota?: string | null
  irrfAliquota?: string | null
  inssAliquota?: string | null
  issRetidoPadrao?: string | null
  prestadorCMun?: string | null
  prestadorUf?: string | null
  prestadorInscricaoMunicipal?: string | null
  prestadorLogradouro?: string | null
  prestadorNumero?: string | null
  prestadorComplemento?: string | null
  prestadorBairro?: string | null
  prestadorCep?: string | null
  prestadorMunicipio?: string | null
}

function map(row: NfseTaxSettingsRow): NfseTaxSettings {
  const r = row as unknown as Record<string, unknown>
  return {
    id: row.id,
    clientId: row.clientId,
    regimeTributario: row.regimeTributario,
    issAliquota: row.issAliquota ?? null,
    simplesAnexo: row.simplesAnexo ?? null,
    simplesFaixa: row.simplesFaixa ?? null,
    simplesAliquota: row.simplesAliquota ?? null,
    simplesParcelaDeducao: row.simplesParcelaDeducao ?? null,
    simplesFatorR: row.simplesFatorR ?? null,
    simplesSistematica: (r['simplesSistematica'] as string | null) ?? null,
    ibsAliquota: (r['ibsAliquota'] as string | null) ?? null,
    cbsAliquota: (r['cbsAliquota'] as string | null) ?? null,
    pisAliquota: (r['pisAliquota'] as string | null) ?? null,
    cofinsAliquota: (r['cofinsAliquota'] as string | null) ?? null,
    csllAliquota: (r['csllAliquota'] as string | null) ?? null,
    irrfAliquota: (r['irrfAliquota'] as string | null) ?? null,
    inssAliquota: (r['inssAliquota'] as string | null) ?? null,
    issRetidoPadrao: (r['issRetidoPadrao'] as string | null) ?? null,
    prestadorCMun: (r['prestadorCMun'] as string | null) ?? null,
    prestadorUf: (r['prestadorUf'] as string | null) ?? null,
    prestadorInscricaoMunicipal: (r['prestadorInscricaoMunicipal'] as string | null) ?? null,
    prestadorLogradouro: (r['prestadorLogradouro'] as string | null) ?? null,
    prestadorNumero: (r['prestadorNumero'] as string | null) ?? null,
    prestadorComplemento: (r['prestadorComplemento'] as string | null) ?? null,
    prestadorBairro: (r['prestadorBairro'] as string | null) ?? null,
    prestadorCep: (r['prestadorCep'] as string | null) ?? null,
    prestadorMunicipio: (r['prestadorMunicipio'] as string | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export function getByClient(db: AppDatabase, clientId: string): NfseTaxSettings | null {
  if (!clientId) return null
  const row = db.select().from(nfseTaxSettings).where(eq(nfseTaxSettings.clientId, clientId)).get()
  return row ? map(row) : null
}

export function save(db: AppDatabase, input: NfseTaxSettingsInput): NfseTaxSettings {
  const now = new Date().toISOString()
  const current = getByClient(db, input.clientId)
  if (current) {
    const next = {
      id: current.id,
      clientId: current.clientId,
      regimeTributario: input.regimeTributario ?? current.regimeTributario,
      issAliquota: input.issAliquota === undefined ? current.issAliquota : input.issAliquota,
      simplesAnexo: input.simplesAnexo === undefined ? current.simplesAnexo : input.simplesAnexo,
      simplesFaixa: input.simplesFaixa === undefined ? current.simplesFaixa : input.simplesFaixa,
      simplesAliquota:
        input.simplesAliquota === undefined ? current.simplesAliquota : input.simplesAliquota,
      simplesParcelaDeducao:
        input.simplesParcelaDeducao === undefined
          ? current.simplesParcelaDeducao
          : input.simplesParcelaDeducao,
      simplesFatorR:
        input.simplesFatorR === undefined ? current.simplesFatorR : input.simplesFatorR,
      simplesSistematica:
        input.simplesSistematica === undefined
          ? (current.simplesSistematica ?? null)
          : input.simplesSistematica,
      ibsAliquota:
        input.ibsAliquota === undefined ? (current.ibsAliquota ?? null) : input.ibsAliquota,
      cbsAliquota:
        input.cbsAliquota === undefined ? (current.cbsAliquota ?? null) : input.cbsAliquota,
      pisAliquota:
        input.pisAliquota === undefined ? (current.pisAliquota ?? null) : input.pisAliquota,
      cofinsAliquota:
        input.cofinsAliquota === undefined
          ? (current.cofinsAliquota ?? null)
          : input.cofinsAliquota,
      csllAliquota:
        input.csllAliquota === undefined ? (current.csllAliquota ?? null) : input.csllAliquota,
      irrfAliquota:
        input.irrfAliquota === undefined ? (current.irrfAliquota ?? null) : input.irrfAliquota,
      inssAliquota:
        input.inssAliquota === undefined ? (current.inssAliquota ?? null) : input.inssAliquota,
      issRetidoPadrao:
        input.issRetidoPadrao === undefined
          ? (current.issRetidoPadrao ?? null)
          : input.issRetidoPadrao,
      createdAt: current.createdAt,
      updatedAt: now,
    } as unknown as NfseTaxSettingsRow
    const full = next as unknown as Record<string, unknown>
    const cur = current as unknown as Record<string, unknown>
    const extra: Array<[string, unknown, unknown]> = [
      ['simplesSistematica', input.simplesSistematica, cur['simplesSistematica']],
      ['ibsAliquota', input.ibsAliquota, cur['ibsAliquota']],
      ['cbsAliquota', input.cbsAliquota, cur['cbsAliquota']],
      ['pisAliquota', input.pisAliquota, cur['pisAliquota']],
      ['cofinsAliquota', input.cofinsAliquota, cur['cofinsAliquota']],
      ['csllAliquota', input.csllAliquota, cur['csllAliquota']],
      ['irrfAliquota', input.irrfAliquota, cur['irrfAliquota']],
      ['inssAliquota', input.inssAliquota, cur['inssAliquota']],
      ['issRetidoPadrao', input.issRetidoPadrao, cur['issRetidoPadrao']],
      ['prestadorCMun', input.prestadorCMun, cur['prestadorCMun']],
      ['prestadorUf', input.prestadorUf, cur['prestadorUf']],
      [
        'prestadorInscricaoMunicipal',
        input.prestadorInscricaoMunicipal,
        cur['prestadorInscricaoMunicipal'],
      ],
      ['prestadorLogradouro', input.prestadorLogradouro, cur['prestadorLogradouro']],
      ['prestadorNumero', input.prestadorNumero, cur['prestadorNumero']],
      ['prestadorComplemento', input.prestadorComplemento, cur['prestadorComplemento']],
      ['prestadorBairro', input.prestadorBairro, cur['prestadorBairro']],
      ['prestadorCep', input.prestadorCep, cur['prestadorCep']],
      ['prestadorMunicipio', input.prestadorMunicipio, cur['prestadorMunicipio']],
    ]
    for (const [key, incoming, prev] of extra) {
      full[key] = incoming === undefined ? (prev ?? null) : incoming
    }
    try {
      db.update(nfseTaxSettings).set(next).where(eq(nfseTaxSettings.id, current.id)).run()
    } catch (error) {
      // Banco sem colunas v25: regrava só o núcleo.
      if (error instanceof Error && /no such column/i.test(error.message)) {
        const core = {
          id: current.id,
          clientId: current.clientId,
          regimeTributario: next.regimeTributario,
          issAliquota: next.issAliquota,
          simplesAnexo: next.simplesAnexo,
          simplesFaixa: next.simplesFaixa,
          simplesAliquota: next.simplesAliquota,
          simplesParcelaDeducao: next.simplesParcelaDeducao,
          simplesFatorR: next.simplesFatorR,
          createdAt: next.createdAt,
          updatedAt: next.updatedAt,
        } as unknown as NfseTaxSettingsRow
        db.update(nfseTaxSettings).set(core).where(eq(nfseTaxSettings.id, current.id)).run()
        return map({ ...core, ...full } as unknown as NfseTaxSettingsRow)
      }
      throw error
    }
    return map(next)
  }

  const row = {
    id: randomUUID(),
    clientId: input.clientId,
    regimeTributario: input.regimeTributario ?? 'simples_nacional',
    issAliquota: input.issAliquota ?? null,
    simplesAnexo: input.simplesAnexo ?? null,
    simplesFaixa: input.simplesFaixa ?? null,
    simplesAliquota: input.simplesAliquota ?? null,
    simplesParcelaDeducao: input.simplesParcelaDeducao ?? null,
    simplesFatorR: input.simplesFatorR ?? null,
    simplesSistematica: input.simplesSistematica ?? null,
    ibsAliquota: input.ibsAliquota ?? null,
    cbsAliquota: input.cbsAliquota ?? null,
    pisAliquota: input.pisAliquota ?? null,
    cofinsAliquota: input.cofinsAliquota ?? null,
    csllAliquota: input.csllAliquota ?? null,
    irrfAliquota: input.irrfAliquota ?? null,
    inssAliquota: input.inssAliquota ?? null,
    issRetidoPadrao: input.issRetidoPadrao ?? null,
    prestadorCMun: input.prestadorCMun ?? null,
    prestadorUf: input.prestadorUf ?? null,
    prestadorInscricaoMunicipal: input.prestadorInscricaoMunicipal ?? null,
    prestadorLogradouro: input.prestadorLogradouro ?? null,
    prestadorNumero: input.prestadorNumero ?? null,
    prestadorComplemento: input.prestadorComplemento ?? null,
    prestadorBairro: input.prestadorBairro ?? null,
    prestadorCep: input.prestadorCep ?? null,
    prestadorMunicipio: input.prestadorMunicipio ?? null,
    createdAt: now,
    updatedAt: now,
  } as unknown as NfseTaxSettingsRow
  const fullRow = row as unknown as Record<string, unknown>
  fullRow['simplesSistematica'] = input.simplesSistematica ?? null
  fullRow['ibsAliquota'] = input.ibsAliquota ?? null
  fullRow['cbsAliquota'] = input.cbsAliquota ?? null
  fullRow['pisAliquota'] = input.pisAliquota ?? null
  fullRow['cofinsAliquota'] = input.cofinsAliquota ?? null
  fullRow['csllAliquota'] = input.csllAliquota ?? null
  fullRow['irrfAliquota'] = input.irrfAliquota ?? null
  fullRow['inssAliquota'] = input.inssAliquota ?? null
  fullRow['issRetidoPadrao'] = input.issRetidoPadrao ?? null
  fullRow['prestadorCMun'] = input.prestadorCMun ?? null
  fullRow['prestadorUf'] = input.prestadorUf ?? null
  fullRow['prestadorInscricaoMunicipal'] = input.prestadorInscricaoMunicipal ?? null
  fullRow['prestadorLogradouro'] = input.prestadorLogradouro ?? null
  fullRow['prestadorNumero'] = input.prestadorNumero ?? null
  fullRow['prestadorComplemento'] = input.prestadorComplemento ?? null
  fullRow['prestadorBairro'] = input.prestadorBairro ?? null
  fullRow['prestadorCep'] = input.prestadorCep ?? null
  fullRow['prestadorMunicipio'] = input.prestadorMunicipio ?? null
  try {
    db.insert(nfseTaxSettings).values(row).run()
  } catch (error) {
    if (error instanceof Error && /no such column/i.test(error.message)) {
      const core = {
        id: row.id,
        clientId: row.clientId,
        regimeTributario: row.regimeTributario,
        issAliquota: row.issAliquota,
        simplesAnexo: row.simplesAnexo,
        simplesFaixa: row.simplesFaixa,
        simplesAliquota: row.simplesAliquota,
        simplesParcelaDeducao: row.simplesParcelaDeducao,
        simplesFatorR: row.simplesFatorR,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      } as unknown as NfseTaxSettingsRow
      db.insert(nfseTaxSettings).values(core).run()
      return map({ ...core, ...fullRow } as unknown as NfseTaxSettingsRow)
    }
    throw error
  }
  return map(row)
}
