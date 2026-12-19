import type { AppDatabase } from '../db/database'
import {
  baixarXmlSvrs,
  type BaixarXmlSvrsInput,
  type SvrsDownloadXmlResult,
} from './svrs-download-xml-client'
import {
  consumirPortal,
  portalBloqueadoAte,
  registrarBloqueioPortal,
} from './repositories/dfe-portal-consumo'

/**
 * Download no Portal SVRS com orçamento durável por IP.
 *
 * Junta as três defesas: breaker persistido (sobrevive a reinício), janela
 * conservadora de consultas e escalonamento do bloqueio quando o portal
 * recusa. Sem isso, cada empresa/reinício recomeçava a contagem e o IP
 * acumulava consultas até o portal bloquear.
 */
export async function baixarXmlSvrsComLimite(
  db: AppDatabase,
  input: BaixarXmlSvrsInput,
): Promise<SvrsDownloadXmlResult> {
  const agora = input.agoraMs ?? Date.now()
  const bloqueado = portalBloqueadoAte(db, agora)
  if (bloqueado) {
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: `Portal SVRS bloqueado até ${bloqueado}.`,
      httpStatus: 0,
    }
  }
  const quota = consumirPortal(db, agora)
  if (!quota.permitido) {
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: quota.bloqueadoAte
        ? `Portal SVRS bloqueado até ${quota.bloqueadoAte}.`
        : 'Limite horário de consultas ao Portal SVRS atingido; aguardando a próxima janela.',
      httpStatus: 0,
    }
  }
  const res = await baixarXmlSvrs(input)
  if (res.status === 'bloqueado') {
    registrarBloqueioPortal(db, agora, 60 * 60_000, res.mensagem ?? 'Bloqueio do Portal SVRS')
  }
  return res
}
