import { and, desc, eq, isNotNull, isNull, notInArray, or, sql } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../database'
import { AppError } from '../../errors'
import { clients, nfseCollectedNotes, type NfseCollectedNoteRow } from '../schema'

/**
 * Tipo do documento arquivado no acervo NFS-e.
 * - `nfse`: documento fiscal NFS-e (único que aparece como nota).
 * - `evento`: cancelamento/substituição — referencia uma nota, nunca é nota.
 * - `outro`: DPS/resumo/XML que não é NFS-e.
 * - `indeterminado`: XML ilegível/ausente no disco (nunca escondido da lista).
 */
export type NfseCollectedTipoDocumento = 'nfse' | 'evento' | 'outro' | 'indeterminado'

/** Tipos que NUNCA aparecem na listagem de notas nem nos contadores. */
export const NFSE_TIPOS_FORA_DA_LISTA: readonly NfseCollectedTipoDocumento[] = ['evento', 'outro']

export interface NfseCollectedNote {
  id: string
  clientId: string
  /** Nome da empresa dona do acervo (preenchido nas listagens). */
  clientName?: string | null
  chaveAcesso: string
  numero: string | null
  competencia: string | null
  emitenteNome: string | null
  emitenteDocumento: string | null
  valorCentavos: number | null
  situacao: string
  xmlRelativePath: string | null
  pdfRelativePath: string | null
  xmlSha256: string | null
  pdfSha256: string | null
  direcao: 'entrada' | 'saida' | 'indefinida'
  pdfOrigem: 'oficial' | 'auxiliar' | null
  origem: string
  /** NULL = linha legada ainda não classificada (visível até a normalização). */
  tipoDocumento: NfseCollectedTipoDocumento | null
  createdAt: string
  updatedAt: string
}

export interface NfseCollectedNoteInput {
  clientId: string
  chaveAcesso: string
  numero?: string | null
  competencia?: string | null
  emitenteNome?: string | null
  emitenteDocumento?: string | null
  valorCentavos?: number | null
  situacao?: string
  xmlRelativePath?: string | null
  pdfRelativePath?: string | null
  xmlSha256?: string | null
  pdfSha256?: string | null
  direcao?: 'entrada' | 'saida' | 'indefinida'
  pdfOrigem?: 'oficial' | 'auxiliar' | null
  origem?: string
  tipoDocumento?: NfseCollectedTipoDocumento | null
}

