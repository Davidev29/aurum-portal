import { and, asc, eq, gte, inArray, isNotNull, lte, notInArray, sql } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import {
  dfeColetaCasos,
  dfeColetaEventos,
  dfeErroCenso,
  dfeOrcamentos,
  dfePortalJobs,
} from '../../db/schema'
import type {
  DfeAutonomiaKpi,
  DfeAutonomiaMttr,
  DfeAutonomiaSnapshot,
} from '../../../../shared/contracts'
import { ESTADOS_TERMINAIS } from '../orquestrador/tipos'
import { contarPorEstado, listarLimbo } from './dfe-coleta-casos'
import { contarAbertos, listar as listarCenso } from './dfe-erro-censo'
import { resumoJanela, SERVICO_SVRS } from './dfe-portal-consumo'

/**
 * Painel de autonomia da coleta de saída: consultas AGREGADAS e somente
 * leitura sobre o ledger do orquestrador, a trilha de evidência, o censo de
 * erros e os orçamentos.
 *
 * Regra do zero silencioso: quando a fonte não existe (ou não há amostra), o
 * KPI sai como `nao-medido` com motivo — nunca 0. Todo zero medido carrega a
 * evidência que o sustenta, e o contrato Zod (`shared/contracts.ts`) recusa o
 * contrário. Nada aqui grava, dispara coleta ou resolve caso.
 */

type Snapshot = DfeAutonomiaSnapshot

const MTTR_JANELA_DIAS = 30
const DIA_MS = 24 * 60 * 60_000

const KPI_CATALOGO: Record<DfeAutonomiaKpi['id'], { titulo: string; meta: string }> = {
  K1: { titulo: 'Cobertura de XML', meta: '≥ 99% em 30 dias' },
  K2: { titulo: 'Notas saudáveis', meta: '100% das coletadas' },
  K3: { titulo: 'Limbo', meta: '0' },
  K4: { titulo: 'Duplicidade', meta: '0' },
  K5: { titulo: 'Intervenções humanas', meta: '0 no fluxo normal' },
  K6: { titulo: 'MTTR até o XML', meta: 'p50/p90 por classe' },
  K7: { titulo: 'Orçamento por dimensão', meta: 'sem estouro nem débito duplo' },
  K8: { titulo: 'Bloqueios 429/403', meta: '0 em uso normal' },
  K9: { titulo: 'Captcha resolvido', meta: '0 (asserção estática)' },
  K10: { titulo: 'Autonomia', meta: '≥ 99% no soak' },
}

function kpiMedido(
  id: DfeAutonomiaKpi['id'],
  input: {
    valor: number
    unidade: NonNullable<DfeAutonomiaKpi['unidade']>
    fonte: string
    observacao?: string | null
    evidencia?: string[]
    amostras?: number | null
  },
): DfeAutonomiaKpi {
  return {
    id,
    titulo: KPI_CATALOGO[id].titulo,
    estado: 'medido',
    valor: input.valor,
    unidade: input.unidade,
    meta: KPI_CATALOGO[id].meta,
    fonte: input.fonte,
    motivo: null,
    observacao: input.observacao ?? null,
    evidencia: input.evidencia ?? [],
    amostras: input.amostras ?? null,
  }
}

function kpiNaoMedido(
  id: DfeAutonomiaKpi['id'],
  motivo: string,
  fonte: string | null = null,
): DfeAutonomiaKpi {
  return {
    id,
    titulo: KPI_CATALOGO[id].titulo,
    estado: 'nao-medido',
    valor: null,
    unidade: null,
    meta: KPI_CATALOGO[id].meta,
    fonte,
    motivo,
    observacao: null,
    evidencia: [],
    amostras: null,
  }
}

/** Percentil por posto mais próximo (nearest-rank) sobre amostras em ms. */
export function percentil(valores: readonly number[], p: number): number {
  if (valores.length === 0) return 0
  const ordenados = [...valores].sort((a, b) => a - b)
  const indice = Math.min(ordenados.length - 1, Math.max(0, Math.ceil(p * ordenados.length) - 1))
  return ordenados[indice]!
}

