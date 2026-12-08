import { enviarManifestacao } from './dfe-manifestacao-client'
import { modeloFromChave } from './dfe-parser'
import { logger } from '../logger'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import * as jobsRepo from './repositories/dfe-jobs'
import type { AppDatabase } from '../db/database'

const URLS = {
  producao: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
}

const EVENTO_SUCESSO = new Set(['135', '136', '128', '573', '650', '651', ''])

/** Teto de manifestações automáticas por invocação (ronda). O excedente fica para as próximas. */
export const DEFAULT_CIENCIA_LIMIT_PER_RUN = 100

export interface CienciaTransport {
  fetchImpl: typeof fetch
  pfx?: Buffer
  passphrase?: string
}

export interface ProcessarCienciaOptions {
  /** Máx. de documentos manifestados nesta invocação. Default 100; `0` = nenhum. */
  limit?: number
  /** Intervalo entre chamadas à SEFAZ (ms). Default 0 (compatível com chamadas manuais/testes). */
  pacingMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

function digitsOnly(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

/**
 * Ciência (210210/210200) só existe para quem é destinatário/tomador (ou
 * autorizado) da operação. Resumo de SAÍDA (emitente == CNPJ da consulta)
 * nunca é manifestado: vai direto à completude por chave.
 * - dest/tomador == CNPJ do transporte → elegível;
 * - sem dest/tomador e emitente != CNPJ, com consultaCnpj == CNPJ → resumo de
 *   entrada inferida → elegível.
 */
export function isCienciaEligibleDoc(
  doc: {
    emitenteCnpj?: string | null
    destinatarioCnpj?: string | null
    tomadorCnpj?: string | null
    consultaCnpj?: string | null
  },
  cnpj: string,
): boolean {
  const emp = digitsOnly(cnpj)
  if (!emp) return false
  const destD = digitsOnly(doc.destinatarioCnpj)
  const tomD = digitsOnly(doc.tomadorCnpj)
  if (destD || tomD) return destD === emp || tomD === emp
  const emitD = digitsOnly(doc.emitenteCnpj)
  if (emitD === emp) return false
  const consultaD = digitsOnly(doc.consultaCnpj)
  if (consultaD) return consultaD === emp
  // Legado sem proveniência (consulta_cnpj nula em linhas pré-migração): o
  // resumo foi arquivado na empresa pela coleta; elegível como entrada, salvo
  // emitente filial de mesma raiz (saída da própria empresa).
  const raizEmp = emp.length === 14 ? emp.slice(0, 8) : ''
  const raizEmit = emitD.length === 14 ? emitD.slice(0, 8) : ''
  return !(raizEmp && raizEmit && raizEmit === raizEmp)
}

function sanitize(text: string): string {
  return text
    .replace(/\b\d{44}\b/g, '[CHAVE]')
    .replace(/\b\d{14}\b/g, '[REDACTED]')
    .replace(/\b\d{11}\b/g, '[REDACTED]')
    .slice(0, 500)
}

export async function processarCiencia(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao',
  transport: CienciaTransport,
  options?: ProcessarCienciaOptions,
): Promise<number> {
  const limit = options?.limit ?? DEFAULT_CIENCIA_LIMIT_PER_RUN
  if (limit <= 0) return 0
  const fetchImpl = transport.fetchImpl
  const signer =
    transport.pfx?.length && transport.passphrase
      ? { pfx: transport.pfx, passphrase: transport.passphrase }
      : undefined
  // Defesa em profundidade: ciência do destinatário (210210/210200) só existe
  // para NF-e modelo 55. CT-e/MDF-e/NFC-e em RESUMO nunca são manifestados.
  const nowMs = options?.now?.() ?? Date.now()
  const docs: docRepo.DfeDocument[] = docRepo
    .listByCompanyAndModelo(db, companyId)
    .filter(
      (d) =>
        d.status === 'RESUMO' &&
        (modeloFromChave(d.chaveAcesso) === '55' || d.modelo === '55') &&
        // Defesa em profundidade: resumo de saída (emitente == transporte) sai
        // deste lote — ciência é só do destinatário/tomador/autorizado.
        isCienciaEligibleDoc(d, cnpj),
    )
    .sort((a, b) => {
      // 1) Banda da janela de 10 dias primeiro (ciência direta libera o XML
      //    completo pela distribuição); 2) menos tentados recentemente
      //    (updatedAt asc — anti-starvation); 3) emissão mais antiga.
      const band = (d: docRepo.DfeDocument): number => {
        const issued = d.dataEmissao ? Date.parse(d.dataEmissao) : NaN
        return Number.isFinite(issued) && nowMs - issued <= 10 * 86_400_000 ? 0 : 1
      }
      return (
        band(a) - band(b) ||
        String(a.updatedAt).localeCompare(String(b.updatedAt)) ||
        String(a.dataEmissao ?? '').localeCompare(String(b.dataEmissao ?? ''))
      )
    })
    .slice(0, limit)

  const sleep =
    options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let count = 0
  for (let i = 0; i < docs.length; i++) {
    const d = docs[i]!
    if (i > 0 && (options?.pacingMs ?? 0) > 0) await sleep(options!.pacingMs!)
    try {
      let tpEventoUsed = '210210'
      let descUsed = 'Ciencia da Operacao'
      let res = await enviarManifestacao(
        URLS[ambiente],
        {
          cnpj,
          chaveAcesso: d.chaveAcesso,
          tpEvento: '210210',
          tpAmb: ambiente === 'producao' ? '1' : '2',
        },
        fetchImpl,
        signer,
      )
      // cStat 596: Ciência apresentada após o prazo de 10 dias da emissão.
      // Na NT 2012.002 / NT 2014.002, fora dos 10 dias a SEFAZ só libera o XML
      // completo (procNFe) mediante Confirmação da Operação (210200, prazo 180 dias).
      if (res.cStat === '596') {
        tpEventoUsed = '210200'
        descUsed = 'Confirmacao da Operacao'
        res = await enviarManifestacao(
          URLS[ambiente],
          {
            cnpj,
            chaveAcesso: d.chaveAcesso,
            tpEvento: '210200',
            tpAmb: ambiente === 'producao' ? '1' : '2',
          },
          fetchImpl,
          signer,
        )
      }
      // Só registra ciência/confirmação se o SEFAZ aceitou (ou resposta sem cStat, ex.: mock).
      if (res.cStat && !EVENTO_SUCESSO.has(res.cStat)) {
        logger.warn('dfe.ciencia.rejected', {
          companyId,
          cStat: res.cStat,
          xMotivo: sanitize(res.xMotivo || ''),
        })
        jobsRepo.recordFailureByDedupeKey(
          db,
          jobsRepo.cienciaJobDedupeKey(companyId, d.chaveAcesso, tpEventoUsed),
          { code: `cstat_${res.cStat}`, message: sanitize(res.xMotivo || res.cStat) },
        )
        // Toca updatedAt para girar a fila (anti-starvation entre rondas).
        docRepo.updateStatus(db, d.id, 'RESUMO')
        continue
      }
      // registrar evento (dedupe: evita ciência duplicada se já existir)
      const existingEvent = eventRepo.getByChaveAndTipo
        ? eventRepo.getByChaveAndTipo(db, d.chaveAcesso, tpEventoUsed)
        : null
      if (!existingEvent) {
        eventRepo.create(db, {
          dfeDocumentId: d.id,
          chaveAcesso: d.chaveAcesso,
          tpEvento: tpEventoUsed,
          descricaoEvento: descUsed,
          nsu: null,
          xmlPath: null,
          dataEvento: new Date().toISOString(),
        })
      }
      docRepo.updateStatus(db, d.id, 'AGUARDANDO_CIENCIA')
      jobsRepo.completeByDedupeKey(
        db,
        jobsRepo.cienciaJobDedupeKey(companyId, d.chaveAcesso, tpEventoUsed),
      )
      if (tpEventoUsed !== '210210') {
        jobsRepo.completeByDedupeKey(
          db,
          jobsRepo.cienciaJobDedupeKey(companyId, d.chaveAcesso, '210210'),
        )
      }
      count++
      void res
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      logger.warn('dfe.ciencia.doc_failed', {
        companyId,
        error: sanitize(msg),
      })
      jobsRepo.recordFailureByDedupeKey(
        db,
        jobsRepo.cienciaJobDedupeKey(companyId, d.chaveAcesso, '210210'),
        { code: 'manifestation_failed', message: sanitize(msg) },
      )
      docRepo.updateStatus(db, d.id, 'RESUMO')
    }
  }
  return count
}
