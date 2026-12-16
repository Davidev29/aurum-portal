'use client'

import { aurumBitPortal } from './api'
import { dfeSaidasRunNow, dfeSync, dfeSyncAll, type DfeProgressEvent } from './dfe-api'
import { nfseApi } from './nfse-api'
import { useDfeSyncStore, type DfeCnpjSyncTrackerItem } from './dfe-sync-store'
import { useBuscaNotasStore, type BuscaModelo } from './busca-notas-store'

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
 *
 * As opções permitem restringir a execução a UMA empresa, a um subconjunto de
 * modelos e a um período. Sem opções o comportamento é o de sempre (todas as
 * empresas, todos os passos).
 */

const PASSOS = [
  { id: 'nfe' as const, label: 'NF-e (55)' },
  { id: 'cte' as const, label: 'CT-e (57)' },
  { id: 'nfse' as const, label: 'NFS-e' },
  { id: 'saida' as const, label: 'Emitidas (saída)' },
]

export interface BuscaNotasOpcoes {
  /** Restringe a coleta a uma empresa (id do cliente). Omitido = todas. */
  companyId?: string | null
  /** Modelos desejados; omitido = todos os passos acima. */
  modelos?: BuscaModelo[]
  /** Período AAAA-MM aplicado onde a SEFAZ/ADN aceita filtro (NFS-e). */
  periodo?: { from: string; to: string } | null
}

function onlyDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err ?? 'Falha inesperada')
}

function normalizarPeriodo(
  periodo: BuscaNotasOpcoes['periodo'],
): { periodoInicio: string; periodoFim: string } | null {
  if (!periodo?.from || !periodo?.to) return null
  const inicio = periodo.from.slice(0, 7)
  const fim = periodo.to.slice(0, 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(inicio) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(fim)) return null
  return { periodoInicio: inicio, periodoFim: fim }
}

let running: Promise<void> | null = null

/** true enquanto uma busca (global ou por empresa) está em andamento. */
export function isBuscaNotasRunning(): boolean {
  return running !== null
}

export function buscarNovasNotas(opcoes?: BuscaNotasOpcoes): Promise<void> {
  if (running) return running
  running = executar(opcoes).finally(() => {
    running = null
  })
  return running
}

interface EmpresaBusca {
  id: string
  name: string
  document: string | null
  status?: string
}

