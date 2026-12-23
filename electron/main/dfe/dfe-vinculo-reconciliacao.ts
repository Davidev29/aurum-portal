import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { AppDatabase } from '../db/database'
import { logger } from '../logger'
import { isCompleteDfeXml } from './dfe-storage'
import { registrarQuarentenaDfe, servicoDoModelo, validarXmlDfe } from './dfe-ingestao'
import { modeloFromChave } from './dfe-parser'
import { statusDeXmlCompleto } from './dfe-status-policy'
import * as docRepo from './repositories/dfe-documents'

/**
 * Reconciliação de VÍNCULO: documento ainda em coleta, mas a fila já concluiu
 * o XML (job por chave `baixado`/`evento` ou job do portal `importado`/
 * `ja_arquivado`). Lê o arquivo apontado por `xml_path`, confere se é XML
 * completo da MESMA chave e promove o status.
 *
 * É o reparo do caso em que o arquivo chegou e o status ficou para trás (ex.:
 * re-coleta de chaves regravou COLETANDO depois do download). Nunca promove
 * resumo: `isCompleteDfeXml` é obrigatório.
 */
export interface ReconciliacaoVinculoResultado {
  examinados: number
  promovidos: number
  /** Arquivo existe mas é resumo/evento, não a nota completa. */
  resumos: number
  /** xml_path nulo, arquivo ausente ou xmlPath fora da raiz. */
  ausentes: number
  /** XML completo mas de outra chave / parse falhou / status inesperado. */
  erros: number
}

const MAX_XML_BYTES = 10 * 1024 * 1024

export async function reconciliarVinculoXml(
  db: AppDatabase,
  rootPath: string | null | undefined,
  limite = 20,
): Promise<ReconciliacaoVinculoResultado> {
  const resultado: ReconciliacaoVinculoResultado = {
    examinados: 0,
    promovidos: 0,
    resumos: 0,
    ausentes: 0,
    erros: 0,
  }
  if (!rootPath) return resultado
  const candidatos = db.all<{
    id: string
    company_id: string
    chave_acesso: string
    status: string
    xml_path: string | null
  }>(sql`
    SELECT d.id, d.company_id, d.chave_acesso, d.status, d.xml_path
      FROM dfe_documents d
     WHERE d.status IN ('COLETANDO', 'RESUMO', 'AGUARDANDO_CIENCIA')
       AND (
         EXISTS (
           SELECT 1 FROM dfe_chave_jobs j
            WHERE j.document_id = d.id AND j.status IN ('baixado', 'evento')
         )
         OR EXISTS (
           SELECT 1 FROM dfe_portal_jobs p
            WHERE p.company_id = d.company_id
              AND p.chave_acesso = d.chave_acesso
              AND p.status IN ('importado', 'ja_arquivado')
         )
       )
     LIMIT ${Math.max(1, Math.min(limite, 200))}
  `)

  const raiz = path.resolve(rootPath)
  for (const d of candidatos) {
    resultado.examinados += 1
    if (!d.xml_path) {
      resultado.ausentes += 1
      continue
    }
    const abs = path.isAbsolute(d.xml_path) ? d.xml_path : path.join(raiz, d.xml_path)
    if (!abs.startsWith(raiz)) {
      resultado.ausentes += 1
      continue
    }
    let texto: string
    try {
      const stat = await fs.stat(abs)
      if (stat.size > MAX_XML_BYTES) {
        resultado.erros += 1
        continue
      }
      texto = await fs.readFile(abs, 'utf8')
    } catch {
      resultado.ausentes += 1
      continue
    }
    if (!isCompleteDfeXml(texto)) {
      resultado.resumos += 1
      continue
    }
    // Ponto único: DV, limites, XMLDSig e posse antes de promover o vínculo.
    // Falha não muda o status (a linha continua candidata na próxima ronda).
    const validado = validarXmlDfe({
      db,
      companyId: d.company_id,
      xml: texto,
      posse: 'polos',
      chaveEsperada: d.chave_acesso,
    })
    if (!validado.ok || validado.tipo !== 'documento') {
      const falha = validado.ok
        ? {
            ok: false as const,
            motivo: 'nao_classificavel' as const,
            detalhe: 'documento completo esperado',
            chaveAcesso: d.chave_acesso,
            quarentena: true,
          }
        : validado
      try {
        await registrarQuarentenaDfe({
          db,
          rootPath: raiz,
          companyId: d.company_id,
          service: servicoDoModelo(modeloFromChave(d.chave_acesso)),
          ambiente: 'producao',
          cnpjConsulta: d.chave_acesso.slice(6, 20),
          xml: texto,
          falha,
        })
      } catch (err) {
        // E2: a quarentena pode falhar (DB/disco). O XML já está no acervo
        // (xml_path), então não se perde; o erro fica visível e a linha
        // continua candidata na próxima ronda.
        logger.warn('dfe.vinculo.quarentena_falhou', {
          chaveAcesso: d.chave_acesso,
          erro: (err instanceof Error ? err.message : String(err)).slice(0, 240),
        })
      }
      resultado.erros += 1
      continue
    }
    const status = statusDeXmlCompleto(validado.resumo.status)
    const hash = createHash('sha256').update(texto).digest('hex')
    // updateStatus aplica a política: terminal nunca regride.
    docRepo.updateStatus(db, d.id, status, d.xml_path, hash)
    resultado.promovidos += 1
  }
  return resultado
}