/** Duração curta e legível (evidência textual do KPI). */
export function formatDuracao(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}min`
  const horas = Math.floor(ms / 3_600_000)
  const minutos = Math.round((ms % 3_600_000) / 60_000)
  return minutos > 0 ? `${horas}h${String(minutos).padStart(2, '0')}` : `${horas}h`
}

// ---------------------------------------------------------------------------
// Fila do ledger
// ---------------------------------------------------------------------------

function montarFila(
  db: AppDatabase,
  agoraIso: string,
  porEstado: Snapshot['fila']['porEstado'],
): Snapshot['fila'] {
  const totalCasos = porEstado.reduce((acc, item) => acc + item.total, 0)
  const terminais = porEstado
    .filter((item) => (ESTADOS_TERMINAIS as readonly string[]).includes(item.estado))
    .reduce((acc, item) => acc + item.total, 0)
  const limbo = listarLimbo(db, agoraIso).length
  const terminaisSemEvidencia = Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeColetaCasos)
      .where(
        and(
          inArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]),
          sql`NOT EXISTS (SELECT 1 FROM dfe_coleta_eventos e WHERE e.caso_id = ${dfeColetaCasos.id})`,
        ),
      )
      .get()?.n ?? 0,
  )
  const devidosAgora = Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeColetaCasos)
      .where(
        and(
          lte(dfeColetaCasos.proximoEm, agoraIso),
          notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]),
        ),
      )
      .get()?.n ?? 0,
  )
  const proximoEm =
    db
      .select({ p: sql<string | null>`min(${dfeColetaCasos.proximoEm})` })
      .from(dfeColetaCasos)
      .where(notInArray(dfeColetaCasos.estado, [...ESTADOS_TERMINAIS]))
      .get()?.p ?? null
  return {
    totalCasos,
    ativos: totalCasos - terminais,
    devidosAgora,
    limbo,
    terminaisSemEvidencia,
    proximoEm,
    porEstado,
  }
}

function montarKpiFila(fila: Snapshot['fila']): DfeAutonomiaKpi {
  const valor = fila.limbo + fila.terminaisSemEvidencia
  return kpiMedido('K3', {
    valor,
    unidade: 'contagem',
    fonte: 'dfe_coleta_casos + dfe_coleta_eventos',
    observacao:
      valor > 0
        ? `${fila.limbo} caso(s) ativo(s) com próximo passo vencido há mais de 24 h; ${fila.terminaisSemEvidencia} terminal(is) sem evento de evidência`
        : null,
    evidencia: [
      `${fila.totalCasos} caso(s) no ledger; ${fila.ativos} ativo(s)`,
      `limbo: ${fila.limbo} (proximo_em vencido há mais de 24 h)`,
      `terminais sem evidência: ${fila.terminaisSemEvidencia}`,
    ],
    amostras: fila.totalCasos,
  })
}

// ---------------------------------------------------------------------------
// K4 · duplicidade por (empresa, chave, ambiente)
// ---------------------------------------------------------------------------

function montarDuplicidade(db: AppDatabase): Snapshot['duplicidade'] {
  const grupos = db
    .select({
      companyId: dfeColetaCasos.companyId,
      chaveAcesso: dfeColetaCasos.chaveAcesso,
      ambiente: dfeColetaCasos.ambiente,
      total: sql<number>`count(*)`,
    })
    .from(dfeColetaCasos)
    .where(and(eq(dfeColetaCasos.tipo, 'chave'), isNotNull(dfeColetaCasos.chaveAcesso)))
    .groupBy(dfeColetaCasos.companyId, dfeColetaCasos.chaveAcesso, dfeColetaCasos.ambiente)
    .having(sql`count(*) > 1`)
    .all()
  return {
    totalExcedente: grupos.reduce((acc, grupo) => acc + (Number(grupo.total) - 1), 0),
    grupos: grupos.slice(0, 50).map((grupo) => ({
      companyId: grupo.companyId,
      chaveAcesso: String(grupo.chaveAcesso),
      ambiente: grupo.ambiente,
      total: Number(grupo.total),
    })),
  }
}

function montarKpiDuplicidade(
  db: AppDatabase,
  duplicidade: Snapshot['duplicidade'],
): DfeAutonomiaKpi {
  const linhasChave = Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfeColetaCasos)
      .where(eq(dfeColetaCasos.tipo, 'chave'))
      .get()?.n ?? 0,
  )
  return kpiMedido('K4', {
    valor: duplicidade.totalExcedente,
    unidade: 'contagem',
    fonte: 'dfe_coleta_casos (tipo=chave) + índice único de identidade',
    observacao:
      duplicidade.grupos.length > 0
        ? `${duplicidade.grupos.length} grupo(s) com a mesma empresa+chave+ambiente`
        : null,
    evidencia: [
      `${linhasChave} caso(s) tipo chave analisado(s) no GROUP BY (empresa, chave, ambiente)`,
      'índice único dfe_coleta_casos_identidade_unique ativo',
      `${duplicidade.grupos.length} grupo(s) duplicado(s)`,
    ],
    amostras: linhasChave,
  })
}

// ---------------------------------------------------------------------------
// K6 · MTTR p50/p90 por classe de falha (dfe_coleta_eventos)
// ---------------------------------------------------------------------------

function montarMttr(
  db: AppDatabase,
  agoraMs: number,
): { mttr: DfeAutonomiaMttr; kpi: DfeAutonomiaKpi } {
  const limiteIso = new Date(agoraMs - MTTR_JANELA_DIAS * DIA_MS).toISOString()
  const eventos = db
    .select({
      casoId: dfeColetaEventos.casoId,
      desfecho: dfeColetaEventos.desfecho,
      classeErro: dfeColetaEventos.classeErro,
      ocorridoEm: dfeColetaEventos.ocorridoEm,
    })
    .from(dfeColetaEventos)
    .where(gte(dfeColetaEventos.ocorridoEm, limiteIso))
    .orderBy(asc(dfeColetaEventos.casoId), asc(dfeColetaEventos.seq))
    .all()

  const porCaso = new Map<string, typeof eventos>()
  for (const evento of eventos) {
    const lista = porCaso.get(evento.casoId)
    if (lista) lista.push(evento)
    else porCaso.set(evento.casoId, [evento])
  }

  const amostrasPorClasse = new Map<string, number[]>()
  let falhasSemResolucao = 0
  let datasInvalidas = 0
  for (const lista of porCaso.values()) {
    let falha: { classe: string; emMs: number } | null = null
    for (const evento of lista) {
      if (!falha) {
        if (evento.desfecho !== 'falha' || !evento.classeErro) continue
        const emMs = Date.parse(evento.ocorridoEm)
        if (!Number.isFinite(emMs)) {
          datasInvalidas += 1
          continue
        }
        falha = { classe: evento.classeErro, emMs }
        continue
      }
      if (evento.desfecho !== 'resolvido') continue
      const emMs = Date.parse(evento.ocorridoEm)
      if (!Number.isFinite(emMs)) {
        datasInvalidas += 1
        continue
      }
      const delta = emMs - falha.emMs
      if (delta >= 0) {
        const amostras = amostrasPorClasse.get(falha.classe) ?? []
        amostras.push(delta)
        amostrasPorClasse.set(falha.classe, amostras)
      }
      // Resolvido: encerra o caso (o terminal não volta) sem contar como falha.
      falha = null
      break
    }
    if (falha) falhasSemResolucao += 1
  }

  const todas = [...amostrasPorClasse.values()].flat()
  if (todas.length === 0) {
    const motivo =
      falhasSemResolucao > 0
        ? `${falhasSemResolucao} falha(s) no ledger sem desfecho 'resolvido' posterior (janela de ${MTTR_JANELA_DIAS} dias); MTTR ainda não existe`
        : `Nenhuma falha seguida de resolução no ledger de eventos (janela de ${MTTR_JANELA_DIAS} dias)`
    return {
      mttr: { estado: 'nao-medido', motivo },
      kpi: kpiNaoMedido('K6', motivo, 'dfe_coleta_eventos'),
    }
  }

  const porClasse = [...amostrasPorClasse.entries()]
    .map(([classe, amostras]) => ({
      classe,
      amostras: amostras.length,
      p50Ms: percentil(amostras, 0.5),
      p90Ms: percentil(amostras, 0.9),
    }))
    .sort((a, b) => b.amostras - a.amostras || a.classe.localeCompare(b.classe))
  const p50Ms = percentil(todas, 0.5)
  const p90Ms = percentil(todas, 0.9)
  const mttr: DfeAutonomiaMttr = {
    estado: 'medido',
    janelaDias: MTTR_JANELA_DIAS,
    amostras: todas.length,
    p50Ms,
    p90Ms,
    porClasse,
  }
  const kpi = kpiMedido('K6', {
    valor: p50Ms,
    unidade: 'milissegundos',
    fonte: 'dfe_coleta_eventos',
    observacao: [
      `p90 ${formatDuracao(p90Ms)}`,
      `${porClasse.length} classe(s)`,
      `janela de ${MTTR_JANELA_DIAS} dias`,
      datasInvalidas > 0 ? `${datasInvalidas} evento(s) com data inválida ignorado(s)` : null,
    ]
      .filter(Boolean)
      .join('; '),
    evidencia: [
      `${todas.length} amostra(s) falha→resolvido em ${porCaso.size} caso(s) analisado(s)`,
      `${falhasSemResolucao} falha(s) ainda sem resolução`,
      ...porClasse
        .slice(0, 10)
        .map(
          (classe) =>
            `${classe.classe}: ${classe.amostras} amostra(s), p50 ${formatDuracao(classe.p50Ms)}, p90 ${formatDuracao(classe.p90Ms)}`,
        ),
    ],
    amostras: todas.length,
  })
  return { mttr, kpi }
}

// ---------------------------------------------------------------------------
// K7 · orçamento por dimensão reconciliado com a janela do portal
// ---------------------------------------------------------------------------

function montarOrcamentos(
  db: AppDatabase,
  agoraMs: number,
): {
  orcamentos: Snapshot['orcamentos']
  janela: Snapshot['janela']
  kpi: DfeAutonomiaKpi
} {
  const rows = db.select().from(dfeOrcamentos).all()
  const resumo = resumoJanela(db, agoraMs)
  const orcamentos: Snapshot['orcamentos'] = rows.map((row) => ({
    dimensao: row.dimensao,
    chave: row.chave,
    contagem: row.contagem ?? 0,
    limite: row.limite,
    restantes: Math.max(0, row.limite - (row.contagem ?? 0)),
    janelaInicio: row.janelaInicio ?? null,
    bloqueadoAte: row.bloqueadoAte ?? null,
    atualizadoEm: row.atualizadoEm,
  }))

  const svrs = orcamentos.filter((orcamento) => orcamento.dimensao === 'svrs')
  let reconciliacao: Snapshot['janela']['reconciliacao']
  if (svrs.length === 0) {
    reconciliacao = {
      estado: 'nao-medido',
      motivo:
        'dfe_orcamentos sem linha na dimensão svrs: a janela do portal é o único contador e não prova ausência de débito duplo',
    }
  } else if (svrs.length > 1) {
    reconciliacao = {
      estado: 'nao-medido',
      motivo: `${svrs.length} linhas na dimensão svrs: sem chave única (IP) para conciliar`,
    }
  } else {
    const orcamento = svrs[0]!
    reconciliacao = {
      estado: 'medido',
      dimensao: orcamento.dimensao,
      chave: orcamento.chave,
      orcamentoContagem: orcamento.contagem,
      portalUsadas: resumo.usadas,
      divergencia: orcamento.contagem - resumo.usadas,
      janelaAlinhada:
        orcamento.janelaInicio !== null && orcamento.janelaInicio === resumo.janelaInicio,
    }
  }

  const janela: Snapshot['janela'] = {
    servico: SERVICO_SVRS,
    janelaInicio: resumo.janelaInicio,
    usadas: resumo.usadas,
    limite: resumo.limite,
    restantes: resumo.restantes,
    bloqueadoAte: resumo.bloqueadoAte,
    ultimoErro: resumo.ultimoErro,
    reconciliacao,
  }

  if (orcamentos.length === 0) {
    return {
      orcamentos,
      janela,
      kpi: kpiNaoMedido(
        'K7',
        'dfe_orcamentos vazio: sem contador por dimensão não há como medir estouro nem débito duplo; a janela do portal sozinha não prova ausência de débito duplo',
        'dfe_orcamentos + dfe_portal_consumo',
      ),
    }
  }

  const estouros = orcamentos.filter((orcamento) => orcamento.contagem > orcamento.limite).length
  const divergenciaConta =
    reconciliacao.estado === 'medido' && reconciliacao.divergencia !== 0 ? 1 : 0
  const kpi = kpiMedido('K7', {
    valor: estouros + divergenciaConta,
    unidade: 'contagem',
    fonte: 'dfe_orcamentos + dfe_portal_consumo',
    observacao: [
      `${orcamentos.length} dimensão(ões) de orçamento`,
      `janela SVRS ${resumo.usadas}/${resumo.limite}`,
      reconciliacao.estado === 'medido'
        ? `SVRS orçamento ${reconciliacao.orcamentoContagem} × portal ${reconciliacao.portalUsadas} (divergência ${reconciliacao.divergencia}${reconciliacao.janelaAlinhada ? '' : '; janelas não alinhadas'})`
        : `conciliação não medida: ${reconciliacao.motivo}`,
    ].join('; '),
    evidencia: [
      ...orcamentos
        .slice(0, 20)
        .map(
          (orcamento) =>
            `${orcamento.dimensao}/${orcamento.chave}: ${orcamento.contagem}/${orcamento.limite}${
              orcamento.bloqueadoAte ? ` (bloqueado até ${orcamento.bloqueadoAte})` : ''
            }`,
        ),
      `portal ${SERVICO_SVRS}: ${resumo.usadas}/${resumo.limite} na janela iniciada em ${resumo.janelaInicio}`,
    ],
    amostras: orcamentos.length,
  })
  return { orcamentos, janela, kpi }
}

// ---------------------------------------------------------------------------
// K8 · bloqueios HTTP 429/403
// ---------------------------------------------------------------------------

function montarBloqueios(db: AppDatabase): DfeAutonomiaKpi {
  const portal = db
    .select({ httpStatus: dfePortalJobs.httpStatus, total: sql<number>`count(*)` })
    .from(dfePortalJobs)
    .where(inArray(dfePortalJobs.httpStatus, [403, 429]))
    .groupBy(dfePortalJobs.httpStatus)
    .all()
  const censo = db
    .select({ httpStatus: dfeErroCenso.httpStatus, total: sql<number>`count(*)` })
    .from(dfeErroCenso)
    .where(inArray(dfeErroCenso.httpStatus, [403, 429]))
    .groupBy(dfeErroCenso.httpStatus)
    .all()
  const totalPortalJobs = Number(
    db
      .select({ n: sql<number>`count(*)` })
      .from(dfePortalJobs)
      .get()?.n ?? 0,
  )
  const total = [...portal, ...censo].reduce((acc, row) => acc + Number(row.total), 0)
  const resumoHttp = (rows: Array<{ httpStatus: number | null; total: number }>): string =>
    rows.length === 0
      ? 'nenhum'
      : rows.map((row) => `${row.httpStatus}: ${Number(row.total)}`).join(', ')
  return kpiMedido('K8', {
    valor: total,
    unidade: 'contagem',
    fonte: 'dfe_portal_jobs.http_status + dfe_erro_censo.http_status',
    observacao:
      'Piso: conta incidentes HTTP 429/403 registrados nas filas/censo; bloqueios ativos aparecem nos orçamentos.',
    evidencia: [
      `dfe_portal_jobs: ${resumoHttp(portal)} (de ${totalPortalJobs} job(s))`,
      `dfe_erro_censo: ${resumoHttp(censo)}`,
    ],
  })
}

// ---------------------------------------------------------------------------
// Censo aberto e estacionamento
// ---------------------------------------------------------------------------

function montarCenso(db: AppDatabase): Snapshot['censo'] {
  const porClasse = db
    .select({ classe: dfeErroCenso.classe, total: sql<number>`count(*)` })
    .from(dfeErroCenso)
    .where(eq(dfeErroCenso.status, 'novo'))
    .groupBy(dfeErroCenso.classe)
    .all()
    .map((row) => ({ classe: row.classe, total: Number(row.total) }))
  const itens = listarCenso(db, { status: 'novo', limite: 20 }).map((item) => ({
    fingerprint: item.fingerprint,
    classe: item.classe,
    lane: item.lane,
    httpStatus: item.httpStatus,
    cstat: item.cstat,
    ocorrencias: item.ocorrencias,
    primeiraEm: item.primeiraEm,
    ultimaEm: item.ultimaEm,
  }))
  return { abertos: contarAbertos(db), porClasse, itens }
}

function montarEstacionamento(
  db: AppDatabase,
  porEstado: Snapshot['estacionamento']['porEstado'],
): Snapshot['estacionamento'] {
  const rows = db
    .select({ motivo: dfeColetaCasos.motivo, total: sql<number>`count(*)` })
    .from(dfeColetaCasos)
    .where(inArray(dfeColetaCasos.estado, ['estacionado', 'quarentena']))
    .groupBy(dfeColetaCasos.motivo)
    .all()
  const porMotivo = rows
    .map((row) => ({ motivo: row.motivo?.trim() || '(sem motivo)', total: Number(row.total) }))
    .sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo))
  return {
    total: porMotivo.reduce((acc, item) => acc + item.total, 0),
    porEstado,
    porMotivo,
  }
}

// ---------------------------------------------------------------------------
// Montagem do snapshot
// ---------------------------------------------------------------------------

export interface MontarAutonomiaInput {
  modo: 'off' | 'shadow' | 'on'
  agoraMs?: number
}

export function montarAutonomia(
  db: AppDatabase,
  input: MontarAutonomiaInput,
): DfeAutonomiaSnapshot {
  const agoraMs = input.agoraMs ?? Date.now()
  const agoraIso = new Date(agoraMs).toISOString()

  const porEstado = contarPorEstado(db).map((row) => ({
    estado: row.estado as string,
    total: row.total,
  }))
  const fila = montarFila(db, agoraIso, porEstado)
  const duplicidade = montarDuplicidade(db)
  const { mttr, kpi: kpiMttr } = montarMttr(db, agoraMs)
  const censo = montarCenso(db)
  const estacionamento = montarEstacionamento(db, porEstado)
  const { orcamentos, janela, kpi: kpiOrcamento } = montarOrcamentos(db, agoraMs)

  const kpis: DfeAutonomiaKpi[] = [
    kpiNaoMedido(
      'K1',
      'Cobertura de XML exige o esperado por duas fontes (competências × oráculo × acervo) e não existe consulta consolidada; publicar 0% aqui seria falso.',
      'dfe_siga_competencias + oráculo + acervo',
    ),
    kpiNaoMedido(
      'K2',
      'As sete condições de nota saudável são verificadas por nota, mas o verificador não publica contagem agregada persistida; sem agregado não há KPI.',
      'verificador',
    ),
    montarKpiFila(fila),
    montarKpiDuplicidade(db, duplicidade),
    kpiNaoMedido(
      'K5',
      'A trilha de auditoria não distingue intervenção humana da operação normal da coleta e não há denominador de notas na janela; execuções manuais isoladas não são o KPI definido.',
      'trilha de auditoria',
    ),
    kpiMttr,
    kpiOrcamento,
    montarBloqueios(db),
    kpiMedido('K9', {
      valor: 0,
      unidade: 'contagem',
      fonte: 'asserção estática do código',
      observacao:
        'Nenhum módulo resolve captcha: o classificador estaciona o caso e o recheck é automático. A asserção é verificada por teste estático.',
      evidencia: [
        'electron/main/dfe: nenhum resolvedor de captcha no código (varredura estática em tests/unit/dfe-orquestrador-kpis.test.ts)',
        'captcha é classe de erro de estacionamento, nunca caminho de resolução',
      ],
    }),
    kpiNaoMedido(
      'K10',
      'O harness de liveness existe (tests/stress/dfe-orquestrador-soak.test.ts, npm run test:liveness), mas o resultado do soak não é persistido no banco; sem resultado persistido a autonomia não pode ser medida pelo painel.',
      'tests/stress/dfe-orquestrador-soak.test.ts (sem resultado persistido)',
    ),
  ]

  return {
    geradoEm: agoraIso,
    modo: input.modo,
    kpis,
    mttr,
    censo,
    estacionamento,
    fila,
    janela,
    orcamentos,
    duplicidade,
  }
}
