import { createHash } from 'node:crypto'
import type { AppDatabase } from '../db/database'
import * as portalJobsRepo from './repositories/dfe-portal-jobs'
import { parseSigaXlsx, type SigaChaveExtraida, type SigaIndicadoresLinha } from './dfe-siga-xlsx'

/**
 * Orquestração da coleta de saída 100% via SIGA/SEFAZ-CE (sem DT-e/SIGET):
 *
 *   fonte SIGA (sessão background invisível, ver `SigaXlsxFonte`)
 *     -> XLSX analítico por modelo (55 NF-e / 65 NFC-e), visão Emissor
 *     -> parse fail-closed (chaves com DV válido, emitente ∈ empresa)
 *     -> fila existente `dfe_portal_jobs` (origem 'siga-xlsx'), drenada pelo
 *        worker do portal CE mTLS e ingeriada como SAÍDA.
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
}

export interface SigaXlsxFonte {
  /** Baixa o XLSX analítico (Emissor) de um modelo no período. */
  obter(input: {
    companyId: string
    cnpj: string
    modelo: '55' | '65'
    periodoIni?: string
    periodoFim?: string
  }): Promise<SigaXlsxArquivo[]>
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
}

export async function executarColetaSiga(
  input: ExecutarColetaSigaInput,
): Promise<ColetaSigaResumo> {
  if (!input.fonte) throw new SigaFonteNaoCalibradaError()
  const modelos = [...new Set(input.modelos)]
  if (modelos.length === 0) {
    throw new Error('Informe ao menos um modelo (NF-e 55 e/ou NFC-e 65).')
  }
  const anoReferencia =
    (input.periodoIni ? Number(input.periodoIni.slice(0, 4)) : 0) || new Date().getFullYear()
  const resumos: ColetaSigaModeloResumo[] = []
  let indicadores: SigaIndicadoresLinha[] | undefined
  let totalEnfileiradas = 0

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
      chaves: [],
      diagnosticos: [],
    }
    const arquivos = await input.fonte.obter({
      companyId: input.companyId,
      cnpj: input.cnpj,
      modelo,
      periodoIni: input.periodoIni,
      periodoFim: input.periodoFim,
    })
    for (const arquivo of arquivos) {
      const parse = parseSigaXlsx({
        bytes: arquivo.bytes,
        nomeArquivo: arquivo.nomeArquivo,
        cnpjsPermitidos: input.cnpjsPermitidos,
        anoReferencia,
        periodoIni: input.periodoIni,
        periodoFim: input.periodoFim,
        modelosAceitos: [modelo],
      })
      resumo.layout = parse.layout
      resumo.duplicadas += parse.duplicadas
      resumo.rejeitadas += parse.rejeitadas.length
      resumo.diagnosticos.push(...parse.diagnosticos)
      if (parse.layout === 'indicadores') {
        // Resumo agregado: vira oráculo de conciliação, nunca fonte de chaves.
        indicadores = [...(indicadores ?? []), ...(parse.indicadores ?? [])]
        continue
      }
      const sourceRef = `siga:${modelo}:${parse.arquivo.sha256.slice(0, 12)}`
      resumo.chavesUnicas += parse.chavesUnicas.length
      for (const chave of parse.chavesUnicas) {
        resumo.chaves.push(chave)
        if (chave.situacao === 'denegada') {
          // Denegada não tem XML autorizado: conta p/ conciliação, não baixa.
          resumo.denegadas += 1
          continue
        }
        if (chave.situacao === 'cancelada') resumo.canceladas += 1
        const { inserted } = portalJobsRepo.enqueue(input.db, {
          companyId: input.companyId,
          cnpj: input.cnpj,
          chaveAcesso: chave.chaveAcesso,
          origem: 'siga-xlsx',
          sourceRef,
        })
        if (inserted) {
          resumo.enfileiradas += 1
          totalEnfileiradas += 1
        } else {
          resumo.jaExistiam += 1
        }
      }
    }
    resumos.push(resumo)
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
