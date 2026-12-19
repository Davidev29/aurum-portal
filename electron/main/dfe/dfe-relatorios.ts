import type { AppDatabase } from '../db/database'
import type { AppSettings } from '../../../shared/types'
import { getClient } from '../db/repositories/clients'
import {
  agruparPorModelo,
  coletarDocumentos,
  descreverPeriodo,
  nfseModuleEnabled,
  nomeArquivoRelatorio,
  resumirOpcoes,
  rotuloDirecao,
  rotuloModelos,
  type DfeRelatorioFiltro,
  type DfeRelatorioOpcoes,
} from './dfe-relatorios-dados'
import { montarRelatorioPdf, type RelatorioPdfResultado } from './dfe-relatorios-pdf'

/**
 * Orquestrador do relatório fiscal: consulta o acervo (DF-e + NFS-e), agrega
 * as operações e entrega o PDF analítico em base64 para o renderer.
 *
 * Somente leitura: não lê XML, não consulta a SEFAZ, não grava e não move nada.
 * Documentos ainda sem XML continuam contados (e listados pela chave quando o
 * detalhamento está ligado).
 */

export interface DfeRelatorioDeps {
  db: AppDatabase
  settings: AppSettings
  filtro: DfeRelatorioFiltro
}

export interface DfeRelatorioResultado {
  pdfBase64: string
  filename: string
  pageCount: number
  documentos: number
  emitidas: number
  recebidas: number
  semXml: number
  truncado: boolean
  omitidos: number
  valorCentavos: number
  porModelo: RelatorioPdfResultado['porModelo']
  geradoEm: string
  periodoLabel: string
  direcaoLabel: string
  modelosLabel: string
}

export function opcoesRelatorio(deps: DfeRelatorioDeps): DfeRelatorioOpcoes {
  return resumirOpcoes(deps.db, deps.filtro, { nfseEnabled: nfseModuleEnabled(deps.settings) })
}

export async function gerarRelatorioFiscal(deps: DfeRelatorioDeps): Promise<DfeRelatorioResultado> {
  const nfseEnabled = nfseModuleEnabled(deps.settings)
  const docs = coletarDocumentos(deps.db, deps.filtro, { nfseEnabled })
  const grupos = agruparPorModelo(docs, deps.filtro.ordem ?? 'asc')
  const geradoEm = new Date()
  const empresa = getClient(deps.db, deps.filtro.companyId)

  const pdf = await montarRelatorioPdf({
    empresa: { name: empresa?.name ?? 'Empresa', document: empresa?.document ?? null },
    filtros: {
      periodoLabel: descreverPeriodo(deps.filtro),
      direcaoLabel: rotuloDirecao(deps.filtro.direcao),
      direcao: deps.filtro.direcao ?? 'ALL',
      modelosLabel: rotuloModelos(deps.filtro.modelos),
      incluirSemXml: deps.filtro.incluirSemXml !== false,
      incluirCanceladas: deps.filtro.incluirCanceladas !== false,
      ordem: deps.filtro.ordem ?? 'asc',
    },
    grupos,
    detalharOperacoes: deps.filtro.detalharOperacoes !== false,
    incluirGraficos: deps.filtro.incluirGraficos !== false,
    geradoEm,
  })

  return {
    pdfBase64: Buffer.from(pdf.bytes).toString('base64'),
    filename: nomeArquivoRelatorio(empresa?.name, deps.filtro, geradoEm),
    pageCount: pdf.pageCount,
    documentos: pdf.documentos,
    emitidas: pdf.emitidas,
    recebidas: pdf.recebidas,
    semXml: pdf.semXml,
    truncado: pdf.truncado,
    omitidos: pdf.omitidos,
    valorCentavos: pdf.valorCentavos,
    porModelo: pdf.porModelo,
    geradoEm: geradoEm.toISOString(),
    periodoLabel: descreverPeriodo(deps.filtro),
    direcaoLabel: rotuloDirecao(deps.filtro.direcao),
    modelosLabel: rotuloModelos(deps.filtro.modelos),
  }
}
