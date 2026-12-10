'use client'

import { aurumBitPortal } from './api'
import { dfeSaidasRunNow, dfeSync, dfeSyncAll, type DfeProgressEvent } from './dfe-api'
import { nfseApi } from './nfse-api'
import { useDfeSyncStore, type DfeCnpjSyncTrackerItem } from './dfe-sync-store'
import { useBuscaNotasStore } from './busca-notas-store'

/**
 * Orquestrador "Buscar novas notas" — todos os modelos, entrada e saída
 * disponíveis:
 *   1. NF-e (55) pela distribuição DF-e (entrada; a saída vem do portal);
 *   2. CT-e (57/67) pela distribuição própria do serviço;
 *   3. NFS-e pelo ADN Contribuintes (tomadas e prestadas);
 *   4. Emitidas (SAÍDA) pelo portal SEFAZ/DT-e.
 *
 * Roda no módulo, fora do ciclo de vida da tela: navegar para outra rota não
 * cancela nem esconde o acompanhamento (o dock no AppShell lê o store). Falha
 * de um passo nunca derruba os demais.
 */

const PASSOS = [
  { id: 'nfe' as const, label: 'NF-e (55)' },
  { id: 'cte' as const, label: 'CT-e (57)' },
  { id: 'nfse' as const, label: 'NFS-e' },
  { id: 'saida' as const, label: 'Emitidas (saída)' },
]

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err ?? 'Falha inesperada')
}

let running: Promise<void> | null = null

/** true enquanto uma busca global está em andamento. */
export function isBuscaNotasRunning(): boolean {
  return running !== null
}

export function buscarNovasNotas(): Promise<void> {
  if (running) return running
  running = executar().finally(() => {
    running = null
  })
  return running
}

