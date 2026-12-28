import { createHash } from 'node:crypto'
import type { AppDatabase } from '../db/database'
import * as chaveJobsRepo from './repositories/dfe-chave-jobs'
import * as docRepo from './repositories/dfe-documents'
import { ingestEmittedBatch, extractZipEntries, type DfeSaidaInputFile } from './dfe-saida-ingest'
import type { SigaTipoOperacao } from './siga-api-client'
import { ANO_INICIO_SIGA } from '@shared/periodo'
import {
  parseSigaItens,
  parseSigaXlsx,
  type SigaChaveExtraida,
  type SigaIndicadoresLinha,
} from './dfe-siga-xlsx'

/** Direção da coleta SIGA; o contrato canônico vive no cliente tipado. */
export type { SigaTipoOperacao }

/**
 * Orquestração da coleta de saída 100% via SIGA/SEFAZ-CE (sem DT-e/SIGET):
 *   - Quando periodoIni/periodoFim são informados, usa-se esse range.
 *   - Quando não informados (coleta "todo período"), usa-se o range completo
 *     de ANO_INICIO_SIGA (2019) até o mês corrente.
 *   - Isso garante que ABSOLUTAMENTE TODAS as chaves sejam trazidas mês a mês
 *     de todos os anos, sem perder dados anteriores.
 *
 *   fonte SIGA (sessão background invisível, ver `SigaXlsxFonte`)
 *     -> XLSX analítico por modelo (55 NF-e / 65 NFC-e), visão Emissor
 *     -> parse fail-closed (chaves com DV válido, emitente ∈ empresa)
 *     -> fila durável `dfe_chave_jobs` (origem 'siga-xlsx'), drenada pelo
 *        worker fiscal com o certificado da empresa e ingerida como SAÍDA/ENTRADA.
 *
 * A fonte real (login por certificado no SIGA, solicitar a exportação,
 * aguardar em Downloads e baixar o XLSX) exige calibração dos endpoints da
 * SPA `/api/v1` numa sessão real — enquanto não calibrada, `fonte` fica
 * ausente e a coleta falha fechada com `SigaFonteNaoCalibradaError`, nunca
 * com lista vazia silenciosa (mesmo padrão de `dfe-siga-scan.ts`).
 */

export class SigaFonteNaoCalibradaError extends Error {
  readonly code = 'siga-fonte-nao-calibrada'
  constructor() {
    super(
      'A coleta automática pelo SIGA ainda não foi calibrada neste ambiente (endpoint da exportação analítica). Rode a sondagem scripts/spike/siga-xlsx-probe.ts com o certificado da empresa de teste.',
    )
    this.name = 'SigaFonteNaoCalibradaError'
  }
}

export interface SigaXlsxArquivo {
  bytes: Buffer
  nomeArquivo: string
  /**
   * Listagem por documento devolvida pelo SIGA em JSON (endpoint `itens`),
   * usada quando a exportação XLSX não está disponível. Vazio/ausente =
   * arquivo XLSX normal em `bytes`.
   */
  itens?: Array<Record<string, unknown>>
  /** Aviso de coleta parcial (ex.: página N falhou) para a auditoria. */
  aviso?: string
}

export interface SigaXlsxFonte {
  /** Baixa o XLSX analítico (Emissor) de um modelo no período. */
  obter(input: {
    companyId: string
    cnpj: string
    modelo: '55' | '65'
    periodoIni?: string
    periodoFim?: string
    /** Mantém a sessão aberta entre chamadas da mesma empresa. */
    manterAberta?: boolean
    /** Formato pedido ao endpoint de downloads (XML tenta o lote fiscal). */
    formatoArquivo?: 'XLSX' | 'XML'
    /** Direção da consulta: SAIDA (emitidas) ou ENTRADA (destinadas). */
    tipoOperacao?: SigaTipoOperacao
  }): Promise<SigaXlsxArquivo[]>
  /** Fecha a sessão mantida aberta por `manterAberta` (idempotente). */
  encerrar?(companyId: string): Promise<void> | void
}

/**
 * Classifica o arquivo baixado do SIGA pelos bytes (nunca pela extensão):
 * XLSX é um ZIP com `[Content_Types].xml`/`xl/`; um lote fiscal é ZIP de XMLs
 * ou XML solto. Assim o mesmo código aceita o formato que o backend suportar.
 */
export function classificarArquivoSiga(bytes: Buffer): 'xml' | 'xlsx' | 'outro' {
  if (!bytes || bytes.length === 0) return 'outro'
  const inicio = bytes.subarray(0, 64).toString('utf8').trimStart()
  if (inicio.startsWith('<')) return 'xml'
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      const entries = extractZipEntries(bytes)
      const temContentTypes = entries.some((e) => e.name === '[Content_Types].xml')
      const xmlsFiscais = entries.filter((e) => /\.xml$/i.test(e.name) && !e.name.startsWith('xl/'))
      if (!temContentTypes && xmlsFiscais.length > 0) return 'xml'
      if (temContentTypes || entries.some((e) => e.name.startsWith('xl/'))) return 'xlsx'
    } catch {
      return 'outro'
    }
  }
  return 'outro'
}

