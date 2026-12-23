import type { AppDatabase } from '../db/database'
import {
  baixarXmlSvrs,
  sincronizarBloqueioSvrs,
  type BaixarXmlSvrsInput,
  type SvrsDownloadXmlResult,
} from './svrs-download-xml-client'
import {
  consumirPortal,
  portalBloqueadoAte,
  proximaConsultaSvrsPermitida,
  registrarBloqueioPortal,
  resolverIpPortal,
} from './repositories/dfe-portal-consumo'
import { registrarSucesso } from './repositories/dfe-orcamentos'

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
    sincronizarBloqueioSvrs(bloqueado)
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: `Portal SVRS bloqueado até ${bloqueado}.`,
      httpStatus: 0,
      bloqueadoAte: bloqueado,
    }
  }
  // Semáforo global por IP: uma consulta a cada 61–70 min, persistido no
  // orçamento. Retry, reinício ou segunda lane não furam a espera.
  const proxima = proximaConsultaSvrsPermitida(db)
  if (proxima !== null && agora < proxima) {
    const ate = new Date(proxima).toISOString()
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: `Intervalo mínimo entre consultas ao SVRS: próxima a partir de ${ate}.`,
      httpStatus: 0,
      bloqueadoAte: ate,
    }
  }
  const quota = consumirPortal(db, agora)
  if (!quota.permitido) {
    if (quota.bloqueadoAte) sincronizarBloqueioSvrs(quota.bloqueadoAte)
    return {
      status: 'bloqueado',
      xml: null,
      mensagem: quota.bloqueadoAte
        ? `Portal SVRS bloqueado até ${quota.bloqueadoAte}.`
        : 'Limite horário de consultas ao Portal SVRS atingido; aguardando a próxima janela.',
      httpStatus: 0,
      bloqueadoAte: quota.bloqueadoAte ?? null,
    }
  }
  const res = await baixarXmlSvrs(input)
  if (res.status === 'bloqueado') {
    // O portal recusou: registra o bloqueio escalonado no orçamento (lock
    // real, escalonando 1h→2h→4h→6h) e sincroniza o breaker em processo.
    const ip = resolverIpPortal()
    const bloqueadoAte = registrarBloqueioPortal(
      db,
      agora,
      60 * 60_000,
      res.mensagem ?? 'Bloqueio do Portal SVRS',
      undefined,
      ip,
    )
    sincronizarBloqueioSvrs(bloqueadoAte)
    return { ...res, bloqueadoAte }
  }
  // A resposta do portal não foi uma recusa: o escalonamento de recusas
  // reinicia para a próxima recusa.
  if (res.status !== 'erro') {
    registrarSucesso(db, {
      dimensao: 'svrs',
      chave: resolverIpPortal(),
      agoraIso: new Date(agora).toISOString(),
    })
  }
  return res
}