async function executar(): Promise<void> {
  const busca = useBuscaNotasStore.getState()
  const pipeline = useDfeSyncStore.getState()
  busca.iniciar(PASSOS)

  const portal = aurumBitPortal()
  const clients = await portal.clients
    .list({ includePartners: true })
    .then((list) => list.filter((client) => client.status === 'active'))
    .catch(() => [])
  const pjClients = clients.filter((client) => onlyDigits(client.document).length === 14)

  // -------------------------------------------------------------------------
  // 1. NF-e (55) — distribuição DF-e para todos os e-CNPJ.
  // -------------------------------------------------------------------------
  busca.iniciarPasso('nfe')
  const initialTrackers: DfeCnpjSyncTrackerItem[] = pjClients.map((client, index) => ({
    companyId: client.id,
    companyName: client.name,
    cnpj: onlyDigits(client.document),
    state: index === 0 ? 'consulting' : 'waiting',
    qtdDocumentos: 0,
    qtdEventos: 0,
    statusDetail:
      index === 0 ? 'Iniciando handshake mTLS com a SEFAZ…' : 'Aguardando vez no lote mTLS…',
  }))
  pipeline.begin(initialTrackers, {
    totalCompanies: initialTrackers.length,
    processedCompanies: 0,
    totalLocated: 0,
    totalSaved: 0,
  })

  try {
    const result = await dfeSyncAll({
      ambiente: 'producao',
      companies: clients.map((c) => ({ id: c.id, name: c.name, document: c.document })),
      onProgress: (ev: DfeProgressEvent) => {
        useDfeSyncStore.getState().applyProgress(ev)
        useBuscaNotasStore.getState().registrar({
          companyId: ev.companyId ?? ev.currentCompanyId,
          nome: ev.companyName ?? ev.currentCompanyName,
          cnpj: ev.cnpj ?? ev.currentCnpj,
        })
      },
    })
    const items = (result.results ?? []).map((r) => ({
      companyId: r.companyId,
      companyName: r.companyName || r.cnpj,
      cnpj: onlyDigits(r.cnpj),
      state: (r.status === 'no_certificate'
        ? 'no_certificate'
        : r.status === 'throttled' || r.cStat === '656'
          ? 'throttled'
          : r.status === 'error' || r.erro
            ? 'error'
            : 'completed') as DfeCnpjSyncTrackerItem['state'],
      cStat: r.cStat,
      qtdDocumentos: r.qtdDocumentos ?? 0,
      qtdEventos: r.qtdEventos ?? 0,
      statusDetail: r.erro ?? undefined,
    }))
    useDfeSyncStore.getState().finish({
      items: items.length > 0 ? items : undefined,
      totals: {
        totalCompanies: result.totalCompanies || initialTrackers.length,
        processedCompanies: result.totalCompanies || initialTrackers.length,
        totalLocated: result.totalLocated,
        totalSaved: result.totalSaved,
      },
    })
    for (const r of result.results ?? []) {
      useBuscaNotasStore.getState().registrar({
        companyId: r.companyId,
        nome: r.companyName,
        cnpj: r.cnpj,
        modelo: 'nfe',
        notas: r.qtdDocumentos ?? 0,
        erro:
          r.status === 'error' || r.erro
            ? (r.erro ?? 'Falha na consulta')
            : r.status === 'no_certificate'
              ? 'Sem certificado e-CNPJ'
              : undefined,
      })
    }
    busca.concluirPasso('nfe', {
      notas: result.totalSaved,
      mensagem: `${result.totalCompanies} empresa(s) · ${result.totalSaved} XML(s)`,
    })
  } catch (err) {
    useDfeSyncStore.getState().fail(errorMessage(err))
    busca.concluirPasso('nfe', { ok: false, mensagem: errorMessage(err) })
  }
  useDfeSyncStore.getState().scheduleDismiss(8000)

  // -------------------------------------------------------------------------
  // 2. CT-e (57/67) — distribuição própria do serviço, por empresa.
  // -------------------------------------------------------------------------
  busca.iniciarPasso('cte')
  let cteNotas = 0
  let cteErros = 0
  for (const client of pjClients) {
    const cnpj = onlyDigits(client.document)
    try {
      const res = (await dfeSync({
        companyId: client.id,
        cnpj,
        ambiente: 'producao',
        servico: 'cte',
      })) as
        { qtdDocumentos?: number; qtdEventos?: number; erro?: string; cStat?: string } | undefined
      const qtd = res?.qtdDocumentos ?? 0
      cteNotas += qtd
      if (res?.erro) cteErros += 1
      useBuscaNotasStore.getState().registrar({
        companyId: client.id,
        nome: client.name,
        cnpj,
        modelo: 'cte',
        notas: qtd,
        erro: res?.erro,
      })
    } catch (err) {
      cteErros += 1
      useBuscaNotasStore.getState().registrar({
        companyId: client.id,
        nome: client.name,
        cnpj,
        modelo: 'cte',
        erro: errorMessage(err),
      })
    }
  }
  busca.concluirPasso('cte', {
    notas: cteNotas,
    ok: cteErros === 0 || cteNotas > 0,
    mensagem: `${pjClients.length} empresa(s) · ${cteNotas} documento(s)${cteErros ? ` · ${cteErros} falha(s)` : ''}`,
  })

  // -------------------------------------------------------------------------
  // 3. NFS-e — ADN Contribuintes para todas as empresas (tomadas + prestadas).
  // -------------------------------------------------------------------------
  busca.iniciarPasso('nfse')
  try {
    const api = nfseApi()
    const buscarTodas = api.coletas.buscarTodas
    if (typeof buscarTodas !== 'function') {
      busca.concluirPasso('nfse', { ok: false, mensagem: 'Recurso indisponível nesta versão' })
    } else {
      const round = (await buscarTodas()) as {
        ran?: boolean
        reason?: string
        novas?: number
        atualizadas?: number
        encontradas?: number
        empresasConsultadas?: number
        empresasErro?: number
        perCompany?: Array<{
          companyId: string
          companyName: string
          outcome: string
          novas?: number
          message?: string
        }>
      }
      for (const item of round.perCompany ?? []) {
        useBuscaNotasStore.getState().registrar({
          companyId: item.companyId,
          nome: item.companyName,
          modelo: 'nfse',
          notas: item.novas ?? 0,
          erro: item.outcome === 'erro' ? (item.message ?? 'Falha na coleta NFS-e') : undefined,
        })
      }
      busca.concluirPasso('nfse', {
        notas: round.novas ?? 0,
        ok: round.ran !== false,
        mensagem:
          round.ran === false
            ? (round.reason ?? 'Passo NFS-e não executou')
            : `${round.empresasConsultadas ?? 0} empresa(s) · ${round.novas ?? 0} nova(s)`,
      })
    }
  } catch (err) {
    busca.concluirPasso('nfse', { ok: false, mensagem: errorMessage(err) })
  }

  // -------------------------------------------------------------------------
  // 4. Emitidas (SAÍDA) via portal DT-e, quando disponível.
  // -------------------------------------------------------------------------
  busca.iniciarPasso('saida')
  try {
    const res = (await dfeSaidasRunNow({ maxPortalPerTick: 2, maxChaves: 2 })) as
      | {
          ok?: boolean
          skipped?: string
          tick?: {
            documentsCollected?: number
            errors?: string[]
            outcomes?: Array<{
              companyId: string
              cnpj: string
              competencia: string
              kind: string
              detail: string
            }>
          }
          chaves?: {
            baixados?: number
            portal?: number
            erros?: number
            outcomes?: Array<{ id: string; chaveAcesso: string; status: string }>
          }
        }
      | undefined
    if (!res || res.ok === false) {
      busca.concluirPasso('saida', {
        ok: false,
        mensagem: res?.skipped ?? 'Worker de emitidas indisponível',
      })
    } else {
      for (const outcome of res.tick?.outcomes ?? []) {
        useBuscaNotasStore.getState().registrar({
          companyId: outcome.companyId,
          cnpj: outcome.cnpj,
          modelo: 'saida',
          erro:
            outcome.kind.includes('erro') || outcome.kind === 'intervencao'
              ? outcome.detail
              : undefined,
        })
      }
      const notas = (res.tick?.documentsCollected ?? 0) + (res.chaves?.baixados ?? 0)
      busca.concluirPasso('saida', {
        notas,
        mensagem: `${notas} documento(s) · ${res.chaves?.portal ?? 0} no portal`,
      })
    }
  } catch (err) {
    busca.concluirPasso('saida', { ok: false, mensagem: errorMessage(err) })
  }

  useBuscaNotasStore.getState().finalizar()
}
