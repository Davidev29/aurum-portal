import type { AppDatabase } from '../db/database'
import type { AppSettings } from '../../../shared/types'
import { getClient } from '../db/repositories/clients'
import { extractEmissionYmd, type DfeDirecaoFiltro } from '../../../shared/dfe-direcao'
import * as docRepo from './repositories/dfe-documents'
import type { DfeDocument } from './repositories/dfe-documents'
import * as nfseRepo from '../db/repositories/nfse-collected-notes'
import type { NfseCollectedNote } from '../db/repositories/nfse-collected-notes'

/**
 * Camada de dados do relatório fiscal da Central: junta o acervo DF-e
 * (`dfe_documents`) e o acervo NFS-e (`nfse_collected_notes`) num formato único
 * de relatório, com o mesmo filtro de empresa/período/direção para os dois.
 *
 * Regras:
 * - Documento ainda em coleta NUNCA some do relatório: entra marcado como
 *   `semXml` e é identificado pela chave de acesso (especialmente a saída).
 * - NFS-e não tem dia na competência (`AAAA-MM`): o período por meses inclui o
 *   mês inteiro; dias específicos casam pelo mês da competência (ou pela data
 *   de arquivamento quando a competência é desconhecida).
 * - Nada é inventado: campos ausentes ficam ausentes.
 */

export type DfeRelatorioDirecao = 'ENTRADA' | 'SAIDA' | 'AMBAS' | 'INDETERMINADA'
export type DfeRelatorioOrigem = 'dfe' | 'nfse'

export interface DfeRelatorioModeloMeta {
  id: string
  label: string
  sigla: string
  nome: string
  ordem: number
}

/** Ordem fixa do relatório: NF-e, NFC-e, CT-e, CT-e OS, MDF-e, GTV-e, NFS-e. */
export const DFE_RELATORIO_MODELOS: DfeRelatorioModeloMeta[] = [
  { id: '55', label: 'NF-e', sigla: 'DANFE', nome: 'Nota Fiscal Eletrônica', ordem: 0 },
  {
    id: '65',
    label: 'NFC-e',
    sigla: 'DANFE NFC-e',
    nome: 'Nota Fiscal de Consumidor Eletrônica',
    ordem: 1,
  },
  {
    id: '57',
    label: 'CT-e',
    sigla: 'DACTE',
    nome: 'Conhecimento de Transporte Eletrônico',
    ordem: 2,
  },
  { id: '67', label: 'CT-e OS', sigla: 'DACTE OS', nome: 'CT-e Outros Serviços', ordem: 3 },
  {
    id: '58',
    label: 'MDF-e',
    sigla: 'DAMDFE',
    nome: 'Manifesto Eletrônico de Documentos Fiscais',
    ordem: 4,
  },
  {
    id: '64',
    label: 'GTV-e',
    sigla: 'GTV-e',
    nome: 'Guia de Transporte de Valores Eletrônica',
    ordem: 5,
  },
  {
    id: 'nfse',
    label: 'NFS-e',
    sigla: 'DANFSE',
    nome: 'Nota Fiscal de Serviço Eletrônica',
    ordem: 6,
  },
]

