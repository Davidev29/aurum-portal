import fs from 'node:fs/promises'
import type { AppDatabase } from '../../db/database'
import * as coletasRepo from '../../db/repositories/nfse-collected-notes'
import type { NfseCollectedTipoDocumento } from '../../db/repositories/nfse-collected-notes'
import { getClient } from '../../db/repositories/clients'
import { resolveVerified } from '../../files/storage'
import {
  classificarDocumentoNfseXml,
  type NfseDocumentoClassificado,
} from '../domain/documento-nfse'
import { absorverEventoNfse } from './eventos-nfse'

export interface NormalizacaoAcervoResultado {
  /** Linhas legadas examinadas nesta rodada. */
  analisados: number
  notas: number
  eventos: number
  outros: number
  /** XML ausente/ilegível no disco: continua visível, nunca escondido. */
  indeterminados: number
  /** Situações de nota-pai atualizadas por eventos legados. */
  situacoesAplicadas: number
  /** Eventos legados indexados na tabela própria `nfse_events`. */
  eventosAbsorvidos: number
  /**
   * Linhas de evento cuja chave é a de uma nota (colisão legada): o evento
   * ocupou o lugar da nota no índice. Contado para a trilha — a recuperação
   * do XML real é decisão separada.
   */
  colisoesSuspeitas: number
}

function competenciaCorrente(): string {
  return new Date().toISOString().slice(0, 7)
}

/**
 * Classifica linhas legadas do acervo NFS-e (tipo_documento NULL) lendo o XML
 * arquivado. Eventos deixam de aparecer como nota na listagem, são indexados em
 * `nfse_events` e, quando a nota-pai existe, atualizam a situação.
 *
 * Best-effort e limitada por rodada: arquivo ausente vira `indeterminado` (a
 * linha continua visível) e falha de uma linha nunca interrompe as demais.
 */
export async function normalizarTiposDocumentoNfse(
  db: AppDatabase,
  root: string,
  limite = 50,
): Promise<NormalizacaoAcervoResultado> {
  const resultado: NormalizacaoAcervoResultado = {
    analisados: 0,
    notas: 0,
    eventos: 0,
    outros: 0,
    indeterminados: 0,
    situacoesAplicadas: 0,
    eventosAbsorvidos: 0,
    colisoesSuspeitas: 0,
  }
  const pastas = new Map<string, string>()
  const pastaDoCliente = (clientId: string): string => {
    if (!pastas.has(clientId)) pastas.set(clientId, getClient(db, clientId)?.name ?? 'Cliente')
    return pastas.get(clientId)!
  }

  for (const row of coletasRepo.listPendentesClassificacao(db, limite)) {
    if (!row.xmlRelativePath) continue
    let tipo: NfseCollectedTipoDocumento
    let documento: NfseDocumentoClassificado | null = null
    let xmlTexto: string | null = null
    try {
      const absolute = await resolveVerified(root, row.xmlRelativePath)
      xmlTexto = await fs.readFile(absolute, 'utf8')
      documento = classificarDocumentoNfseXml(xmlTexto)
      tipo = documento.tipo === 'nfse' ? 'nfse' : documento.tipo === 'evento' ? 'evento' : 'outro'
    } catch {
      // Arquivo sumiu, caminho inválido ou XML ilegível: não dá para provar
      // que é evento. Mantém visível como indeterminado em vez de esconder.
      tipo = 'indeterminado'
    }
    // Grava o tipo ANTES de aplicar evento: a própria linha nunca é tratada
    // como "nota-pai" de si mesma (colisão evento × nota).
    coletasRepo.setTipoDocumento(db, row.id, tipo)
    resultado.analisados += 1
    if (tipo === 'nfse') resultado.notas += 1
    else if (tipo === 'evento') resultado.eventos += 1
    else if (tipo === 'outro') resultado.outros += 1
    else resultado.indeterminados += 1

    if (documento?.tipo === 'evento' && xmlTexto) {
      if (documento.evento?.chaveNfse === row.chaveAcesso) resultado.colisoesSuspeitas += 1
      const xml = Buffer.from(xmlTexto, 'utf8')
      const absorvido = await absorverEventoNfse(db, {
        clientId: row.clientId,
        clientFolder: pastaDoCliente(row.clientId),
        evento: documento.evento ?? {
          idEvento: null,
          chaveNfse: row.chaveAcesso,
          tpEvento: null,
          sequencia: null,
          descricao: null,
          dataEvento: null,
          situacao: null,
        },
        xml,
        root,
        competenciaFallback: row.competencia ?? competenciaCorrente(),
      }).catch(() => null)
      if (absorvido?.aplicado) resultado.situacoesAplicadas += 1
      if (absorvido?.novo) resultado.eventosAbsorvidos += 1
    }
  }
  return resultado
}
