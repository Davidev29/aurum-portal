import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  DfeQuarentenaError,
  ingerirEventoDfe,
  registrarQuarentenaDfe,
  validarXmlDfe,
} from '../../electron/main/dfe/dfe-ingestao'
import { absorverEventoDfe } from '../../electron/main/dfe/dfe-eventos'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as eventRepo from '../../electron/main/dfe/repositories/dfe-events'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { materialAssinatura, assinarElementoDfe, chaveComDv } from './dfe-signing-fixtures'

/**
 * Ponto único de ingestão: XML adulterado, evento adulterado, chave com DV
 * inválido, emitente alheio e status que não regride. As assinaturas dos
 * fixtures usam o MESMO algoritmo C14N da verificação de produção.
 */

const EMPRESA = '11222333000181'
const OUTRO = '99887766000155'

function chaveNfe(emitente: string, numero: number): string {
  return chaveComDv(
    `35` + `2612` + emitente + `55` + `001` + String(numero).padStart(9, '0') + `1` + `00000001`,
  )
}

function nfeXml(chave: string, emitente: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe><infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>35</cUF><mod>55</mod><nNF>501</nNF></ide>` +
    `<emit><CNPJ>${emitente}</CNPJ><xNome>EMPRESA TESTE LTDA</xNome></emit>` +
    `<dest><CNPJ>44555666000177</CNPJ></dest>` +
    `<total><ICMSTot><vNF>100.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe>` +
    `</nfeProc>`
  )
}

function procEventoXml(chave: string, autor: string): string {
  return (
    `<procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
    `<evento versao="1.00"><infEvento Id="ID110111${chave}01">` +
    `<cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${autor}</CNPJ>` +
    `<chNFe>${chave}</chNFe><dhEvento>2026-12-02T09:00:00-03:00</dhEvento>` +
    `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento>` +
    `<nProt>135260000000001</nProt><xJust>Erro de emissao</xJust></detEvento>` +
    `</infEvento></evento>` +
    `<retEvento versao="1.00"><infEvento Id="ID110111${chave}01">` +
    `<tpAmb>1</tpAmb><chNFe>${chave}</chNFe><tpEvento>110111</tpEvento>` +
    `<cStat>155</cStat><xMotivo>Evento registrado e vinculado</xMotivo>` +
    `</infEvento></retEvento></procEventoNFe>`
  )
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-ingestao-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, { name: 'EMPRESA TESTE LTDA', document: EMPRESA, type: 'PJ' })
  return { db, close, client, dir, rootPath: path.join(dir, 'storage') }
}

