/**
 * Ponta a ponta do fluxo de saída, exercitando o código real (não os seams):
 *
 *   SIGA (XLSX fake) → dfe_chave_jobs → recuperação por chave → DF-e/SVRS
 *   (fetch fake do Portal SVRS) → orçamento durável + breaker → ingestão
 *
 * Cenário: a primeira consulta ao Portal SVRS é recusada ("IP não autorizado
 * devido múltiplas consultas"); o job fica `bloqueado` com o lock REAL da
 * escalada, a lane pausa enquanto o lock vale, e após o vencimento a chave é
 * baixada, arquivada na Central e o job concluído.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dvEsperadoChave } from '../../electron/main/dfe/dfe-siga-xlsx'
import type { SigaXlsxArquivo, SigaXlsxFonte } from '../../electron/main/dfe/dfe-siga-coleta'
import {
  planejarCompetenciasSiga,
  processarCompetenciasSiga,
} from '../../electron/main/dfe/dfe-siga-competencias-runner'
import {
  runChaveRecoveryTick,
  type DfeChaveRecoveryDeps,
} from '../../electron/main/dfe/dfe-chave-recovery'
import { runDfePortalTick } from '../../electron/main/dfe/dfe-portal-worker'
import { baixarXmlSvrsComLimite } from '../../electron/main/dfe/dfe-svrs-consumo'
import {
  resetSvrsBreaker,
  resetSvrsFormCache,
  svrsBloqueadoAte,
} from '../../electron/main/dfe/svrs-download-xml-client'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as portalJobsRepo from '../../electron/main/dfe/repositories/dfe-portal-jobs'
import { certificateClients, certificates, dfeDocuments } from '../../electron/main/db/schema'
import { estado as estadoOrcamento } from '../../electron/main/dfe/repositories/dfe-orcamentos'
import {
  portalBloqueadoAte,
  resolverIpPortal as ipDoTeste,
} from '../../electron/main/dfe/repositories/dfe-portal-consumo'
import { assinarElementoDfe, materialAssinatura } from './dfe-signing-fixtures'

const CNPJ = '11222333000181'

function montarChave(emitente: string, aamm: string, modelo = '55'): string {
  const base43 = `35${aamm}${emitente}${modelo}0010000000011${'00000001'}`
  expect(base43).toHaveLength(43)
  return base43 + String(dvEsperadoChave(base43))
}

class FakeFonte implements SigaXlsxFonte {
  constructor(private readonly cnpj: string) {}
  async obter(input: {
    companyId: string
    cnpj: string
    modelo: '55' | '65'
    periodoIni?: string
    periodoFim?: string
  }): Promise<SigaXlsxArquivo[]> {
    const competencia = input.periodoIni ?? '2026-11'
    const aamm = `${competencia.slice(2, 4)}${competencia.slice(5, 7)}`
    return [
      {
        bytes: Buffer.alloc(0),
        nomeArquivo: 'itens.json',
        itens: [{ chaveAcesso: montarChave(this.cnpj, aamm, input.modelo) }],
      },
    ]
  }
  async encerrar(): Promise<void> {}
}

function procNfeBase(chave: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe xmlns="http://www.portalfiscal.inf.br/nfe">
    <infNFe Id="NFe${chave}" versao="4.00">
      <ide><cUF>35</cUF><natOp>VENDA</natOp><mod>55</mod><serie>3</serie><nNF>1234</nNF><dhEmi>2026-11-20T10:30:00-03:00</dhEmi><tpNF>1</tpNF></ide>
      <emit><CNPJ>${CNPJ}</CNPJ><xNome>EMPRESA ALFA LTDA</xNome></emit>
      <dest><CNPJ>12345678000199</CNPJ><xNome>FORNECEDOR NACIONAL S/A</xNome></dest>
      <det nItem="1"><prod><cProd>1</cProd><xProd>SERVICO</xProd><CFOP>5102</CFOP></prod></det>
      <total><ICMSTot><vNF>1000.00</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt><chNFe>${chave}</chNFe><dhRecbto>2026-11-20T10:31:00-03:00</dhRecbto><nProt>999999999999999</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt>
  </protNFe>
</nfeProc>`
}

const FORM_HTML = `
<html><body>
<form id="frmDownloadXmlDfe" action="/NfeSSL/DownloadXmlDfe" method="post">
  <input type="hidden" name="sistema" value="Nfe" />
  <input type="hidden" name="OrigemSite" value="0" />
  <input type="radio" name="Ambiente" value="1" checked="checked" />
</form>
</body></html>`

const RECUSA_HTML =
  '<html><body><h4 class="textoErro">IP não autorizado devido múltiplas consultas.</h4></body></html>'

/** Fetch fake do SVRS: recusa enquanto `recusar`, depois devolve o XML da chave postada. */
function fakeSvrsFetch(estado: {
  recusar?: boolean
  xmlPorChave: Record<string, string>
  chamadas: number
}): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    estado.chamadas += 1
    const alvo = String(url)
    if (!alvo.includes('svrs.rs.gov.br')) {
      throw new Error(`fetch inesperado no teste SVRS: ${alvo}`)
    }
    if ((init?.method ?? 'GET').toUpperCase() === 'GET') {
      return new Response(FORM_HTML, { status: 200 })
    }
    if (estado.recusar) return new Response(RECUSA_HTML, { status: 200 })
    const chave = new URLSearchParams(String(init?.body ?? '')).get('ChaveAcessoDfe') ?? ''
    const xml = estado.xmlPorChave[chave]
    if (!xml) {
      return new Response(
        '<html><body><h4 class="textoErro">Documento não encontrado.</h4></body></html>',
        { status: 200 },
      )
    }
    return new Response(`<script>var stringJson = ${JSON.stringify({ xml })};</script>`, {
      status: 200,
    })
  }) as unknown as typeof fetch
}