function map(row: NfseCollectedNoteRow): NfseCollectedNote {
  return {
    id: row.id,
    clientId: row.clientId,
    chaveAcesso: row.chaveAcesso,
    numero: row.numero ?? null,
    competencia: row.competencia ?? null,
    emitenteNome: row.emitenteNome ?? null,
    emitenteDocumento: row.emitenteDocumento ?? null,
    valorCentavos: row.valorCentavos ?? null,
    situacao: row.situacao,
    xmlRelativePath: row.xmlRelativePath ?? null,
    pdfRelativePath: row.pdfRelativePath ?? null,
    xmlSha256: row.xmlSha256 ?? null,
    pdfSha256: row.pdfSha256 ?? null,
    direcao: (row.direcao as NfseCollectedNote['direcao']) ?? 'indefinida',
    pdfOrigem: (row.pdfOrigem as NfseCollectedNote['pdfOrigem']) ?? null,
    origem: row.origem,
    tipoDocumento: (row.tipoDocumento as NfseCollectedTipoDocumento | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Filtro da listagem: esconde evento/outro (não são notas). NULL (legado não
 * classificado) e `indeterminado` continuam visíveis — nunca esconder uma nota
 * real por falta de classificação.
 */
function visivelComoNota() {
  return or(
    isNull(nfseCollectedNotes.tipoDocumento),
    notInArray(nfseCollectedNotes.tipoDocumento, [...NFSE_TIPOS_FORA_DA_LISTA]),
  )
}

export function listByClient(db: AppDatabase, clientId: string): NfseCollectedNote[] {
  if (!clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  return db
    .select()
    .from(nfseCollectedNotes)
    .where(and(eq(nfseCollectedNotes.clientId, clientId), visivelComoNota()))
    .orderBy(desc(nfseCollectedNotes.competencia), desc(nfseCollectedNotes.createdAt))
    .all()
    .map(map)
}

/**
 * Acervo global (todas as empresas), com o nome da empresa de cada nota.
 * É a fonte da Central de notas sem seleção de empresa.
 */
export function listAll(db: AppDatabase): NfseCollectedNote[] {
  const nomes = new Map(
    db
      .select({ id: clients.id, name: clients.name })
      .from(clients)
      .all()
      .map((c) => [c.id, c.name] as const),
  )
  return db
    .select()
    .from(nfseCollectedNotes)
    .where(visivelComoNota())
    .orderBy(desc(nfseCollectedNotes.competencia), desc(nfseCollectedNotes.createdAt))
    .all()
    .map((row) => ({ ...map(row), clientName: nomes.get(row.clientId) ?? null }))
}

export interface NfseColetaContagens {
  todas: number
  entrada: number
  saida: number
  indefinida: number
}

/**
 * Contadores da aba NFS-e da Central (mesmo shape dos chips da tabela).
 * Barato (GROUP BY no índice de direção), independente da listagem completa.
 */
export function countByDirecao(db: AppDatabase, clientId?: string | null): NfseColetaContagens {
  const scope = clientId && clientId !== 'all' ? clientId : null
  const query = db
    .select({ direcao: nfseCollectedNotes.direcao, n: sql<number>`count(*)` })
    .from(nfseCollectedNotes)
    .where(
      scope ? and(eq(nfseCollectedNotes.clientId, scope), visivelComoNota()) : visivelComoNota(),
    )
    .groupBy(nfseCollectedNotes.direcao)
  const rows = query.all()
  const contagens: NfseColetaContagens = { todas: 0, entrada: 0, saida: 0, indefinida: 0 }
  for (const row of rows) {
    const total = Number(row.n)
    contagens.todas += total
    if (row.direcao === 'entrada' || row.direcao === 'saida') {
      contagens[row.direcao] += total
    } else {
      contagens.indefinida += total
    }
  }
  return contagens
}

export function getByChave(
  db: AppDatabase,
  clientId: string,
  chaveAcesso: string,
): NfseCollectedNote | null {
  const row = db
    .select()
    .from(nfseCollectedNotes)
    .where(
      and(
        eq(nfseCollectedNotes.clientId, clientId),
        eq(nfseCollectedNotes.chaveAcesso, chaveAcesso),
      ),
    )
    .get()
  return row ? map(row) : null
}

export function getById(db: AppDatabase, id: string): NfseCollectedNote | null {
  if (!id) throw new AppError('VALIDATION', 'id obrigatorio')
  const row = db.select().from(nfseCollectedNotes).where(eq(nfseCollectedNotes.id, id)).get()
  return row ? map(row) : null
}

export function upsert(db: AppDatabase, input: NfseCollectedNoteInput): NfseCollectedNote {
  if (!input.clientId) throw new AppError('VALIDATION', 'clientId obrigatorio')
  if (!input.chaveAcesso) throw new AppError('VALIDATION', 'chave de acesso obrigatoria')
  const now = new Date().toISOString()
  const current = getByChave(db, input.clientId, input.chaveAcesso)
  // Guarda de tipo: uma linha de evento nunca sobrescreve uma nota (nem o
  // contrário é bloqueado: a nota pode reparar uma linha de evento legada).
  if (current?.tipoDocumento === 'nfse' && input.tipoDocumento === 'evento') {
    throw new AppError('VALIDATION', 'Evento NFS-e não pode sobrescrever uma nota do acervo')
  }
  if (current) {
    const next: NfseCollectedNoteRow = {
      id: current.id,
      clientId: current.clientId,
      chaveAcesso: current.chaveAcesso,
      numero: input.numero === undefined ? current.numero : input.numero,
      competencia: input.competencia === undefined ? current.competencia : input.competencia,
      emitenteNome: input.emitenteNome === undefined ? current.emitenteNome : input.emitenteNome,
      emitenteDocumento:
        input.emitenteDocumento === undefined ? current.emitenteDocumento : input.emitenteDocumento,
      valorCentavos:
        input.valorCentavos === undefined ? current.valorCentavos : input.valorCentavos,
      situacao: input.situacao ?? current.situacao,
      xmlRelativePath:
        input.xmlRelativePath === undefined ? current.xmlRelativePath : input.xmlRelativePath,
      pdfRelativePath:
        input.pdfRelativePath === undefined ? current.pdfRelativePath : input.pdfRelativePath,
      xmlSha256: input.xmlSha256 === undefined ? current.xmlSha256 : input.xmlSha256,
      pdfSha256: input.pdfSha256 === undefined ? current.pdfSha256 : input.pdfSha256,
      direcao: input.direcao ?? current.direcao ?? 'indefinida',
      pdfOrigem: input.pdfOrigem === undefined ? current.pdfOrigem : input.pdfOrigem,
      origem: input.origem ?? current.origem,
      tipoDocumento:
        input.tipoDocumento === undefined ? current.tipoDocumento : input.tipoDocumento,
      createdAt: current.createdAt,
      updatedAt: now,
    }
    db.update(nfseCollectedNotes).set(next).where(eq(nfseCollectedNotes.id, current.id)).run()
    return map(next)
  }

  const row: NfseCollectedNoteRow = {
    id: randomUUID(),
    clientId: input.clientId,
    chaveAcesso: input.chaveAcesso,
    numero: input.numero ?? null,
    competencia: input.competencia ?? null,
    emitenteNome: input.emitenteNome ?? null,
    emitenteDocumento: input.emitenteDocumento ?? null,
    valorCentavos: input.valorCentavos ?? null,
    situacao: input.situacao ?? 'coletada',
    xmlRelativePath: input.xmlRelativePath ?? null,
    pdfRelativePath: input.pdfRelativePath ?? null,
    xmlSha256: input.xmlSha256 ?? null,
    pdfSha256: input.pdfSha256 ?? null,
    direcao: input.direcao ?? 'indefinida',
    pdfOrigem: input.pdfOrigem ?? null,
    origem: input.origem ?? 'import',
    tipoDocumento: input.tipoDocumento ?? null,
    createdAt: now,
    updatedAt: now,
  }
  db.insert(nfseCollectedNotes).values(row).run()
  return map(row)
}

/**
 * Linhas legadas ainda sem tipo (NULL) que têm XML arquivado para classificar.
 * A normalização lê o XML no disco e grava o tipo; linhas sem XML já nascem
 * 'nfse' na migração v47 e não entram aqui.
 */
export function listPendentesClassificacao(db: AppDatabase, limite = 50): NfseCollectedNote[] {
  const teto = Number.isFinite(limite) && limite > 0 ? Math.floor(limite) : 50
  return db
    .select()
    .from(nfseCollectedNotes)
    .where(
      and(isNull(nfseCollectedNotes.tipoDocumento), isNotNull(nfseCollectedNotes.xmlRelativePath)),
    )
    .orderBy(nfseCollectedNotes.createdAt)
    .limit(teto)
    .all()
    .map(map)
}

export function setTipoDocumento(
  db: AppDatabase,
  id: string,
  tipoDocumento: NfseCollectedTipoDocumento,
): void {
  db.update(nfseCollectedNotes)
    .set({ tipoDocumento, updatedAt: new Date().toISOString() })
    .where(eq(nfseCollectedNotes.id, id))
    .run()
}

export function remove(db: AppDatabase, id: string): { deleted: true } {
  const current = db.select().from(nfseCollectedNotes).where(eq(nfseCollectedNotes.id, id)).get()
  if (!current) throw new AppError('NOT_FOUND', 'Nota coletada nao encontrada')
  db.delete(nfseCollectedNotes).where(eq(nfseCollectedNotes.id, id)).run()
  return { deleted: true }
}
