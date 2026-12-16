import type { AppDatabase } from '../db/database'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import type { DfeEvent } from './repositories/dfe-events'
import { efeitoDoEvento, statusAposEvento } from './dfe-status-policy'

export interface AbsorverEventoDfeInput {
  chaveAcesso: string
  tpEvento: string
  descricao?: string | null
  nsu?: string | null
  nSeqEvento?: string | null
  dataEvento?: string | null
  /** Documento-pai já conhecido (opcional: o vínculo é refeito pela chave). */
  dfeDocumentId?: string | null
  /**
   * Salva o XML do evento no acervo. Só é chamado quando o evento é novo
   * (nunca duplica arquivo em reentrega).
   */
  salvarXml?: () => Promise<{ relativePath: string; hash: string } | null>
}

export interface EventoDfeAbsorvido {
  novo: boolean
  xmlArquivado: boolean
  aplicado: boolean
  pendente: boolean
  ignorado: boolean
  /** Status do documento depois da absorção (null = documento ainda ausente). */
  statusDocumento: string | null
}

const VAZIO: EventoDfeAbsorvido = {
  novo: false,
  xmlArquivado: false,
  aplicado: false,
  pendente: false,
  ignorado: false,
  statusDocumento: null,
}

/**
 * Absorve um evento DF-e:
 * 1. grava em `dfe_events` (idempotente por chave|tipo|sequência);
 * 2. arquiva o XML uma única vez (quando o chamador fornece `salvarXml`);
 * 3. vincula ao documento-pai e aplica o efeito (cancelamento), ou fica
 *    `pendente` até a nota aparecer.
 */
export async function absorverEventoDfe(
  db: AppDatabase,
  input: AbsorverEventoDfeInput,
): Promise<EventoDfeAbsorvido> {
  const chave = String(input.chaveAcesso ?? '').replace(/\D/g, '')
  const tpEvento = String(input.tpEvento ?? '').trim()
  if (!/^\d{44}$/.test(chave) || !/^\d{6}$/.test(tpEvento)) return VAZIO

  const dedupeKey = `${chave}|${tpEvento}|${input.nSeqEvento ?? input.nsu ?? 'manual'}`
  let event = eventRepo.getByDedupeKey(db, dedupeKey)
  let novo = false
  let xmlArquivado = false
  if (!event) {
    let xmlPath: string | null = null
    if (input.salvarXml) {
      const saved = await input.salvarXml().catch(() => null)
      if (saved) {
        xmlPath = saved.relativePath
        xmlArquivado = true
      }
    }
    event = eventRepo.create(db, {
      dfeDocumentId: input.dfeDocumentId ?? null,
      chaveAcesso: chave,
      tpEvento,
      descricaoEvento: input.descricao ?? null,
      nsu: input.nsu ?? null,
      xmlPath,
      dataEvento: input.dataEvento ?? null,
      nSeqEvento: input.nSeqEvento ?? null,
      dedupeKey,
    })
    novo = true
  } else if (!event.xmlPath && input.salvarXml) {
    // Evento já indexado numa rodada anterior sem XML (falha de disco):
    // completa uma única vez, agora que o acervo está disponível.
    const saved = await input.salvarXml().catch(() => null)
    if (saved) {
      eventRepo.setXmlPath(db, event.id, saved.relativePath)
      event = { ...event, xmlPath: saved.relativePath }
      xmlArquivado = true
    }
  }
  const aplicacao = aplicarEventoDfe(db, event)
  return { novo, xmlArquivado, ...aplicacao }
}

/**
 * Aplica UM evento ao documento-pai. Sem documento, fica `pendente`; evento
 * sem efeito fiscal fica `ignorado`; cancelamento marca o documento como
 * CANCELADO respeitando estados terminais.
 */
export function aplicarEventoDfe(
  db: AppDatabase,
  evento: DfeEvent,
): Omit<EventoDfeAbsorvido, 'novo' | 'xmlArquivado'> {
  // Vínculo direto quando já existe; senão localiza pela chave (o evento pode
  // ter chegado antes do documento e o documento pode ter sido reindexado).
  const vinculo = evento.dfeDocumentId
    ? { id: evento.dfeDocumentId }
    : docRepo.getByChaveAnyCompany(db, evento.chaveAcesso)
  const doc = vinculo ? docRepo.getById(db, vinculo.id) : null
  if (!doc) {
    eventRepo.updateStatus(db, evento.id, 'pendente', null)
    return { aplicado: false, pendente: true, ignorado: false, statusDocumento: null }
  }
  if (!evento.dfeDocumentId || evento.dfeDocumentId !== doc.id) {
    eventRepo.linkDocument(db, evento.id, doc.id)
  }
  const efeito = efeitoDoEvento(evento.tpEvento, doc.modelo)
  if (!efeito) {
    eventRepo.updateStatus(db, evento.id, 'ignorado', null)
    return { aplicado: false, pendente: false, ignorado: true, statusDocumento: doc.status }
  }
  const { status, mudou } = statusAposEvento(doc.status, efeito)
  if (mudou) docRepo.updateStatus(db, doc.id, status)
  eventRepo.updateStatus(db, evento.id, 'aplicado', efeito)
  return { aplicado: true, pendente: false, ignorado: false, statusDocumento: status }
}

/** Reaplica todos os eventos de uma chave (idempotente) após a nota ser gravada. */
export function reaplicarEventosDaChave(
  db: AppDatabase,
  chaveAcesso: string,
): { aplicados: number; pendentes: number; ignorados: number } {
  let aplicados = 0
  let pendentes = 0
  let ignorados = 0
  for (const evento of eventRepo.listByChave(db, chaveAcesso)) {
    const r = aplicarEventoDfe(db, evento)
    if (r.aplicado) aplicados += 1
    else if (r.pendente) pendentes += 1
    else ignorados += 1
  }
  return { aplicados, pendentes, ignorados }
}

/**
 * Converge eventos pendentes de todo o acervo (limitado): aplica os que já
 * têm documento-pai. Roda nas rondas do Worker e ao fim de cada sync.
 */
export function reconciliarEventosPendentesDfe(
  db: AppDatabase,
  limite = 200,
): { aplicados: number; pendentes: number; ignorados: number } {
  let aplicados = 0
  let pendentes = 0
  let ignorados = 0
  for (const evento of eventRepo.listPendentes(db, limite)) {
    const r = aplicarEventoDfe(db, evento)
    if (r.aplicado) aplicados += 1
    else if (r.pendente) pendentes += 1
    else ignorados += 1
  }
  return { aplicados, pendentes, ignorados }
}
