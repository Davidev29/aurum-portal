'use client'

import { normalizarPeriodo } from '@shared/periodo'
import { aurumBitPortal } from './api'
import { dfeSigaRunNow, dfeSync, dfeSyncAll, type DfeProgressEvent } from './dfe-api'
import { nfseApi } from './nfse-api'
import { useDfeSyncStore, type DfeCnpjSyncTrackerItem } from './dfe-sync-store'
import { useBuscaNotasStore, type BuscaModelo } from './busca-notas-store'
import { toast } from 'sonner'

/**
 * Orquestrador "Buscar novas notas" — entrada e saída separadas:
 *   1. ENTRADA: NF-e (55) pela distribuição DF-e;
 *   2. ENTRADA: CT-e (57/67) pela distribuição própria do serviço;
 *   3. NFS-e pelo ADN Contribuintes (tomadas e prestadas);
 *   4. SAÍDA: NF-e (55) e NFC-e (65) emitidas, coletadas no SIGA/SEFAZ-CE
 *      (só empresas com UF=CE).
 *
 * Roda no módulo, fora do ciclo de vida da tela: navegar para outra rota não
 * cancela nem esconde o acompanhamento (o dock no AppShell lê o store). Falha
 * de um passo nunca derruba os demais.
 *
 * As opções permitem restringir a execução a UMA empresa, a um subconjunto de
 * modelos e a um período. Sem opções o comportamento é o de sempre (todas as
 * empresas, todos os passos).
 */

/** Passos do dock. A saída agrupa NF-e/NFC-e do SIGA num passo só. */
const PASSOS = [
  { id: 'nfe' as const, label: 'NF-e (55) de entrada' },
  { id: 'cte' as const, label: 'CT-e (57) de entrada' },
  { id: 'nfse' as const, label: 'NFS-e' },
  { id: 'saida' as const, label: 'Saída (SIGA)' },
]

