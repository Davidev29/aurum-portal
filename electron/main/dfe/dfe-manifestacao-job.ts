import { enviarManifestacao } from './dfe-manifestacao-client'
import * as docRepo from './repositories/dfe-documents'
import * as eventRepo from './repositories/dfe-events'
import type { AppDatabase } from '../db/database'

const URLS = {
  producao: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  homologacao: 'https://hom1.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
}

const EVENTO_SUCESSO = new Set(['135', '136', '128', ''])

export interface CienciaTransport {
  fetchImpl: typeof fetch
  pfx?: Buffer
  passphrase?: string
}

export async function processarCiencia(
  db: AppDatabase,
  companyId: string,
  cnpj: string,
  ambiente: 'producao' | 'homologacao',
  transport: CienciaTransport,
): Promise<number> {
  const fetchImpl = transport.fetchImpl
  const signer =
    transport.pfx?.length && transport.passphrase
      ? { pfx: transport.pfx, passphrase: transport.passphrase }
      : undefined
  const docs = docRepo.listByCompanyAndModelo(db, companyId).filter((d) => d.status === 'RESUMO')
  let count = 0
  for (const d of docs) {
    try {
      const res = await enviarManifestacao(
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
      // Só registra ciência se o SEFAZ aceitou (ou resposta sem cStat, ex.: mock).
      if (res.cStat && !EVENTO_SUCESSO.has(res.cStat)) {
        console.warn('dfe.ciencia.rejected', {
          companyId,
          cStat: res.cStat,
          xMotivo: res.xMotivo,
        })
        continue
      }
      // registrar evento (dedupe: evita ciência duplicada se já existir)
      const existingEvent = eventRepo.getByChaveAndTipo
        ? eventRepo.getByChaveAndTipo(db, d.chaveAcesso, '210210')
        : null
      if (!existingEvent) {
        eventRepo.create(db, {
          dfeDocumentId: d.id,
          chaveAcesso: d.chaveAcesso,
          tpEvento: '210210',
          descricaoEvento: 'Ciencia da Operacao',
          nsu: null,
          xmlPath: null,
          dataEvento: new Date().toISOString(),
        })
      }
      docRepo.updateStatus(db, d.id, 'AGUARDANDO_CIENCIA')
      count++
      void res
    } catch (err) {
      // não parar lote; registra sem dados sensíveis
      const msg = err instanceof Error ? err.message : String(err)
      console.warn('dfe.ciencia.doc_failed', { companyId, error: msg.slice(0, 500) })
    }
  }
  return count
}