export function modeloMeta(id: string | null | undefined): DfeRelatorioModeloMeta | null {
  if (!id) return null
  return DFE_RELATORIO_MODELOS.find((m) => m.id === id) ?? null
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/

/** Normaliza uma data para AAAA-MM-DD; qualquer outra coisa vira null. */
export function normalizeYmd(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim().slice(0, 10)
  if (!YMD_RE.test(raw)) return null
  const [ano, mes, dia] = raw.split('-').map(Number) as [number, number, number]
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null
  const parsed = new Date(Date.UTC(ano, mes - 1, dia))
  if (
    parsed.getUTCFullYear() !== ano ||
    parsed.getUTCMonth() !== mes - 1 ||
    parsed.getUTCDate() !== dia
  ) {
    return null
  }
  return raw
}

export function ymdFromDate(date: Date): string {
  const ano = date.getFullYear()
  const mes = String(date.getMonth() + 1).padStart(2, '0')
  const dia = String(date.getDate()).padStart(2, '0')
  return `${ano}-${mes}-${dia}`
}

export function mesDoYmd(ymd: string): string {
  return ymd.slice(0, 7)
}

/** dd/MM/aaaa para exibição/label do período. */
export function formatYmdBr(ymd: string | null | undefined): string {
  if (!ymd || !YMD_RE.test(ymd)) return '-'
  const [ano, mes, dia] = ymd.split('-')
  return `${dia}/${mes}/${ano}`
}

export interface DfeRelatorioFiltro {
  companyId: string
  fromDate?: string | null
  toDate?: string | null
  /** Dias específicos (AAAA-MM-DD); quando presente, substitui from/to. */
  dates?: string[] | null
  /** Ids de modelo (`55`, `65`, `57`, `67`, `58`, `64`, `nfse`); vazio = todos. */
  modelos?: string[] | null
  direcao?: DfeDirecaoFiltro | null
  /** Default true. */
  incluirCanceladas?: boolean
  /** Default true: documentos sem XML entram pela chave. */
  incluirSemXml?: boolean
  /** Ordem dentro de cada seção. Default asc (mais antigos primeiro). */
  ordem?: 'asc' | 'desc'
  /** Inclui a lista linha a linha das operações (default true). */
  detalharOperacoes?: boolean
  /** Inclui o painel visual com gráficos (default true). */
  incluirGraficos?: boolean
}

export interface RelatorioDoc {
  origem: DfeRelatorioOrigem
  modelo: string
  chave: string
  numero: string | null
  serie: string | null
  direcao: DfeRelatorioDirecao
  /** Data de referência do período (emissão para DF-e; competência para NFS-e). */
  dataYmd: string | null
  valorCentavos: number
  /** Estimativa barata: não houve leitura de disco. */
  semXml: boolean
  status: string | null
  doc: DfeDocument | NfseCollectedNote
}

const STATUS_SEM_XML = new Set(['RESUMO', 'AGUARDANDO_CIENCIA', 'COLETANDO', 'PENDENTE'])

function nfseDirecao(note: NfseCollectedNote): DfeRelatorioDirecao {
  if (note.direcao === 'entrada') return 'ENTRADA'
  if (note.direcao === 'saida') return 'SAIDA'
  return 'INDETERMINADA'
}

function nfseMes(note: NfseCollectedNote): string | null {
  const competencia = (note.competencia ?? '').trim()
  if (!competencia) return null
  return competencia.slice(0, 7)
}

function nfseDataYmd(note: NfseCollectedNote): string | null {
  const competencia = (note.competencia ?? '').trim()
  if (/^\d{4}-\d{2}$/.test(competencia)) return `${competencia}-01`
  const ymd = extractEmissionYmd(competencia)
  if (ymd) return ymd
  return extractEmissionYmd(note.createdAt)
}

function nfseCancelada(note: NfseCollectedNote): boolean {
  const situacao = (note.situacao ?? '').toLowerCase()
  return situacao === 'cancelada' || situacao === 'canceled'
}

function nfseForaDaLista(note: NfseCollectedNote): boolean {
  return note.tipoDocumento === 'evento' || note.tipoDocumento === 'outro'
}

export interface ColetarDocumentosOptions {
  nfseEnabled: boolean
}

/**
 * Coleta todos os documentos que casam com o filtro. A seleção de modelos é
 * aplicada depois: o mesmo passe serve à listagem de opções (sem restrição de
 * modelo) e à geração.
 */
export function coletarDocumentos(
  db: AppDatabase,
  filtro: DfeRelatorioFiltro,
  options: ColetarDocumentosOptions,
): RelatorioDoc[] {
  const companyId = filtro.companyId.trim()
  if (!companyId) return []
  const dates = (filtro.dates ?? []).map(normalizeYmd).filter((d): d is string => Boolean(d))
  const fromDate = dates.length > 0 ? null : normalizeYmd(filtro.fromDate)
  const toDate = dates.length > 0 ? null : normalizeYmd(filtro.toDate)
  const modelos = new Set((filtro.modelos ?? []).filter(Boolean))
  const direcao: DfeDirecaoFiltro = filtro.direcao ?? 'ALL'
  const incluirCanceladas = filtro.incluirCanceladas !== false
  const resultado: RelatorioDoc[] = []

  const modelosDfe = [...modelos].filter((m) => m !== 'nfse')
  const incluiNfse = modelos.size === 0 || modelos.has('nfse')
  const incluiDfe = modelos.size === 0 || modelosDfe.length > 0

  if (incluiDfe) {
    const docs = docRepo.listAllOrFiltered(db, {
      companyId,
      fromDate,
      toDate,
      direcao,
    })
    for (const doc of docs) {
      const modelo = doc.modelo
      if (modelos.size > 0 && !modelos.has(modelo)) continue
      if (!incluirCanceladas && doc.status === 'CANCELADO') continue
      const dataYmd =
        extractEmissionYmd(doc.dataEmissao) ?? extractEmissionYmd(doc.createdAt) ?? null
      if (dates.length > 0 && (!dataYmd || !dates.includes(dataYmd))) continue
      const semXml = !doc.xmlPath || STATUS_SEM_XML.has(doc.status)
      if (filtro.incluirSemXml === false && semXml) continue
      resultado.push({
        origem: 'dfe',
        modelo,
        chave: doc.chaveAcesso,
        numero: doc.numero,
        serie: doc.serie,
        direcao: doc.direcao ?? 'INDETERMINADA',
        dataYmd,
        valorCentavos: doc.valorCentavos ?? docRepo.parseValorCentavos(doc.valorTotal) ?? 0,
        semXml,
        status: doc.status,
        doc,
      })
    }
  }

  if (incluiNfse && options.nfseEnabled) {
    const notes = nfseRepo.listByClient(db, companyId)
    const fromMes = fromDate ? mesDoYmd(fromDate) : null
    const toMes = toDate ? mesDoYmd(toDate) : null
    const dateMeses = dates.map(mesDoYmd)
    for (const note of notes) {
      if (nfseForaDaLista(note)) continue
      if (!incluirCanceladas && nfseCancelada(note)) continue
      const dir = nfseDirecao(note)
      if (direcao !== 'ALL' && dir !== direcao) continue
      const mes = nfseMes(note)
      const dataYmd = nfseDataYmd(note)
      if (dates.length > 0) {
        const ok = mes ? dateMeses.includes(mes) : Boolean(dataYmd && dates.includes(dataYmd))
        if (!ok) continue
      } else if (fromMes || toMes) {
        if (mes) {
          if (fromMes && mes < fromMes) continue
          if (toMes && mes > toMes) continue
        } else {
          if (!dataYmd) continue
          if (fromDate && dataYmd < fromDate) continue
          if (toDate && dataYmd > toDate) continue
        }
      }
      const semXmlNfse = !note.xmlRelativePath
      if (filtro.incluirSemXml === false && semXmlNfse) continue
      resultado.push({
        origem: 'nfse',
        modelo: 'nfse',
        chave: note.chaveAcesso,
        numero: note.numero,
        serie: null,
        direcao: dir,
        dataYmd,
        valorCentavos: note.valorCentavos ?? 0,
        semXml: semXmlNfse,
        status: note.situacao,
        doc: note,
      })
    }
  }

  return resultado
}

export interface DfeRelatorioModeloResumo {
  modelo: string
  label: string
  sigla: string
  nome: string
  documentos: number
  entrada: number
  saida: number
  semDirecao: number
  semXml: number
  valorCentavos: number
}

export interface DfeRelatorioOpcoes {
  company: { id: string; name: string; document: string | null; uf: string | null } | null
  periodo: { fromDate: string | null; toDate: string | null; dates: string[]; label: string }
  direcao: { entrada: number; saida: number; semDirecao: number; todas: number }
  modelos: DfeRelatorioModeloResumo[]
  total: number
  semXml: number
  valorCentavos: number
  dataMin: string | null
  dataMax: string | null
  estimativaPaginas: number
}

export function descreverPeriodo(filtro: {
  fromDate?: string | null
  toDate?: string | null
  dates?: string[] | null
}): string {
  const dates = (filtro.dates ?? []).map(normalizeYmd).filter((d): d is string => Boolean(d))
  if (dates.length === 1) return formatYmdBr(dates[0])
  if (dates.length > 1) {
    const sorted = [...dates].sort()
    const first = formatYmdBr(sorted[0])
    const last = formatYmdBr(sorted[sorted.length - 1])
    return `${dates.length} dias específicos · ${first} a ${last}`
  }
  const from = normalizeYmd(filtro.fromDate)
  const to = normalizeYmd(filtro.toDate)
  if (from && to) return `${formatYmdBr(from)} a ${formatYmdBr(to)}`
  if (from) return `A partir de ${formatYmdBr(from)}`
  if (to) return `Até ${formatYmdBr(to)}`
  return 'Todo o acervo'
}

/**
 * Resumo das opções do modal: contagens por modelo/direção com o período
 * aplicado e SEM restrição de modelo (as caixas mostram o que existe).
 */
export function resumirOpcoes(
  db: AppDatabase,
  filtro: DfeRelatorioFiltro,
  options: ColetarDocumentosOptions,
): DfeRelatorioOpcoes {
  const docs = coletarDocumentos(
    db,
    { ...filtro, modelos: null, incluirSemXml: true, incluirCanceladas: filtro.incluirCanceladas },
    options,
  )
  const client = getClient(db, filtro.companyId)
  const porModelo = new Map<string, DfeRelatorioModeloResumo>()
  for (const meta of DFE_RELATORIO_MODELOS) {
    if (meta.id === 'nfse' && !options.nfseEnabled) continue
    porModelo.set(meta.id, {
      modelo: meta.id,
      label: meta.label,
      sigla: meta.sigla,
      nome: meta.nome,
      documentos: 0,
      entrada: 0,
      saida: 0,
      semDirecao: 0,
      semXml: 0,
      valorCentavos: 0,
    })
  }
  const direcao = { entrada: 0, saida: 0, semDirecao: 0, todas: 0 }
  let semXml = 0
  let valorCentavos = 0
  let dataMin: string | null = null
  let dataMax: string | null = null

  for (const item of docs) {
    const resumo = porModelo.get(item.modelo)
    if (!resumo) continue
    resumo.documentos += 1
    resumo.valorCentavos += item.valorCentavos
    if (item.semXml) resumo.semXml += 1
    if (item.direcao === 'ENTRADA' || item.direcao === 'AMBAS') {
      resumo.entrada += 1
      direcao.entrada += 1
    }
    if (item.direcao === 'SAIDA' || item.direcao === 'AMBAS') {
      resumo.saida += 1
      direcao.saida += 1
    }
    if (item.direcao === 'INDETERMINADA') {
      resumo.semDirecao += 1
      direcao.semDirecao += 1
    }
    direcao.todas += 1
    if (item.semXml) semXml += 1
    valorCentavos += item.valorCentavos
    if (item.dataYmd) {
      if (!dataMin || item.dataYmd < dataMin) dataMin = item.dataYmd
      if (!dataMax || item.dataYmd > dataMax) dataMax = item.dataYmd
    }
  }

  const modelos = [...porModelo.values()]
  const modelosComDocs = modelos.filter((m) => m.documentos > 0).length
  // Mínimo honesto do relatório analítico: capa + páginas de resumo/tabelas
  // gerais + um divisor por modelo com documentos (a lista detalhada, se
  // pedida, acrescenta páginas).
  const estimativaPaginas = docs.length > 0 ? 3 + modelosComDocs : 0

  return {
    company: client
      ? {
          id: client.id,
          name: client.name,
          document: client.document ?? null,
          uf: client.uf ?? null,
        }
      : null,
    periodo: {
      fromDate: normalizeYmd(filtro.fromDate),
      toDate: normalizeYmd(filtro.toDate),
      dates: (filtro.dates ?? []).map(normalizeYmd).filter((d): d is string => Boolean(d)),
      label: descreverPeriodo(filtro),
    },
    direcao,
    modelos,
    total: docs.length,
    semXml,
    valorCentavos,
    dataMin,
    dataMax,
    estimativaPaginas,
  }
}

/** Agrupa por modelo na ordem fixa do relatório, já ordenado por data. */
export function agruparPorModelo(
  docs: RelatorioDoc[],
  ordem: 'asc' | 'desc' = 'asc',
): Array<{ meta: DfeRelatorioModeloMeta; docs: RelatorioDoc[] }> {
  const grupos: Array<{ meta: DfeRelatorioModeloMeta; docs: RelatorioDoc[] }> = []
  for (const meta of DFE_RELATORIO_MODELOS) {
    const doModelo = docs.filter((d) => d.modelo === meta.id)
    if (doModelo.length === 0) continue
    doModelo.sort((a, b) => {
      const dataA = a.dataYmd ?? ''
      const dataB = b.dataYmd ?? ''
      const cmp = dataA.localeCompare(dataB) || (a.numero ?? '').localeCompare(b.numero ?? '')
      return ordem === 'desc' ? -cmp : cmp
    })
    grupos.push({ meta, docs: doModelo })
  }
  return grupos
}

// ---------------------------------------------------------------------------
// Agregações das operações (o relatório é analítico, não uma pilha de notas)
// ---------------------------------------------------------------------------

export interface OperacoesAgregadas {
  documentos: number
  entrada: number
  saida: number
  ambas: number
  semDirecao: number
  semXml: number
  canceladas: number
  valorCentavos: number
}

export function agregarOperacoes(docs: RelatorioDoc[]): OperacoesAgregadas {
  const agg: OperacoesAgregadas = {
    documentos: 0,
    entrada: 0,
    saida: 0,
    ambas: 0,
    semDirecao: 0,
    semXml: 0,
    canceladas: 0,
    valorCentavos: 0,
  }
  for (const item of docs) {
    agg.documentos += 1
    agg.valorCentavos += item.valorCentavos
    if (item.semXml) agg.semXml += 1
    if (documentoCancelado(item)) agg.canceladas += 1
    if (item.direcao === 'ENTRADA' || item.direcao === 'AMBAS') agg.entrada += 1
    if (item.direcao === 'SAIDA' || item.direcao === 'AMBAS') agg.saida += 1
    if (item.direcao === 'AMBAS') agg.ambas += 1
    if (item.direcao === 'INDETERMINADA') agg.semDirecao += 1
  }
  return agg
}

function documentoCancelado(item: RelatorioDoc): boolean {
  if (item.origem === 'nfse') {
    const note = item.doc as NfseCollectedNote
    return (note.situacao ?? '').toLowerCase() === 'cancelada'
  }
  return item.status === 'CANCELADO'
}

export interface MesAgregado {
  /** AAAA-MM (ou 'sem-data'). */
  mes: string
  documentos: number
  entrada: number
  saida: number
  valorCentavos: number
}

export function agregarPorMes(docs: RelatorioDoc[]): MesAgregado[] {
  const mapa = new Map<string, MesAgregado>()
  for (const item of docs) {
    const mes = item.dataYmd ? item.dataYmd.slice(0, 7) : 'sem-data'
    const atual = mapa.get(mes) ?? {
      mes,
      documentos: 0,
      entrada: 0,
      saida: 0,
      valorCentavos: 0,
    }
    atual.documentos += 1
    atual.valorCentavos += item.valorCentavos
    if (item.direcao === 'ENTRADA' || item.direcao === 'AMBAS') atual.entrada += 1
    if (item.direcao === 'SAIDA' || item.direcao === 'AMBAS') atual.saida += 1
    mapa.set(mes, atual)
  }
  return [...mapa.values()].sort((a, b) => a.mes.localeCompare(b.mes))
}

export interface SituacaoAgregada {
  status: string
  documentos: number
  valorCentavos: number
}

export function agregarPorSituacao(docs: RelatorioDoc[]): SituacaoAgregada[] {
  const mapa = new Map<string, SituacaoAgregada>()
  for (const item of docs) {
    const status = (item.status ?? 'nao-informado').trim() || 'nao-informado'
    const atual = mapa.get(status) ?? { status, documentos: 0, valorCentavos: 0 }
    atual.documentos += 1
    atual.valorCentavos += item.valorCentavos
    mapa.set(status, atual)
  }
  return [...mapa.values()].sort(
    (a, b) => b.documentos - a.documentos || a.status.localeCompare(b.status),
  )
}

export type RelatorioPapel = 'Emitente' | 'Destinatário' | 'Tomador'
export type RelatorioPolo = 'entrada' | 'saida'

export interface ContraparteAgregada {
  papel: RelatorioPapel
  nome: string
  documento: string | null
  documentos: number
  valorCentavos: number
}

/** A operação participa do polo? AMBAS participa dos dois. */
export function incluiPolo(item: RelatorioDoc, polo: RelatorioPolo): boolean {
  if (polo === 'entrada') return item.direcao === 'ENTRADA' || item.direcao === 'AMBAS'
  return item.direcao === 'SAIDA' || item.direcao === 'AMBAS'
}

/**
 * Contraparte de cada operação do ponto de vista da empresa:
 * recebida → emitente; emitida → tomador (CT-e) ou destinatário (NF-e).
 * `polo` força a leitura (uma nota AMBAS tem fornecedor E cliente distinto).
 * A NFS-e emitida não indexa o tomador na linha, então não entra no ranking.
 */
export function contraparteDe(
  item: RelatorioDoc,
  polo?: RelatorioPolo,
): Omit<ContraparteAgregada, 'documentos' | 'valorCentavos'> | null {
  const direcao = polo === 'entrada' ? 'ENTRADA' : polo === 'saida' ? 'SAIDA' : item.direcao
  if (item.origem === 'nfse') {
    const note = item.doc as NfseCollectedNote
    if (direcao !== 'ENTRADA') return null
    const nome = (note.emitenteNome ?? '').trim()
    const documento = (note.emitenteDocumento ?? '').replace(/\D/g, '') || null
    if (!nome && !documento) return null
    return { papel: 'Emitente', nome: nome || 'Emitente não informado', documento }
  }
  const doc = item.doc as DfeDocument
  if (direcao === 'SAIDA') {
    if ((doc.tomadorNome ?? '').trim() || (doc.tomadorCnpj ?? '').trim()) {
      return {
        papel: 'Tomador',
        nome: (doc.tomadorNome ?? '').trim() || 'Tomador não informado',
        documento: (doc.tomadorCnpj ?? '').replace(/\D/g, '') || null,
      }
    }
    const nome = (doc.destinatarioNome ?? '').trim()
    const documento = (doc.destinatarioCnpj ?? '').replace(/\D/g, '') || null
    if (!nome && !documento) return null
    return { papel: 'Destinatário', nome: nome || 'Destinatário não informado', documento }
  }
  const nome = (doc.emitenteNome ?? '').trim()
  const documento = (doc.emitenteCnpj ?? '').replace(/\D/g, '') || null
  if (!nome && !documento) return null
  return { papel: 'Emitente', nome: nome || 'Emitente não informado', documento }
}

function agruparContrapartes(
  docs: RelatorioDoc[],
  polo?: RelatorioPolo,
): Map<string, ContraparteAgregada> {
  const mapa = new Map<string, ContraparteAgregada>()
  for (const item of docs) {
    const parte = contraparteDe(item, polo)
    if (!parte) continue
    const id = `${parte.papel}|${parte.documento ?? parte.nome.toLowerCase()}`
    const atual = mapa.get(id) ?? { ...parte, documentos: 0, valorCentavos: 0 }
    atual.documentos += 1
    atual.valorCentavos += item.valorCentavos
    mapa.set(id, atual)
  }
  return mapa
}

export function agregarContrapartes(docs: RelatorioDoc[], limite = 15): ContraparteAgregada[] {
  return [...agruparContrapartes(docs).values()]
    .sort((a, b) => b.documentos - a.documentos || b.valorCentavos - a.valorCentavos)
    .slice(0, limite)
}

export interface RankingContrapartes {
  itens: ContraparteAgregada[]
  /** Restante além do topo, agregado (o relatório nunca finge que só existe o topo). */
  outros: { documentos: number; valorCentavos: number } | null
  /** Operações do polo cuja contraparte não está indexada na linha. */
  naoIdentificadas: number
}

/**
 * Ranking por VALOR de um polo: responde "comprou mais de quem?" (entrada)
 * e "emitiu mais nota para quem?" (saída). Distinto das tabelas, que ordenam
 * por quantidade de operações.
 */
export function rankingContrapartes(
  docs: RelatorioDoc[],
  polo: RelatorioPolo,
  limite = 6,
): RankingContrapartes {
  const mapa = new Map<string, ContraparteAgregada>()
  let naoIdentificadas = 0
  for (const item of docs) {
    if (!incluiPolo(item, polo)) continue
    const parte = contraparteDe(item, polo)
    if (!parte) {
      naoIdentificadas += 1
      continue
    }
    const id = `${parte.papel}|${parte.documento ?? parte.nome.toLowerCase()}`
    const atual = mapa.get(id) ?? { ...parte, documentos: 0, valorCentavos: 0 }
    atual.documentos += 1
    atual.valorCentavos += item.valorCentavos
    mapa.set(id, atual)
  }
  const ordenadas = [...mapa.values()].sort(
    (a, b) => b.valorCentavos - a.valorCentavos || b.documentos - a.documentos,
  )
  const resto = ordenadas.slice(limite)
  return {
    itens: ordenadas.slice(0, limite),
    outros:
      resto.length > 0
        ? {
            documentos: resto.reduce((acc, c) => acc + c.documentos, 0),
            valorCentavos: resto.reduce((acc, c) => acc + c.valorCentavos, 0),
          }
        : null,
    naoIdentificadas,
  }
}

export type CompletudeId = 'comXml' | 'semXml' | 'cancelados'

export interface CompletudeAgregada {
  id: CompletudeId
  label: string
  documentos: number
}

/** Retrato honesto do acervo: com XML, ainda sem XML (chave) e cancelados. */
export function agruparCompletude(docs: RelatorioDoc[]): CompletudeAgregada[] {
  const contagem: Record<CompletudeId, number> = { comXml: 0, semXml: 0, cancelados: 0 }
  for (const item of docs) {
    if (documentoCancelado(item)) contagem.cancelados += 1
    else if (item.semXml) contagem.semXml += 1
    else contagem.comXml += 1
  }
  return [
    { id: 'comXml', label: 'Com XML', documentos: contagem.comXml },
    { id: 'semXml', label: 'Sem XML (chave)', documentos: contagem.semXml },
    { id: 'cancelados', label: 'Cancelados', documentos: contagem.cancelados },
  ]
}

/** Nome de arquivo seguro e previsível do relatório. */
export function nomeArquivoRelatorio(
  empresa: string | null | undefined,
  filtro: DfeRelatorioFiltro,
  geradoEm: Date,
): string {
  const slug = (empresa ?? 'empresa')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const dates = (filtro.dates ?? []).map(normalizeYmd).filter(Boolean) as string[]
  let periodo: string
  if (dates.length === 1) periodo = dates[0]!
  else if (dates.length > 1) periodo = `${dates[0]}--${dates[dates.length - 1]}`
  else {
    const from = normalizeYmd(filtro.fromDate)
    const to = normalizeYmd(filtro.toDate)
    periodo = from && to ? `${from}--${to}` : from ? `desde-${from}` : to ? `ate-${to}` : 'acervo'
  }
  const stamp = `${geradoEm.getFullYear()}${String(geradoEm.getMonth() + 1).padStart(2, '0')}${String(
    geradoEm.getDate(),
  ).padStart(2, '0')}-${String(geradoEm.getHours()).padStart(2, '0')}${String(
    geradoEm.getMinutes(),
  ).padStart(2, '0')}`
  return `Relatorio-Documentos-Fiscais-${slug}-${periodo}-${stamp}.pdf`
}

/** Rótulo legível da direção para capa/sumário. */
export function rotuloDirecao(direcao: DfeDirecaoFiltro | null | undefined): string {
  if (direcao === 'ENTRADA') return 'Entradas (tomadas/recebidas)'
  if (direcao === 'SAIDA') return 'Saídas (prestadas/emitidas)'
  return 'Entradas e saídas'
}

/** Rótulo dos modelos escolhidos (vazio = todos). */
export function rotuloModelos(modelos: string[] | null | undefined): string {
  const ids = (modelos ?? []).filter(Boolean)
  if (ids.length === 0) return 'Todos os modelos'
  return ids
    .map((id) => modeloMeta(id)?.label ?? id)
    .sort((a, b) => {
      const ma = DFE_RELATORIO_MODELOS.find((m) => m.label === a)
      const mb = DFE_RELATORIO_MODELOS.find((m) => m.label === b)
      return (ma?.ordem ?? 99) - (mb?.ordem ?? 99)
    })
    .join(' · ')
}

export function nfseModuleEnabled(settings: AppSettings): boolean {
  return settings.nfseModuleEnabled !== false
}