async function executar(opcoes?: BuscaNotasOpcoes): Promise<void> {
  const busca = useBuscaNotasStore.getState()
  const pipeline = useDfeSyncStore.getState()
  const companyId = opcoes?.companyId || null
  const modelos = new Set<BuscaModelo>(
    opcoes?.modelos && opcoes.modelos.length > 0
      ? opcoes.modelos
      : (PASSOS.map((p) => p.id) as BuscaModelo[]),
  )
  const periodo = normalizarPeriodo(opcoes?.periodo ?? null)
  const passos = PASSOS.filter((passo) => modelos.has(passo.id))

  const portal = aurumBitPortal()
  const clients = await portal.clients
    .list({ includePartners: true })
    .then((list) => list as EmpresaBusca[])
    .catch(() => [] as EmpresaBusca[])
  const clientesAtivos = clients.filter((client) => client.status === 'active')
  const pjClients = clientesAtivos.filter((client) => onlyDigits(client.document).length === 14)
  const alvo = companyId ? (clients.find((client) => client.id === companyId) ?? null) : null
  // NF-e aceita qualquer cliente com e-CNPJ resolvível (inclusive MEI/PF com
  // certificado de CNPJ); CT-e/NFS-e iteram as empresas PJ de CNPJ.
  const empresasNfe = alvo ? [alvo] : clientesAtivos
  const empresas = alvo ? [alvo] : pjClients
  const escopo = alvo ? alvo.name : 'todas as empresas'

  busca.iniciar(passos, { escopo })

  // -------------------------------------------------------------------------
  // 1. NF-e (55/65) — distribuição DF-e.
  // -------------------------------------------------------------------------
  if (modelos.has('nfe')) {
    busca.iniciarPasso('nfe')
    const initialTrackers: DfeCnpjSyncTrackerItem[] = empresas.map((client, index) => ({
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
        companyId: alvo?.id,
        companies: empresasNfe.map((c) => ({
          id: c.id,
          name: c.name,
          document: c.document ?? '',
        })),
        onProgress: (ev: DfeProgressEvent) => {
          useDfeSyncStore.getState().applyProgress(ev)
          useBuscaNotasStore.getState().registrar({
            companyId: ev.companyId ?? ev.currentCompanyId,
            nome: ev.companyName ?? ev.currentCompanyName,
            cnpj: ev.cnpj ?? ev.currentCnpj,
          })
          const salvo = ev.savedCount ?? ev.locatedCount
          if (typeof salvo === 'number') {
            useBuscaNotasStore.getState().atualizarPasso('nfe', { notas: salvo })
          }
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
  }

  // -------------------------------------------------------------------------
  // 2. CT-e (57/67) — distribuição própria do serviço, por empresa.
  // -------------------------------------------------------------------------
  if (modelos.has('cte')) {
    busca.iniciarPasso('cte')
    let cteNotas = 0
    let cteErros = 0
    for (const client of empresas) {
      const cnpj = onlyDigits(client.document)
      if (cnpj.length !== 14) continue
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
      useBuscaNotasStore.getState().atualizarPasso('cte', { notas: cteNotas })
    }
    busca.concluirPasso('cte', {
      notas: cteNotas,
      ok: cteErros === 0 || cteNotas > 0,
      mensagem: `${empresas.length} empresa(s) · ${cteNotas} documento(s)${cteErros ? ` · ${cteErros} falha(s)` : ''}`,
    })
  }

  // -------------------------------------------------------------------------
  // 3. NFS-e — ADN Contribuintes (tomadas + prestadas).
  // Com empresa e/ou período, consulta empresa a empresa com o filtro do ADN;
  // sem filtro, usa a ronda do Worker (mais barata para o lote inteiro).
  // -------------------------------------------------------------------------
  if (modelos.has('nfse')) {
    busca.iniciarPasso('nfse')
    try {
      const api = nfseApi()
      const porEmpresa = Boolean(alvo || periodo)
      const buscarFn = typeof api.coletas.buscar === 'function' ? api.coletas.buscar : null
      const buscarTodas = api.coletas.buscarTodas

      if (porEmpresa && !buscarFn) {
        busca.concluirPasso('nfse', { ok: false, mensagem: 'Recurso indisponível nesta versão' })
      } else if (porEmpresa && buscarFn) {
        const alvos = alvo ? [alvo] : pjClients
        let novas = 0
        let erros = 0
        for (const client of alvos) {
          // "Tudo" busca em rodadas enquanto o ADN disser que há mais; com
          // período o teto é o próprio filtro (uma rodada basta).
          const MAX_RODADAS = periodo ? 1 : 3
          for (let rodada = 0; rodada < MAX_RODADAS; rodada += 1) {
            try {
              const res = (await buscarFn({
                clientId: client.id,
                ...(periodo ?? {}),
                limite: 1000,
              })) as
                | {
                    encontradas?: number
                    novas?: number
                    atualizadas?: number
                    hasMore?: boolean
                  }
                | undefined
              const qtd = res?.novas ?? 0
              novas += qtd
              useBuscaNotasStore.getState().registrar({
                companyId: client.id,
                nome: client.name,
                modelo: 'nfse',
                notas: qtd,
              })
              if (!res?.hasMore) break
            } catch (err) {
              erros += 1
              useBuscaNotasStore.getState().registrar({
                companyId: client.id,
                nome: client.name,
                modelo: 'nfse',
                erro: errorMessage(err),
              })
              break
            }
          }
          useBuscaNotasStore.getState().atualizarPasso('nfse', { notas: novas })
        }
        busca.concluirPasso('nfse', {
          notas: novas,
          ok: erros === 0 || novas > 0,
          mensagem: `${alvos.length} empresa(s) · ${novas} nova(s)${erros ? ` · ${erros} falha(s)` : ''}${
            periodo ? ` · ${periodo.periodoInicio} a ${periodo.periodoFim}` : ''
          }`,
        })
      } else if (typeof buscarTodas === 'function') {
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
      } else {
        busca.concluirPasso('nfse', { ok: false, mensagem: 'Recurso indisponível nesta versão' })
      }
    } catch (err) {
      busca.concluirPasso('nfse', { ok: false, mensagem: errorMessage(err) })
    }
  }

  // -------------------------------------------------------------------------
  // 4. Emitidas (SAÍDA) via portal DT-e, quando disponível.
  // -------------------------------------------------------------------------
  if (modelos.has('saida')) {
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
  }

  useBuscaNotasStore.getState().finalizar()
}
