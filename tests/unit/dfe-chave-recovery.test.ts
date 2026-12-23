import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { certificateClients, certificates, dfeDocuments } from '../../electron/main/db/schema'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as chaveJobsRepo from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import { parseChavesNfe } from '../../electron/main/dfe/repositories/dfe-chave-jobs'
import {
  backfillDocumentosResumoToChaves,
  enqueueChavesText,
  reaperDocumentosColetandoSemJob,
  runChaveRecoveryTick,
  type DfeChaveRecoveryDeps,
} from '../../electron/main/dfe/dfe-chave-recovery'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const ALPHA = '11222333000181'

/** Monta uma chave de 44 dígitos com o AAMM informado (posições 3–6). */
function chaveCom(aamm: string, seq: number): string {
  const base = `35${aamm}1234567800019955001${String(seq).padStart(9, '0')}1${String(seq).padStart(8, '0')}`
  return chaveComDv(base)
}

const CHAVE_OK = chaveComDv('3526111234567800019955003000001234100001234')
const CHAVE_PORTAL = chaveCom('2003', 2) // competência 2020-03
const CHAVE_656 = chaveCom('2004', 3)

function procNfeBase(chave: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
  <NFe xmlns="http://www.portalfiscal.inf.br/nfe">
    <infNFe Id="NFe${chave}" versao="4.00">
      <ide>
        <cUF>35</cUF>
        <natOp>VENDA</natOp>
        <mod>55</mod>
        <serie>3</serie>
        <nNF>1234</nNF>
        <dhEmi>2026-11-20T10:30:00-03:00</dhEmi>
        <tpNF>1</tpNF>
      </ide>
      <emit><CNPJ>12345678000199</CNPJ><xNome>FORNECEDOR NACIONAL S/A</xNome></emit>
      <dest><CNPJ>${ALPHA}</CNPJ><xNome>EMPRESA ALFA LTDA</xNome></dest>
      <det nItem="1"><prod><cProd>1</cProd><xProd>SERVICO</xProd><CFOP>5102</CFOP></prod></det>
      <total><ICMSTot><vNF>1000.00</vNF></ICMSTot></total>
    </infNFe>
  </NFe>
  <protNFe versao="4.00">
    <infProt><chNFe>${chave}</chNFe><dhRecbto>2026-11-20T10:31:00-03:00</dhRecbto><nProt>999999999999999</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt>
  </protNFe>
</nfeProc>`
}

function procNfeAssinado(chave: string): string {
  return assinarElementoDfe(procNfeBase(chave), {
    material: materialAssinatura('12345678000199'),
  })
}

const PROC_NFE = procNfeAssinado(CHAVE_OK)

/** Fetch falso da SEFAZ: responde por chave conforme o cenário. */
function fakeSefazFetch(): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body ?? '')
    const chave = /<chNFe>(\d{44})<\/chNFe>/.exec(body)?.[1] ?? ''
    if (chave === CHAVE_656) {
      return new Response(
        '<retDistDFeInt><cStat>656</cStat><xMotivo>Consumo indevido</xMotivo></retDistDFeInt>',
      )
    }
    if (chave === CHAVE_PORTAL) {
      return new Response(
        '<retDistDFeInt><cStat>641</cStat><xMotivo>Rejeicao: NF-e nao disponivel para o destinatario informado</xMotivo></retDistDFeInt>',
      )
    }
    const docZip = gzipSync(Buffer.from(PROC_NFE, 'utf8')).toString('base64')
    return new Response(
      `<retDistDFeInt><cStat>138</cStat><xMotivo>Documento localizado</xMotivo><ultNSU>1</ultNSU><maxNSU>1</maxNSU>` +
        `<loteDistDFeInt><docZip NSU="1" schema="procNFe_v4.00.xsd">${docZip}</docZip></loteDistDFeInt></retDistDFeInt>`,
    )
  }) as unknown as typeof fetch
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-chave-recovery-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: ALPHA })
  const fetchImpl = fakeSefazFetch()
  const tick = (patch: Partial<DfeChaveRecoveryDeps> = {}) =>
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
      resolveTransports: async () => [{ cnpj: ALPHA, fetchImpl }],
      rootPath: root,
      audit: () => undefined,
      broadcast: () => undefined,
      ...patch,
    })
  return { db, close, client, tick, root }
}

describe('recuperação de NF-e por chave — fluxo real', () => {
  it('enfileira chaves válidas, ignora inválidas e deduplica', () => {
    const { db, close, client } = setup()
    try {
      const primeiro = enqueueChavesText(db, {
        companyId: client.id,
        cnpj: ALPHA,
        text: `${CHAVE_OK}\n${CHAVE_PORTAL}\n12345`,
      })
      expect(primeiro.enfileiradas).toBe(2)
      expect(primeiro.invalidas).toHaveLength(1)
      expect(chaveJobsRepo.list(db)).toHaveLength(2)

      const segundo = enqueueChavesText(db, {
        companyId: client.id,
        cnpj: ALPHA,
        text: `${CHAVE_OK}\n${CHAVE_OK}`,
      })
      expect(segundo.enfileiradas).toBe(0)
      expect(segundo.duplicadas).toBe(1)
      expect(chaveJobsRepo.list(db)).toHaveLength(2)
    } finally {
      close()
    }
  })

  it('baixa por consChNFe, arquiva na Central e vincula o documento ao job', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_OK })
      const out = await tick()
      expect(out.ran).toBe(true)
      expect(out.baixados).toBe(1)

      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_OK)
      expect(job?.status).toBe('baixado')
      expect(job?.documentId).toBeTruthy()
      const doc = docRepo.getById(db, job!.documentId!)
      expect(doc?.chaveAcesso).toBe(CHAVE_OK)
      expect(doc?.modelo).toBe('55')
      expect(doc?.status).toBe('COMPLETO')
      expect(doc?.xmlPath).toBeTruthy()
    } finally {
      close()
    }
  })

  it('nota emitida (641) vira sem_acesso sem insistir no portal com captcha', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_PORTAL })
      const out = await tick()
      expect(out.semAcesso).toBe(1)

      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_PORTAL)
      expect(job?.status).toBe('sem_acesso')
      expect(job?.cstat).toBe('641')
      expect(job?.lastError).toMatch(/emitente|641/i)
      // Espera longa: não martela a SEFAZ nem o portal.
      expect(job?.nextRetryAt).toBeTruthy()
    } finally {
      close()
    }
  })

  it('consumo indevido (656) vira backoff e interrompe o lote', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, {
        companyId: client.id,
        cnpj: ALPHA,
        text: `${CHAVE_656}\n${CHAVE_OK}`,
      })
      const out = await tick()
      expect(out.processed).toBe(1) // parou no 656
      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_656)
      expect(job?.status).toBe('bloqueado')
      expect(job?.nextRetryAt).toBeTruthy()
      expect(job?.lastError).toMatch(/656/)
    } finally {
      close()
    }
  })

  it('erro terminal (tentativas esgotadas) só volta por retry manual', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_656 })
      const job = chaveJobsRepo.list(db)[0]!
      chaveJobsRepo.patch(db, job.id, { status: 'erro', attempts: 5, nextRetryAt: null })

      const out = await tick()
      expect(out.processed).toBe(0)
      expect(out.ran).toBe(false)
      expect(out.skipped).toBe('sem-chaves-pendentes')

      expect(chaveJobsRepo.retry(db, job.id)?.status).toBe('pendente')
    } finally {
      close()
    }
  })

  it('sem certificado o job fica em erro com retry (nunca some da fila)', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_OK })
      const out = await tick({ resolveTransports: async () => [] })
      expect(out.semCertificado).toBe(1)
      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_OK)
      expect(job?.status).toBe('erro')
      expect(job?.nextRetryAt).toBeTruthy()
      expect(job?.lastError).toMatch(/certificado/i)
    } finally {
      close()
    }
  })

  it('641: tenta o Portal SVRS por certificado e arquiva o XML da nota própria', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_PORTAL })
      const xmlPortal = procNfeAssinado(CHAVE_PORTAL)
      const out = await tick({
        baixarXmlSvrs: async () => ({
          status: 'xml',
          xml: xmlPortal,
          mensagem: null,
          httpStatus: 200,
        }),
      })
      expect(out.baixados).toBe(1)
      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_PORTAL)
      expect(job?.status).toBe('baixado')
      expect(job?.cstat).toBe('svrs')
      expect(docRepo.getByChave(db, client.id, CHAVE_PORTAL)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  it('641 + SVRS sem acesso: fica em sem_acesso com espera longa e motivo do portal', async () => {
    const { db, close, client, tick } = setup()
    try {
      enqueueChavesText(db, { companyId: client.id, cnpj: ALPHA, text: CHAVE_PORTAL })
      const out = await tick({
        baixarXmlSvrs: async () => ({
          status: 'sem-acesso',
          xml: null,
          mensagem: 'CNPJ base do certificado difere dos envolvidos',
          httpStatus: 200,
        }),
      })
      expect(out.semAcesso).toBe(1)
      const job = chaveJobsRepo.list(db).find((j) => j.chaveAcesso === CHAVE_PORTAL)
      expect(job?.status).toBe('sem_acesso')
      expect(job?.nextRetryAt).toBeTruthy()
      expect(job?.lastError).toMatch(/SVRS/i)
    } finally {
      close()
    }
  })

  it('parser aceita chaves com máscara e descarta as de tamanho errado', () => {
    const masked = CHAVE_OK.replace(/(\d{4})(?=\d)/g, '$1 ')
    const parsed = parseChavesNfe(`${masked}\n${CHAVE_OK}\n123`)
    expect(parsed.validas).toEqual([CHAVE_OK])
    expect(parsed.invalidas).toEqual(['123'])
  })
})

describe('reparo de documentos próprios presos com apenas resumo', () => {
  const CHAVE_RESUMO = '35261112345678000199550030000099991000099990'
  const CHAVE_TERCEIRO = '35261199887766000111550030000011111000011110'

  function setupResumo() {
    const { db, close } = createDatabase(':memory:')
    const dono = createClient(db, { type: 'PJ', name: 'EMPRESA DONA LTDA', document: ALPHA })
    const now = new Date().toISOString()
    db.insert(certificates)
      .values({
        id: 'cert-1',
        label: 'CERT DONO',
        holderName: 'EMPRESA DONA LTDA',
        document: ALPHA,
        documentType: 'CNPJ',
        subjectDn: `CN=EMPRESA DONA LTDA`,
        issuerDn: 'CN=AC TESTE',
        serialHex: 'cert-1',
        thumbprintSha1: 'cert-1-sha1',
        thumbprintSha256: 'cert-1-sha256',
        validFrom: '2025-01-01T00:00:00.000Z',
        validTo: '2030-01-01T00:00:00.000Z',
        source: 'windows',
        installed: true,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    db.insert(certificateClients)
      .values({ certificateId: 'cert-1', clientId: dono.id, createdAt: now })
      .run()
    const documento = (id: string, chave: string, emitente: string, companyId = dono.id) =>
      db
        .insert(dfeDocuments)
        .values({
          id,
          companyId,
          chaveAcesso: chave,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COLETANDO',
          emitenteCnpj: emitente,
          xmlPath: `EMPRESA\\DEPARTAMENTOS\\FISCAL\\NF 55\\2026\\2026-12\\SAIDA\\XML\\${id}.xml`,
          createdAt: now,
          updatedAt: now,
        })
        .run()
    return { db, close, dono, documento }
  }

  it('enfileira o documento próprio sem job e não duplica na segunda passada', () => {
    const { db, close, dono, documento } = setupResumo()
    try {
      documento('d1', CHAVE_RESUMO, ALPHA)
      expect(backfillDocumentosResumoToChaves(db, 5)).toBe(1)
      const job = chaveJobsRepo.getByCompanyChave(db, dono.id, CHAVE_RESUMO)
      expect(job?.status).toBe('pendente')
      expect(job?.origem).toBe('documento-resumo')
      expect(backfillDocumentosResumoToChaves(db, 5)).toBe(0)
    } finally {
      close()
    }
  })

  it('não enfileira nota de terceiro nem empresa sem e-CNPJ vinculado', () => {
    const { db, close, documento } = setupResumo()
    try {
      const semCert = createClient(db, { type: 'PJ', name: 'SEM CERT', document: '11444777000161' })
      documento('d2', CHAVE_TERCEIRO, '99887766000111')
      documento('d3', CHAVE_RESUMO, '11444777000161', semCert.id)
      expect(backfillDocumentosResumoToChaves(db, 5)).toBe(0)
      expect(chaveJobsRepo.list(db)).toHaveLength(0)
    } finally {
      close()
    }
  })

  it('reaper retoma COLETANDO sem job quando há certificado', () => {
    const { db, close, dono, documento } = setupResumo()
    try {
      documento('d4', CHAVE_RESUMO, ALPHA)
      const agora = new Date().toISOString()
      // Envelhece o documento além da carência de 15 min do reaper.
      db.run(`UPDATE dfe_documents SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'd4'`)
      const r = reaperDocumentosColetandoSemJob(db, agora, 5)
      expect(r).toEqual({ retomados: 1, estacionados: 0 })
      const job = chaveJobsRepo.getByCompanyChave(db, dono.id, CHAVE_RESUMO)
      expect(job?.status).toBe('pendente')
      expect(job?.origem).toBe('reaper-coletando')
    } finally {
      close()
    }
  })

  it('reaper estaciona com motivo (e promove RESUMO) quando não há certificado', () => {
    const { db, close, documento } = setupResumo()
    try {
      const semCert = createClient(db, {
        type: 'PJ',
        name: 'SEM CERT',
        document: '11444777000161',
      })
      documento('d5', CHAVE_TERCEIRO, '99887766000111', semCert.id)
      db.run(`UPDATE dfe_documents SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 'd5'`)
      const r = reaperDocumentosColetandoSemJob(db, new Date().toISOString(), 5)
      expect(r).toEqual({ retomados: 0, estacionados: 1 })
      expect(docRepo.getById(db, 'd5')?.status).toBe('RESUMO')
      const censo = db.all<{ fingerprint: string; classe: string }>(
        `SELECT fingerprint, classe FROM dfe_erro_censo`,
      )
      expect(censo).toHaveLength(1)
      expect(censo[0]?.fingerprint).toContain('reaper:documento-coletando-sem-job')
      expect(censo[0]?.classe).toBe('estacionado')
    } finally {
      close()
    }
  })

  it('reaper ignora documento recente (coleta em andamento)', () => {
    const { db, close, documento } = setupResumo()
    try {
      documento('d6', CHAVE_RESUMO, ALPHA)
      expect(reaperDocumentosColetandoSemJob(db, new Date().toISOString(), 5)).toEqual({
        retomados: 0,
        estacionados: 0,
      })
    } finally {
      close()
    }
  })
})