export interface ColetaSigaModeloResumo {
  modelo: '55' | '65'
  layout: 'indicadores' | 'analitico' | null
  chavesUnicas: number
  enfileiradas: number
  jaExistiam: number
  canceladas: number
  denegadas: number
  duplicadas: number
  rejeitadas: number
  /** XMLs fiscais importados do lote baixado (formato XML suportado). */
  xmlsImportados: number
  /** XMLs do lote recusados pela ingestão (assinatura, posse, etc.). */
  xmlsRejeitados: number
  /** Chaves válidas por localização (todas as extraídas, antes do enqueue). */
  chaves: Array<SigaChaveExtraida>
  diagnosticos: string[]
}

export interface ColetaSigaResumo {
  companyId: string
  cnpj: string
  modelos: ColetaSigaModeloResumo[]
  indicadores?: SigaIndicadoresLinha[]
  totalEnfileiradas: number
}

export interface ExecutarColetaSigaInput {
  db: AppDatabase
  /** Ausente = fonte ainda não calibrada: falha fechada, nada é enfileirado. */
  fonte?: SigaXlsxFonte
  companyId: string
  /** CNPJ-âncora (14d) gravado nos jobs. */
  cnpj: string
  /** CNPJs emitentes permitidos (âncora + vínculos da empresa). */
  cnpjsPermitidos: string[]
  modelos: Array<'55' | '65'>
  periodoIni?: string
  periodoFim?: string
  /** Mantém a sessão SIGA aberta entre coletas da mesma empresa. */
  manterSessao?: boolean
  /** Formato pedido ao SIGA; XML tenta o lote fiscal (fallback XLSX na fonte). */
  formatoArquivo?: 'XLSX' | 'XML'
  /** Direção: SAIDA (default) ou ENTRADA (NFC-e destinada aos clientes). */
  tipoOperacao?: SigaTipoOperacao
  /** Raiz do acervo para importar XMLs devolvidos pelo SIGA. */
  rootPath?: string
  /** Seam de teste: ingestão do lote XML (default ingestEmittedBatch). */
  ingerirXml?: (files: DfeSaidaInputFile[]) => Promise<{
    importados: number
    atualizados: number
    rejeitados: number | unknown[]
  }>
}