describe('ponta a ponta: SIGA → fila de chaves → SVRS → ingestão', () => {
  it('recusa do SVRS escala o lock, pausa a lane e a chave é baixada após o vencimento', async () => {
    resetSvrsBreaker()
    resetSvrsFormCache()
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-e2e-'))
    const { db, close } = createDatabase(':memory:')
    const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
    const agora = { ms: new Date(2026, 11, 17, 12, 0, 0).getTime() }
    const broadcasts: Array<{ stage?: string; message?: string }> = []
    const auditorias: string[] = []
    const chave = montarChave(CNPJ, '2611')
    const svrs: { recusar?: boolean; xmlPorChave: Record<string, string>; chamadas: number } = {
      recusar: true,
      xmlPorChave: {},
      chamadas: 0,
    }
    svrs.xmlPorChave[chave] = assinarElementoDfe(procNfeBase(chave), {
      material: materialAssinatura(CNPJ),
    })
    const fetchImpl = fakeSvrsFetch(svrs)
    try {
      // 1) SIGA coleta a chave e ela entra na fila durável.
      planejarCompetenciasSiga(db, {
        companyId: client.id,
        cnpj: CNPJ,
        modelos: ['55'],
        periodoIni: '2026-11',
        periodoFim: '2026-11',
      })
      const siga = await processarCompetenciasSiga({
        db,
        fonte: new FakeFonte(CNPJ),
        now: () => agora.ms,
      })
      expect(siga.enfileiradas).toBe(1)
      expect(siga.chaves).toBe(1)
      const job = chaveJobsRepo.list(db)[0]!
      expect(job.chaveAcesso).toBe(chave)
      expect(job.origem).toBe('siga-xlsx')
      expect(job.status).toBe('pendente')

      // 2) Recuperação por chave: o fetch do SVRS é o real do cliente, só o
      //    HTTP é fake; o orçamento/breaker rodam de verdade.
      const tick = (): Promise<Awaited<ReturnType<typeof runChaveRecoveryTick>>> =>
        runChaveRecoveryTick({
          db,
          getSettings: () =>
            ({
              dfeModuleEnabled: true,
              filesRoot: {
                path: root,
                canonicalPath: root,
                rootId: 'root-test',
                validatedAt: new Date().toISOString(),
              },
            }) as never,
          isVaultUnlocked: () => true,
          vault: {},
          resolveTransports: async () => [{ cnpj: CNPJ, fetchImpl }],
          // Mesmo wrapper real; só o relógio é injetado para o teste não esperar 1 h.
          baixarXmlSvrs: (input) => baixarXmlSvrsComLimite(db, { ...input, agoraMs: agora.ms }),
          rootPath: root,
          now: () => agora.ms,
          audit: (tipo) => auditorias.push(tipo),
          broadcast: (_canal, payload) => broadcasts.push(payload as never),
          pacingMs: 0,
        } satisfies DfeChaveRecoveryDeps)

      const r1 = await tick()
      expect(r1.processed).toBe(1)
      expect(r1.erros).toBe(1)
      expect(r1.baixados).toBe(0)
      expect(r1.outcomes[0]?.status).toBe('bloqueado')

      const bloqueado = chaveJobsRepo.list(db)[0]!
      const lock = portalBloqueadoAte(db, agora.ms)
      expect(lock).toBeTruthy()
      expect(bloqueado.status).toBe('bloqueado')
      expect(bloqueado.nextRetryAt).toBe(lock)
      expect(bloqueado.lastError).toMatch(/SVRS/i)
      // Escalada persistida: 1ª recusa = 1 h e contador gravado.
      expect(Date.parse(lock!) - agora.ms).toBe(60 * 60_000)
      expect(estadoOrcamento(db, 'svrs', ipDoTeste())?.recusas).toBe(1)
      // Breaker em processo sincronizado com o lock real.
      expect(svrsBloqueadoAte()).toBe(Date.parse(lock!))
      expect(broadcasts.at(-1)?.stage).toBe('error')

      // 3) Com o lock vigente a lane não sai: nenhuma chamada nova ao portal.
      const chamadasAntes = svrs.chamadas
      const r2 = await tick()
      expect(r2.ran).toBe(false)
      expect(r2.processed).toBe(0)
      expect(svrs.chamadas).toBe(chamadasAntes)

      // 4) Vencidos o lock e o intervalo mínimo, a mesma chave retoma e é baixada.
      agora.ms = Date.parse(lock!) + 11 * 60_000
      svrs.recusar = false
      const r3 = await tick()
      expect(r3.baixados).toBe(1)
      expect(r3.erros).toBe(0)
      const finalizado = chaveJobsRepo.list(db)[0]!
      expect(finalizado.status).toBe('baixado')
      expect(finalizado.nextRetryAt).toBeNull()
      expect(finalizado.documentId).toBeTruthy()
      const doc = docRepo.getById(db, finalizado.documentId!)
      expect(doc?.chaveAcesso).toBe(chave)
      expect(doc?.status).toBe('COMPLETO')
      expect(doc?.xmlPath && existsSync(path.join(root, doc.xmlPath))).toBe(true)
      // Sucesso não-recusa zera as recusas e o lock.
      expect(estadoOrcamento(db, 'svrs', ipDoTeste())?.recusas).toBe(0)
      expect(portalBloqueadoAte(db, agora.ms)).toBeNull()
      expect(auditorias).toEqual(['dfe.chaves_recovery_tick', 'dfe.chaves_recovery_tick'])
    } finally {
      close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('worker drena o limbo do portal: legado estaciona, documento COLETANDO é retomado e após o recheck o legado migra', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-e2e-worker-'))
    const { db, close } = createDatabase(':memory:')
    const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
    const agora = { ms: new Date(2026, 11, 17, 12, 0, 0).getTime() }
    const chaveLegado = montarChave(CNPJ, '2612')
    const chaveReaper = montarChave(CNPJ, '2610')
    try {
      const agoraIso = new Date(agora.ms).toISOString()
      // Certificado e-CNPJ vinculado: o portal SVRS exige o A1 do contribuinte.
      db.insert(certificates)
        .values({
          id: 'cert-1',
          label: 'CERT ALFA',
          holderName: 'EMPRESA ALFA LTDA',
          document: CNPJ,
          documentType: 'CNPJ',
          subjectDn: 'CN=EMPRESA ALFA LTDA',
          issuerDn: 'CN=AC TESTE',
          serialHex: 'cert-1',
          thumbprintSha1: 'cert-1-sha1',
          thumbprintSha256: 'cert-1-sha256',
          validFrom: '2025-01-01T00:00:00.000Z',
          validTo: '2030-01-01T00:00:00.000Z',
          source: 'windows',
          installed: true,
          createdAt: agoraIso,
          updatedAt: agoraIso,
        })
        .run()
      db.insert(certificateClients)
        .values({ certificateId: 'cert-1', clientId: client.id, createdAt: agoraIso })
        .run()
      // Job legado do portal (captcha) parado há mais de 30 dias.
      portalJobsRepo.enqueue(db, {
        companyId: client.id,
        cnpj: CNPJ,
        chaveAcesso: chaveLegado,
        origem: 'siga',
      })
      db.run(`UPDATE dfe_portal_jobs SET updated_at = '2020-01-01T00:00:00.000Z'`)
      // Documento preso em COLETANDO sem job (queda no meio da coleta).
      db.insert(dfeDocuments)
        .values({
          id: 'doc-preso',
          companyId: client.id,
          chaveAcesso: chaveReaper,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COLETANDO',
          emitenteCnpj: CNPJ,
          createdAt: '2020-01-01T00:00:00.000Z',
          updatedAt: '2020-01-01T00:00:00.000Z',
        })
        .run()

      const tick = (): ReturnType<typeof runDfePortalTick> =>
        runDfePortalTick({
          db,
          getSettings: () =>
            ({
              dfeModuleEnabled: true,
              filesRoot: {
                path: root,
                canonicalPath: root,
                rootId: 'root-test',
                validatedAt: new Date().toISOString(),
              },
            }) as never,
          isVaultUnlocked: () => true,
          vault: {},
          now: () => agora.ms,
          audit: () => undefined,
          broadcast: () => undefined,
          enablePortalCe: false,
          enableChaveRecovery: true,
          maxChavesPerTick: 5,
        })

      // 1º tick: o job legado é estacionado (recheck de 7 dias) e o documento
      // preso é retomado pelo reaper. Sem cofre a lane falha fechada (erro com
      // retry) em vez de sumir da fila.
      const t1 = await tick()
      expect(t1.errors).toEqual([])
      expect(t1.estacionados).toBe(1)
      expect(t1.documentos?.retomados).toBe(1)
      expect(portalJobsRepo.listarRequerHumano(db, { limite: 10 })[0]?.status).toBe('requer-humano')
      const retomado = chaveJobsRepo.getByCompanyChave(db, client.id, chaveReaper)!
      expect(retomado.origem).toBe('reaper-coletando')
      expect(retomado.status).toBe('erro')
      expect(retomado.nextRetryAt).toBeTruthy()
      expect(chaveJobsRepo.getByCompanyChave(db, client.id, chaveLegado)).toBeNull()

      // 2º tick após o recheck: o legado migra para a fila de chaves e é aposentado.
      db.run(`UPDATE dfe_portal_jobs SET next_retry_at = '2020-01-01T00:00:00.000Z'`)
      await tick()
      const migrado = chaveJobsRepo.getByCompanyChave(db, client.id, chaveLegado)!
      expect(migrado.origem).toBe('portal-backfill')
      expect(portalJobsRepo.counts(db).cancelado).toBe(1)

      // 3º tick: nada duplica nem reenfileira.
      const t3 = await tick()
      expect(t3.chaves?.processed ?? 0).toBe(0)
      expect(chaveJobsRepo.list(db).filter((j) => j.chaveAcesso === chaveLegado)).toHaveLength(1)
    } finally {
      close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('migração v72 aplica em banco persistente e é idempotente na reabertura', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'dfe-migra-'))
    const arquivo = path.join(dir, 'app.sqlite')
    try {
      const abertura = createDatabase(arquivo)
      abertura.close()
      const reaberto = createDatabase(arquivo)
      try {
        const colunas = reaberto.db.all<{ name: string }>(`PRAGMA table_info(dfe_orcamentos)`)
        const nomes = colunas.map((c) => c.name)
        expect(nomes).toContain('ultimo_bloqueio_ate')
        expect(nomes).toContain('recusas')
        const versao = reaberto.db.all<{ v: number }>(
          `SELECT MAX(version) AS v FROM schema_migrations`,
        )
        expect(versao[0]?.v).toBeGreaterThanOrEqual(72)
      } finally {
        reaberto.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