describe('ponto único de ingestão DF-e', () => {
  it('aceita NF-e legítima assinada pelo emitente', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 501)
      const assinada = assinarElementoDfe(nfeXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'emitente' })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.tipo).toBe('documento')
        expect(res.chaveAcesso).toBe(chave)
      }
    } finally {
      close()
    }
  })

  it('rejeita documento adulterado após a assinatura (digest divergente)', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 502)
      const assinada = assinarElementoDfe(nfeXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
      })
      const adulterada = assinada.replace('<vNF>100.00</vNF>', '<vNF>999.99</vNF>')
      const res = validarXmlDfe({ db, companyId: client.id, xml: adulterada, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.motivo).toBe('assinatura_invalida')
        expect(res.detalhe).toContain('digest_divergente')
        expect(res.quarentena).toBe(true)
      }
    } finally {
      close()
    }
  })

  it('aceita evento legítimo com assinatura do evento E do retEvento (Ids iguais)', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 503)
      const comEvento = assinarElementoDfe(procEventoXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const completo = assinarElementoDfe(comEvento, {
        material: materialAssinatura(null),
        elemento: 'infEvento',
        ocorrencia: 1,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: completo, posse: 'evento' })
      expect(res.ok).toBe(true)
      if (res.ok) expect(res.tipo).toBe('evento')
    } finally {
      close()
    }
  })

  it('rejeita evento adulterado', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 504)
      const assinado = assinarElementoDfe(procEventoXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const adulterado = assinado.replace(
        '<xJust>Erro de emissao</xJust>',
        '<xJust>Justificativa trocada</xJust>',
      )
      const res = validarXmlDfe({ db, companyId: client.id, xml: adulterado, posse: 'evento' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('assinatura_invalida')
    } finally {
      close()
    }
  })

  it('rejeita chave com DV módulo-11 inválido antes de qualquer gravação', () => {
    const { db, close, client } = setup()
    try {
      const valida = chaveNfe(EMPRESA, 505)
      const invalida = `${valida.slice(0, 43)}${(Number(valida[43]) + 1) % 10}`
      const xml = nfeXml(invalida, EMPRESA)
      const res = validarXmlDfe({ db, companyId: client.id, xml, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.motivo).toBe('chave_invalida')
        expect(res.chaveAcesso).toBe(invalida)
      }
    } finally {
      close()
    }
  })

  it('rejeita emitente alheio ao cadastro/vínculo da empresa', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(OUTRO, 506)
      const assinada = assinarElementoDfe(nfeXml(chave, OUTRO), {
        material: materialAssinatura(OUTRO),
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('emitente_divergente')
      const porPolos = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'polos' })
      expect(porPolos.ok).toBe(false)
      if (!porPolos.ok) expect(porPolos.motivo).toBe('documento_de_terceiro')
    } finally {
      close()
    }
  })

  it('rejeita DOCTYPE antes do parse', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 507)
      const comDoctype =
        `<?xml version="1.0"?><!DOCTYPE nfeProc [<!ENTITY x "y">]>` + nfeXml(chave, EMPRESA)
      const res = validarXmlDfe({ db, companyId: client.id, xml: comDoctype, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('xml_com_doctype')
    } finally {
      close()
    }
  })

  it('rejeita XML acima do teto de bytes antes do parse', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 509)
      const xml = nfeXml(chave, EMPRESA)
      const res = validarXmlDfe({
        db,
        companyId: client.id,
        xml,
        posse: 'emitente',
        maxBytes: 64,
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('xml_grande_demais')
    } finally {
      close()
    }
  })

  it('status nunca regride: RESUMO não rebaixa COMPLETO e nada reabre CANCELADO', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 508)
      const doc = docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chave,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      docRepo.updateStatus(db, doc.id, 'RESUMO')
      expect(docRepo.getById(db, doc.id)?.status).toBe('COMPLETO')
      docRepo.updateStatus(db, doc.id, 'CANCELADO')
      expect(docRepo.getById(db, doc.id)?.status).toBe('CANCELADO')
      docRepo.updateStatus(db, doc.id, 'COMPLETO')
      expect(docRepo.getById(db, doc.id)?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // A1: parse amarrado à subárvore assinada
  // -------------------------------------------------------------------------
  it('A1: dois infNFe em blocos distintos — vale o ASSINADO, não o primeiro', () => {
    const { db, close, client } = setup()
    try {
      const chaveFalsa = chaveNfe(OUTRO, 601)
      const chaveReal = chaveNfe(EMPRESA, 602)
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
        `<NFe><infNFe Id="NFe${chaveFalsa}" versao="4.00">` +
        `<ide><nNF>1</nNF></ide><emit><CNPJ>${OUTRO}</CNPJ><xNome>FALSA</xNome></emit>` +
        `</infNFe></NFe>` +
        `<NFe><infNFe Id="NFe${chaveReal}" versao="4.00">` +
        `<ide><nNF>2</nNF></ide><emit><CNPJ>${EMPRESA}</CNPJ><xNome>REAL</xNome></emit>` +
        `</infNFe></NFe>` +
        `<protNFe><infProt><chNFe>${chaveReal}</chNFe><cStat>100</cStat></infProt></protNFe>` +
        `</nfeProc>`
      const assinada = assinarElementoDfe(xml, {
        material: materialAssinatura(EMPRESA),
        ocorrencia: 1,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'emitente' })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.tipo).toBe('documento')
        expect(res.chaveAcesso).toBe(chaveReal)
        if (res.tipo === 'documento') expect(res.resumo.emitenteCnpj).toBe(EMPRESA)
      }
    } finally {
      close()
    }
  })

  it('A1: dois infNFe no MESMO bloco assinado são ambíguos (recusa)', () => {
    const { db, close, client } = setup()
    try {
      const chaveA = chaveNfe(EMPRESA, 603)
      const chaveB = chaveNfe(EMPRESA, 604)
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe>` +
        `<infNFe Id="NFe${chaveA}" versao="4.00"><emit><CNPJ>${EMPRESA}</CNPJ></emit></infNFe>` +
        `<infNFe Id="NFe${chaveB}" versao="4.00"><emit><CNPJ>${EMPRESA}</CNPJ></emit></infNFe>` +
        `</NFe></nfeProc>`
      const assinada = assinarElementoDfe(xml, {
        material: materialAssinatura(EMPRESA),
        ocorrencia: 1,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.motivo).toBe('assinatura_invalida')
        expect(res.detalhe).toContain('referencia_ambigua')
      }
    } finally {
      close()
    }
  })

  it('A1: <emit> duplicado dentro do infNFe assinado não é lido "o primeiro" em silêncio', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 605)
      const base = nfeXml(chave, EMPRESA)
      const comDoisEmit = base.replace(
        '</infNFe>',
        `<emit><CNPJ>${OUTRO}</CNPJ><xNome>DUPLICADO</xNome></emit></infNFe>`,
      )
      const assinada = assinarElementoDfe(comDoisEmit, {
        material: materialAssinatura(EMPRESA),
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinada, posse: 'emitente' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('nao_classificavel')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // C1: evento embutido em NF-e assinada
  // -------------------------------------------------------------------------
  it('C1: <evento> injetado em NF-e assinada NÃO é absorvido como evento nem cancela', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 606)
      docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chave,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      const assinada = assinarElementoDfe(nfeXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
      })
      const eventoInjetado =
        `<evento versao="1.00"><infEvento Id="ID110111${chave}01">` +
        `<cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${EMPRESA}</CNPJ><chNFe>${chave}</chNFe>` +
        `<tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento>` +
        `<detEvento versao="1.00"><descEvento>Cancelamento</descEvento></detEvento>` +
        `</infEvento></evento>`
      const comEvento = assinada.replace('</nfeProc>', `${eventoInjetado}</nfeProc>`)
      const res = await ingerirEventoDfe({
        db,
        companyId: client.id,
        xml: comEvento,
        posse: 'evento',
        rootPath,
        subDir: path.join('dfe', client.id),
        fileName: 'injetado.xml',
      })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('nao_classificavel')
      expect(eventRepo.listByChave(db, chave)).toHaveLength(0)
      expect(docRepo.getByChave(db, client.id, chave)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // C3: resEvento é resumo (sem XMLDSig por natureza)
  // -------------------------------------------------------------------------
  it('C3: resEvento é aceito como evento-resumo sem exigir XMLDSig', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 607)
      const xml =
        `<resEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00">` +
        `<chNFe>${chave}</chNFe><CNPJ>${EMPRESA}</CNPJ><tpEvento>110111</tpEvento>` +
        `<nSeqEvento>1</nSeqEvento><cStat>135</cStat>` +
        `<xMotivo>Evento registrado e vinculado</xMotivo>` +
        `<dhRecbto>2026-12-02T09:00:00-03:00</dhRecbto></resEvento>`
      const res = validarXmlDfe({ db, companyId: client.id, xml, posse: 'evento' })
      expect(res.ok).toBe(true)
      if (res.ok) {
        expect(res.tipo).toBe('evento')
        if (res.tipo === 'evento') {
          expect(res.evento.resumo).toBe(true)
          expect(res.evento.retEventoCStat).toBe('135')
        }
      }
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // Resumos de documento não carregam XMLDSig
  // -------------------------------------------------------------------------
  it('resNFe é aceito como resumo de documento sem exigir XMLDSig', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 608)
      const xml =
        `<resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01">` +
        `<chNFe>${chave}</chNFe><CNPJ>${EMPRESA}</CNPJ>` +
        `<xNome>EMPRESA TESTE LTDA</xNome><dhEmi>2026-12-02T09:00:00-03:00</dhEmi>` +
        `<vNF>100.00</vNF><cSitNFe>1</cSitNFe></resNFe>`
      const res = validarXmlDfe({ db, companyId: client.id, xml, posse: 'emitente' })
      expect(res.ok).toBe(true)
      if (res.ok && res.tipo === 'documento') {
        expect(res.resumo.chaveAcesso).toBe(chave)
        expect(res.assinatura.ok).toBe(true)
      }
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // C4: evento de outros modelos exige assinatura
  // -------------------------------------------------------------------------
  it('C4: evento de MDF-e sem assinatura é recusado (não só NF-e/NFC-e)', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveComDv(`352612${EMPRESA}58` + `001` + `000000077` + `1` + `00000001`)
      const xml =
        `<procEventoMDFe xmlns="http://www.portalfiscal.inf.br/mdfe" versao="3.00">` +
        `<eventoMDFe versao="3.00"><infEvento Id="ID110111${chave}01">` +
        `<cOrgao>35</cOrgao><tpAmb>1</tpAmb><CNPJ>${EMPRESA}</CNPJ><chMDFe>${chave}</chMDFe>` +
        `<dhEvento>2026-12-02T09:00:00-03:00</dhEvento><tpEvento>110111</tpEvento>` +
        `<nSeqEvento>1</nSeqEvento><detEvento versao="1.00">` +
        `<descEvento>Cancelamento</descEvento></detEvento></infEvento></eventoMDFe>` +
        `</procEventoMDFe>`
      const res = validarXmlDfe({ db, companyId: client.id, xml, posse: 'evento' })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.motivo).toBe('assinatura_invalida')
        expect(res.detalhe).toContain('assinatura_ausente')
      }
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // A3: expectedCnpjs não se aplica à assinatura do retEvento (SEFAZ)
  // -------------------------------------------------------------------------
  it('A3: retEvento assinado por certificado com outro CNPJ no CN é aceito', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 608)
      const comEvento = assinarElementoDfe(procEventoXml(chave, EMPRESA), {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const completo = assinarElementoDfe(comEvento, {
        material: materialAssinatura(OUTRO),
        elemento: 'infEvento',
        ocorrencia: 1,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: completo, posse: 'evento' })
      expect(res.ok).toBe(true)
      if (res.ok) expect(res.tipo).toBe('evento')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // C2: autor do evento validado pelo tipo (não autodeclarado)
  // -------------------------------------------------------------------------
  it('C2: evento de cancelamento assinado por NÃO-dono é recusado mesmo declarando o CNPJ certo', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 609)
      // Autor autodeclarado no XML = OUTRO e certificado = OUTRO (o buraco
      // antigo: a lista aceitava o autor escrito no próprio XML).
      const assinado = assinarElementoDfe(procEventoXml(chave, OUTRO), {
        material: materialAssinatura(OUTRO),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinado, posse: 'evento' })
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.motivo).toBe('assinatura_invalida')
        expect(res.detalhe).toContain('certificado_cnpj_divergente')
      }
    } finally {
      close()
    }
  })

  it('C2: CNPJ autodeclarado no XML não prova posse do evento', () => {
    const { db, close, client } = setup()
    try {
      // Chave de OUTRO; XML declara EMPRESA como autor, certificado de OUTRO.
      const chave = chaveNfe(OUTRO, 615)
      const assinado = assinarElementoDfe(procEventoXml(chave, EMPRESA), {
        material: materialAssinatura(OUTRO),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: assinado, posse: 'evento' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('documento_de_terceiro')
    } finally {
      close()
    }
  })

  it('C2: manifestação aceita o DESTINATÁRIO (não o emitente) como signatário', () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(OUTRO, 616)
      docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chave,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
          destinatarioCnpj: EMPRESA,
        },
        { fast: true },
      )
      const eventoManifestacao = procEventoXml(chave, EMPRESA)
        .replace(/110111/g, '210210')
        .replace('<cStat>155</cStat>', '<cStat>135</cStat>')
      // Destinatário (EMPRESA) assina: aceito.
      const peloDest = assinarElementoDfe(eventoManifestacao, {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      expect(validarXmlDfe({ db, companyId: client.id, xml: peloDest, posse: 'evento' }).ok).toBe(
        true,
      )
      // Emitente (OUTRO) tenta manifestar: recusado (só o destinatário pode).
      const peloEmit = assinarElementoDfe(eventoManifestacao, {
        material: materialAssinatura(OUTRO),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const res = validarXmlDfe({ db, companyId: client.id, xml: peloEmit, posse: 'evento' })
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.motivo).toBe('assinatura_invalida')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // A5: efeito só com retEvento de sucesso
  // -------------------------------------------------------------------------
  it('A5: retEvento rejeitado (573) e evento sem retorno NÃO alteram o status', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chaveRejeitada = chaveNfe(EMPRESA, 610)
      docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chaveRejeitada,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      const rejeitado = procEventoXml(chaveRejeitada, EMPRESA).replace(
        '<cStat>155</cStat>',
        '<cStat>573</cStat>',
      )
      const assinadoRejeitado = assinarElementoDfe(rejeitado, {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const r1 = await ingerirEventoDfe({
        db,
        companyId: client.id,
        xml: assinadoRejeitado,
        posse: 'evento',
        rootPath,
        subDir: path.join('dfe', client.id),
        fileName: 'rejeitado.xml',
        dfeDocumentId: docRepo.getByChave(db, client.id, chaveRejeitada)?.id ?? null,
      })
      expect(r1.ok).toBe(true)
      if (r1.ok) expect(r1.absorvido.aplicado).toBe(false)
      expect(docRepo.getByChave(db, client.id, chaveRejeitada)?.status).toBe('COMPLETO')

      const chaveSemRetorno = chaveNfe(EMPRESA, 611)
      docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chaveSemRetorno,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      const semRetorno = procEventoXml(chaveSemRetorno, EMPRESA).replace(
        /<retEvento[\s\S]*?<\/retEvento>/,
        '',
      )
      const assinadoSemRetorno = assinarElementoDfe(semRetorno, {
        material: materialAssinatura(EMPRESA),
        elemento: 'infEvento',
        ocorrencia: 0,
      })
      const r2 = await ingerirEventoDfe({
        db,
        companyId: client.id,
        xml: assinadoSemRetorno,
        posse: 'evento',
        rootPath,
        subDir: path.join('dfe', client.id),
        fileName: 'sem-retorno.xml',
        dfeDocumentId: docRepo.getByChave(db, client.id, chaveSemRetorno)?.id ?? null,
      })
      expect(r2.ok).toBe(true)
      if (r2.ok) expect(r2.absorvido.aplicado).toBe(false)
      expect(docRepo.getByChave(db, client.id, chaveSemRetorno)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })

  // -------------------------------------------------------------------------
  // E2/E3: quarentena e arquivamento nunca perdem XML em silêncio
  // -------------------------------------------------------------------------
  it('E2: idempotência da quarentena (mesmo hash+motivo não duplica)', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 612)
      const falha = {
        ok: false as const,
        motivo: 'assinatura_invalida' as const,
        detalhe: 'teste de idempotência',
        chaveAcesso: chave,
        quarentena: true,
      }
      const inp = {
        db,
        rootPath,
        companyId: client.id,
        service: 'nfe',
        ambiente: 'producao',
        cnpjConsulta: EMPRESA,
        xml: nfeXml(chave, EMPRESA),
        falha,
      }
      const a = await registrarQuarentenaDfe(inp)
      const b = await registrarQuarentenaDfe(inp)
      expect(b.inboxItemId).toBe(a.inboxItemId)
      expect(b.quarantineId).toBe(a.quarantineId)
      expect(inboxRepo.listQuarantined(db, { companyId: client.id })).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('E2: falha ao registrar quarentena propaga e preserva o XML em fallback no disco', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 613)
      const xml = nfeXml(chave, EMPRESA)
      close() // força falha de DB
      await expect(
        registrarQuarentenaDfe({
          db,
          rootPath,
          companyId: client.id,
          service: 'nfe',
          ambiente: 'producao',
          cnpjConsulta: EMPRESA,
          xml,
          falha: {
            ok: false,
            motivo: 'assinatura_invalida',
            detalhe: 'db fechado',
            chaveAcesso: chave,
            quarentena: true,
          },
        }),
      ).rejects.toBeInstanceOf(DfeQuarentenaError)
      const fallbackDir = path.join(rootPath, 'dfe-quarentena-fallback', client.id)
      expect(existsSync(fallbackDir)).toBe(true)
      expect(readdirSync(fallbackDir)).toHaveLength(1)
    } finally {
      // close já foi chamado; nada a fazer (o finally do setup não é usado aqui).
    }
  })

  it('E3: falha ao arquivar o XML do evento propaga e o evento NÃO é aplicado', async () => {
    const { db, close, client } = setup()
    try {
      const chave = chaveNfe(EMPRESA, 614)
      docRepo.upsert(
        db,
        {
          companyId: client.id,
          chaveAcesso: chave,
          modelo: '55',
          tipo: 'NF-e',
          status: 'COMPLETO',
        },
        { fast: true },
      )
      await expect(
        absorverEventoDfe(db, {
          chaveAcesso: chave,
          tpEvento: '110111',
          nSeqEvento: '1',
          confirmacao: 'confirmado',
          salvarXml: async () => {
            throw new Error('disco cheio')
          },
        }),
      ).rejects.toThrow('disco cheio')
      expect(eventRepo.listByChave(db, chave)).toHaveLength(0)
      expect(docRepo.getByChave(db, client.id, chave)?.status).toBe('COMPLETO')
    } finally {
      close()
    }
  })
})