const MODELOS_PADRAO: BuscaModelo[] = ['nfe', 'cte', 'nfse', 'saidaNfe', 'saidaNfce']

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
    opcoes?.modelos && opcoes.modelos.length > 0 ? opcoes.modelos : MODELOS_PADRAO,
  )
  const periodo = normalizarPeriodo(opcoes?.periodo ?? null)
  const querSaida = modelos.has('saidaNfe') || modelos.has('saidaNfce')

  function competenciaCorrente(): string {
    return new Date().toISOString().slice(0, 7)
  }
  const passos = PASSOS.filter((passo) =>
    passo.id === 'saida' ? querSaida : modelos.has(passo.id as BuscaModelo),
  )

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

      // Se usuário não especificar período, auto-definir de ANO_INICIO_SIGA até hoje
      // para garantir coleta "todo período" mês a mês de todos os anos
      const periodoCompleto = !periodo && !alvo
      const periodoDefinido = periodo || porEmpresa

      if (porEmpresa && !buscarFn) {
        busca.concluirPasso('nfse', { ok: false, mensagem: 'Recurso indisponível nesta versão' })
      } else if (porEmpresa && buscarFn) {
        const alvos = alvo ? [alvo] : pjClients
        let novas = 0
        let erros = 0

        // Determina o período: se "todo período", usa de 2019-01 até competência atual
        let periodoFinal: { periodoInicio: string; periodoFim: string } | null = null
        if (periodoCompleto) {
          periodoFinal = {
            periodoInicio: '2019-01',
            periodoFim: competenciaCorrente(),
          }
        } else if (periodoDefinido && periodo) {
          periodoFinal = periodo
        }

        for (const client of alvos) {
          // "Tudo" busca em rodadas enquanto o ADN disser que há mais; com
          // período o teto é o próprio filtro (uma rodada basta quando período definido).
          // Quando "todo período", usamos o período completo definido acima.
          const MAX_RODADAS = periodoFinal ? 1 : 3
          for (let rodada = 0; rodada < MAX_RODADAS; rodada += 1) {
            try {
              const buscaInput = {
                clientId: client.id,
                limite: 1000,
                ...(periodoFinal
                  ? {
                      periodoInicio: periodoFinal.periodoInicio,
                      periodoFim: periodoFinal.periodoFim,
                    }
                  : {}),
              }
              const res = (await buscarFn(buscaInput as Parameters<typeof buscarFn>[0])) as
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
        const periodoTexto = periodoFinal
          ? ` · ${periodoFinal.periodoInicio} a ${periodoFinal.periodoFim}`
          : ''
        busca.concluirPasso('nfse', {
          notas: novas,
          ok: erros === 0 || novas > 0,
          mensagem: `${alvos.length} empresa(s) · ${novas} nova(s)${erros ? ` · ${erros} falha(s)` : ''}${periodoTexto}`,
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
  // 4. SAÍDA (EMITIDAS) pelo SIGA/SEFAZ-CE, quando escolhida.
  // -------------------------------------------------------------------------
  if (querSaida) {
    busca.iniciarPasso('saida')
    const modelosSaida: Array<'55' | '65'> = []
    if (modelos.has('saidaNfe')) modelosSaida.push('55')
    if (modelos.has('saidaNfce')) modelosSaida.push('65')
    try {
      const res = await dfeSigaRunNow({
        companyId: alvo?.id,
        modelos: modelosSaida,
        periodoIni: periodo?.periodoInicio,
        periodoFim: periodo?.periodoFim,
      })
      const modeloDock = modelos.has('saidaNfe') ? 'saidaNfe' : 'saidaNfce'
      let documentos = 0
      for (const item of res.porEmpresa ?? []) {
        const notas = item.coletando + item.denegados
        documentos += notas
        useBuscaNotasStore.getState().registrar({
          companyId: item.companyId,
          modelo: modeloDock,
          notas,
        })
      }
      useBuscaNotasStore.getState().registrarSigaResultado(res)
      busca.concluirPasso('saida', {
        notas: documentos,
        ok:
          res.status !== 'não-calibrada' &&
          !(res.erros && res.erros > 0 && documentos === 0 && res.enfileiradas === 0),
        mensagem:
          res.status === 'não-calibrada'
            ? 'Fonte SIGA não calibrada neste ambiente'
            : res.status === 'sem-empresas'
              ? 'Nenhuma empresa elegível (UF=CE com e-CNPJ vinculado)'
              : res.semContribuinte && documentos === 0 && !res.enfileiradas
                ? 'Empresa não é contribuinte no SIGA: nada a coletar'
                : res.erros && res.erros > 0
                  ? `Falha na coleta: ${
                      res.porEmpresa?.find((item) => item.erro)?.erro ?? `${res.erros} empresa(s)`
                    }`
                  : `${res.enfileiradas} chave(s) na fila do portal · ${documentos} documento(s)`,
      })
      // Toast com ação para visualizar as chaves descobertas pelo SIGA.
      if (res.status !== 'não-calibrada' && res.status !== 'sem-empresas' && !res.erros) {
        const totalChaves = (res.porEmpresa ?? []).reduce(
          (acc, item) => acc + (item.modelos ?? []).reduce((a, m) => a + (m.chavesUnicas ?? 0), 0),
          0,
        )
        const chavesDescobertas = totalChaves > 0 ? totalChaves : res.enfileiradas
        if (chavesDescobertas > 0) {
          toast.success('Chaves descobertas no SIGA', {
            description: `${chavesDescobertas} chave(s) descoberta(s) · ${res.enfileiradas} na fila para download`,
            action: {
              label: 'Ver chaves',
              onClick: () => useBuscaNotasStore.getState().abrirSigaModal(),
            },
          })
        }
      }
    } catch (err) {
      busca.concluirPasso('saida', { ok: false, mensagem: errorMessage(err) })
    }
  }

  useBuscaNotasStore.getState().finalizar()
}