export async function executarColetaSiga(
  input: ExecutarColetaSigaInput,
): Promise<ColetaSigaResumo> {
  if (!input.fonte) throw new SigaFonteNaoCalibradaError()
  const modelos = [...new Set(input.modelos)]
  if (modelos.length === 0) {
    throw new Error('Informe ao menos um modelo (NF-e 55 e/ou NFC-e 65).')
  }
  // Quando não houver período informado, usa-se o ano inicial do SIGA (2019)
  // para garantir coleta "todo período" de todas as chaves mês a mês.
  // Se usuário informar período, usa-se o ano informado.
  const anoReferencia = input.periodoIni ? Number(input.periodoIni.slice(0, 4)) : ANO_INICIO_SIGA
  const resumos: ColetaSigaModeloResumo[] = []
  let indicadores: SigaIndicadoresLinha[] | undefined
  let totalEnfileiradas = 0

  try {
    for (const modelo of modelos) {
      const resumo: ColetaSigaModeloResumo = {
        modelo,
        layout: null,
        chavesUnicas: 0,
        enfileiradas: 0,
        jaExistiam: 0,
        canceladas: 0,
        denegadas: 0,
        duplicadas: 0,
        rejeitadas: 0,
        xmlsImportados: 0,
        xmlsRejeitados: 0,
        chaves: [],
        diagnosticos: [],
      }
      const arquivos = await input.fonte.obter({
        companyId: input.companyId,
        cnpj: input.cnpj,
        modelo,
        periodoIni: input.periodoIni,
        periodoFim: input.periodoFim,
        manterAberta: input.manterSessao === true,
        formatoArquivo: input.formatoArquivo,
        tipoOperacao: input.tipoOperacao,
      })
      for (const arquivo of arquivos) {
        // Lote fiscal (XML/ZIP) devolvido pelo SIGA: entra no acervo pelo
        // mesmo caminho validado da importação de emitidas (assinatura,
        // posse, idempotência) e não passa pelo parser de planilha.
        const classe = arquivo.itens ? 'outro' : classificarArquivoSiga(arquivo.bytes)
        if (classe === 'xml') {
          if (input.tipoOperacao === 'ENTRADA') {
            // Ingestão de emitidas não vale para entrada; o XML de entrada
            // segue pelo fluxo DF-e/SVRS a partir da chave.
            resumo.diagnosticos.push('xml-de-entrada-nao-ingerido-pelo-siga')
            continue
          }
          if (!input.ingerirXml && !input.rootPath) {
            resumo.diagnosticos.push('xml-do-siga-sem-raiz-de-armazenamento')
            continue
          }
          const ingerir =
            input.ingerirXml ??
            ((files: DfeSaidaInputFile[]) =>
              ingestEmittedBatch(input.db, input.rootPath!, input.companyId, files, {
                consultaCnpj: input.cnpj,
              }))
          try {
            const ing = await ingerir([{ name: arquivo.nomeArquivo, data: arquivo.bytes }])
            resumo.xmlsImportados += ing.importados + ing.atualizados
            resumo.xmlsRejeitados += Array.isArray(ing.rejeitados)
              ? ing.rejeitados.length
              : Number(ing.rejeitados ?? 0)
          } catch (err) {
            resumo.diagnosticos.push(
              `xml-do-siga-falhou: ${err instanceof Error ? err.message.slice(0, 160) : 'erro'}`,
            )
          }
          continue
        }
        const parse = arquivo.itens
          ? parseSigaItens({
              itens: arquivo.itens,
              cnpjsPermitidos: input.cnpjsPermitidos,
              periodoIni: input.periodoIni,
              periodoFim: input.periodoFim,
              modelosAceitos: [modelo],
              direcao: input.tipoOperacao,
            })
          : parseSigaXlsx({
              bytes: arquivo.bytes,
              nomeArquivo: arquivo.nomeArquivo,
              cnpjsPermitidos: input.cnpjsPermitidos,
              anoReferencia,
              periodoIni: input.periodoIni,
              periodoFim: input.periodoFim,
              modelosAceitos: [modelo],
              direcao: input.tipoOperacao,
            })
        if (arquivo.aviso) resumo.diagnosticos.push(arquivo.aviso)
        resumo.layout = parse.layout
        resumo.duplicadas += parse.duplicadas
        resumo.rejeitadas += parse.rejeitadas.length
        resumo.diagnosticos.push(...parse.diagnosticos)
        if (parse.layout === 'indicadores') {
          // Resumo agregado: vira oráculo de conciliação, nunca fonte de chaves.
          indicadores = [...(indicadores ?? []), ...(parse.indicadores ?? [])]
          continue
        }
        resumo.chavesUnicas += parse.chavesUnicas.length
        for (const chave of parse.chavesUnicas) {
          resumo.chaves.push(chave)
          if (chave.situacao === 'denegada') {
            // Denegada não tem XML autorizado: conta p/ conciliação, não baixa.
            resumo.denegadas += 1
            continue
          }
          if (chave.situacao === 'cancelada') resumo.canceladas += 1
          // Já arquivado com XML: não reenfileira. Uma empresa com milhares de
          // notas por mês não pode gerar milhares de jobs por uma chave que já
          // está no acervo (resumo ainda pendente continua na fila).
          const arquivado = docRepo.getByChave(input.db, input.companyId, chave.chaveAcesso)
          if (
            arquivado?.xmlPath &&
            !['RESUMO', 'AGUARDANDO_CIENCIA', 'COLETANDO'].includes(arquivado.status)
          ) {
            resumo.jaExistiam += 1
            continue
          }
          // Fonte primária do XML é o DF-e por chave (consChNFe), não o
          // portal com captcha. A fila de chaves é durável e idempotente.
          const { enfileiradas, reabertas } = chaveJobsRepo.enqueue(input.db, {
            companyId: input.companyId,
            cnpj: input.cnpj,
            chaves: [chave.chaveAcesso],
            origem: input.tipoOperacao === 'ENTRADA' ? 'siga-xlsx-entrada' : 'siga-xlsx',
          })
          if (enfileiradas + reabertas > 0) {
            resumo.enfileiradas += 1
            totalEnfileiradas += 1
          } else {
            resumo.jaExistiam += 1
          }
        }
      }
      resumos.push(resumo)
    }
  } finally {
    // Sessão compartilhada entre competências: o runner encerra ao final do
    // lote da empresa (`manterSessao`); fora dele, fecha sempre.
    if (input.manterSessao !== true) {
      try {
        await input.fonte.encerrar?.(input.companyId)
      } catch {
        /* sessão já encerrada */
      }
    }
  }

  return {
    companyId: input.companyId,
    cnpj: input.cnpj,
    modelos: resumos,
    indicadores,
    totalEnfileiradas,
  }
}

/** Hash curto de correlação (nunca a chave completa) p/ logs da coleta. */
export function correlacaoArquivo(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 12)
}
