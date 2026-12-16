import type { AppDatabase } from '../../db/database'
import * as coletasRepo from '../../db/repositories/nfse-collected-notes'
import * as eventosRepo from '../../db/repositories/nfse-events'
import type { NfseEvent } from '../../db/repositories/nfse-events'
import { sha256Hex } from '../../files/storage'
import { situacaoAposEvento } from '../domain/status-nfse'
import {
  buildNfseEventoRelativePath,
  storeCanonicalFile,
} from '../infrastructure/canonical-file-store'
import type { NfseEventoConsultado } from '../infrastructure/sefin-adapter'

export interface EventoAbsorvido {
  /** Evento visto pela primeira vez (linha criada). */
  novo: boolean
  /** XML do evento arquivado no acervo nesta chamada. */
  xmlArquivado: boolean
  /** Efeito aplicado à nota-pai (ou já consistente com ela). */
  aplicado: boolean
  /** Nota-pai ainda ausente: fica pendente para reaplicação. */
  pendente: boolean
}

export interface AbsorverEventoInput {
  clientId: string
  clientFolder: string
  evento: NfseEventoConsultado
  /** XML do evento em claro (para arquivamento). */
  xml?: Buffer | null
  root?: string | null
  /** Competência usada quando a nota-pai ainda não existe. */
  competenciaFallback: string
}

function competenciaValida(value: string | null | undefined): string | null {
  return value && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(value) ? value : null
}

/** Chave de identidade: Id do evento quando existe; senão chave+tipo+sequência. */
function dedupeKey(
  evento: Pick<NfseEventoConsultado, 'idEvento' | 'chaveNfse' | 'tpEvento' | 'sequencia'>,
): string {
  if (evento.idEvento) return evento.idEvento
  return `${evento.chaveNfse ?? ''}|${evento.tpEvento ?? ''}|${evento.sequencia ?? ''}`
}

/**
 * Absorve um evento NFS-e:
 * 1. grava em `nfse_events` (idempotente por Id do evento);
 * 2. arquiva o XML em `.../{ENTRADA|SAIDA}/EVENTOS/` (uma vez só);
 * 3. aplica a situação à nota-pai, se ela existir; senão fica `pendente`.
 *
 * Evento nunca vira nota em `nfse_collected_notes`.
 */
export async function absorverEventoNfse(
  db: AppDatabase,
  input: AbsorverEventoInput,
): Promise<EventoAbsorvido> {
  const chave = (input.evento.chaveNfse ?? '').trim()
  const vazio: EventoAbsorvido = {
    novo: false,
    xmlArquivado: false,
    aplicado: false,
    pendente: false,
  }
  if (!/^[0-9A-Za-z]{50}$/.test(chave)) return vazio

  const { event, created } = eventosRepo.createIfAbsent(db, {
    clientId: input.clientId,
    chaveNfse: chave,
    dedupeKey: dedupeKey(input.evento),
    idEvento: input.evento.idEvento,
    tipoEvento: input.evento.tpEvento,
    nSeqEvento: input.evento.sequencia,
    descricao: input.evento.descricao,
    dataEvento: input.evento.dataEvento,
    efeito: input.evento.situacao,
    status: 'pendente',
    nsu:
      input.evento.nsu === null || input.evento.nsu === undefined ? null : String(input.evento.nsu),
  })

  let xmlArquivado = false
  if (!event.xmlRelativePath && input.xml && input.root) {
    const pai = coletasRepo.getByChave(db, input.clientId, chave)
    const competencia =
      competenciaValida(pai?.competencia) ??
      competenciaValida(input.competenciaFallback) ??
      new Date().toISOString().slice(0, 7)
    const relativePath = buildNfseEventoRelativePath({
      clientFolder: input.clientFolder,
      competencia,
      chaveNfse: chave,
      tpEvento: input.evento.tpEvento,
      sequencia: input.evento.sequencia,
      direcao: pai?.direcao === 'saida' ? 'saidas' : 'entradas',
    })
    const stored = await storeCanonicalFile(input.root, relativePath, input.xml)
    eventosRepo.setXmlDocument(db, event.id, stored.relativePath, sha256Hex(input.xml))
    xmlArquivado = true
  }

  const aplicacao = aplicarEventoNaNota(db, event)
  return {
    novo: created,
    xmlArquivado,
    aplicado: aplicacao.aplicado,
    pendente: aplicacao.pendente,
  }
}

interface AplicacaoEvento {
  aplicado: boolean
  pendente: boolean
}

/**
 * Aplica UM evento à nota-pai. Sem nota-pai (ou com a chave ocupada por linha
 * que não é nota), fica `pendente`; sem efeito comprovado, `ignorado`.
 */
export function aplicarEventoNaNota(db: AppDatabase, evento: NfseEvent): AplicacaoEvento {
  // Evento informativo (manifestação, análise fiscal) nunca altera a nota e
  // não precisa esperar a nota-pai: nasce resolvido.
  if (!evento.efeito) {
    eventosRepo.updateStatus(db, evento.id, 'ignorado')
    return { aplicado: false, pendente: false }
  }
  const nota = coletasRepo.getByChave(db, evento.clientId, evento.chaveNfse)
  if (!nota || nota.tipoDocumento === 'evento' || nota.tipoDocumento === 'outro') {
    eventosRepo.updateStatus(db, evento.id, 'pendente')
    return { aplicado: false, pendente: true }
  }
  const { situacao, mudou } = situacaoAposEvento(nota.situacao, evento.efeito)
  if (mudou) {
    coletasRepo.upsert(db, {
      clientId: evento.clientId,
      chaveAcesso: evento.chaveNfse,
      situacao,
    })
  }
  eventosRepo.updateStatus(db, evento.id, 'aplicado')
  return { aplicado: true, pendente: false }
}

/**
 * Reaplica TODOS os eventos de uma nota (não só pendentes) sempre que ela é
 * gravada: cobre evento que chegou antes da nota, nota recriada e re-coleta.
 * Idempotente e ordenado.
 */
export function reaplicarEventosDaNota(
  db: AppDatabase,
  clientId: string,
  chaveNfse: string,
): { aplicados: number; pendentes: number } {
  let aplicados = 0
  let pendentes = 0
  for (const evento of eventosRepo.listByChave(db, clientId, chaveNfse)) {
    const r = aplicarEventoNaNota(db, evento)
    if (r.aplicado) aplicados += 1
    if (r.pendente) pendentes += 1
  }
  return { aplicados, pendentes }
}

/**
 * Varre eventos pendentes de todo o acervo (limitado) e aplica os que já têm
 * nota-pai. Chamado na ronda do Worker para convergir status sem depender de
 * nova coleta da chave.
 */
export function reconciliarEventosPendentes(
  db: AppDatabase,
  limite = 200,
  clientId?: string | null,
): { aplicados: number; pendentes: number; ignorados: number } {
  let aplicados = 0
  let pendentes = 0
  let ignorados = 0
  for (const evento of eventosRepo.listPendentes(db, limite, clientId)) {
    const r = aplicarEventoNaNota(db, evento)
    if (r.aplicado) aplicados += 1
    else if (r.pendente) pendentes += 1
    else ignorados += 1
  }
  return { aplicados, pendentes, ignorados }
}
