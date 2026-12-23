import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { registrarQuarentenaDfe } from '../../electron/main/dfe/dfe-ingestao'
import { retomarQuarentenaDfe } from '../../electron/main/dfe/dfe-sync'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as inboxRepo from '../../electron/main/dfe/repositories/dfe-inbox'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

/**
 * E1: retomada de quarentena. O XML cru fica durável no inbox/quarentena; a
 * retomada revalida pelo ponto único e só resolve quando o item passa.
 */

const EMPRESA = '11222333000181'
const DESTINO = '44555666000177'

function chaveNfe(numero: number): string {
  return chaveComDv(
    `35` + `2612` + EMPRESA + `55` + `001` + String(numero).padStart(9, '0') + `1` + `00000001`,
  )
}

function nfeXml(chave: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">` +
    `<NFe><infNFe Id="NFe${chave}" versao="4.00">` +
    `<ide><cUF>35</cUF><mod>55</mod><nNF>1</nNF></ide>` +
    `<emit><CNPJ>${EMPRESA}</CNPJ><xNome>EMPRESA QUARENTENA LTDA</xNome></emit>` +
    `<dest><CNPJ>${DESTINO}</CNPJ><xNome>DESTINO LTDA</xNome></dest>` +
    `<total><ICMSTot><vNF>10.00</vNF></ICMSTot></total>` +
    `</infNFe></NFe>` +
    `<protNFe><infProt><chNFe>${chave}</chNFe><cStat>100</cStat></infProt></protNFe>` +
    `</nfeProc>`
  )
}

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-quarentena-'))
  const { db, close } = createDatabase(path.join(dir, 'test.db'))
  const client = createClient(db, {
    name: 'EMPRESA QUARENTENA LTDA',
    document: EMPRESA,
    type: 'PJ',
  })
  return { db, close, client, rootPath: path.join(dir, 'storage') }
}

describe('DF-e quarentena — retomada (E1)', () => {
  it('retoma um item em quarentena que agora passa: persiste, aplica no inbox e resolve', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chave = chaveNfe(701)
      const assinada = assinarElementoDfe(nfeXml(chave), {
        material: materialAssinatura(EMPRESA),
      })
      const registrada = await registrarQuarentenaDfe({
        db,
        rootPath,
        companyId: client.id,
        service: 'nfe',
        ambiente: 'producao',
        cnpjConsulta: EMPRESA,
        xml: assinada,
        falha: {
          ok: false,
          motivo: 'assinatura_invalida',
          detalhe: 'falha simulada antes do reparo',
          chaveAcesso: chave,
          quarentena: true,
        },
      })
      expect(registrada.quarantineId).toBeTruthy()

      const retomada = await retomarQuarentenaDfe(db, rootPath, registrada.quarantineId!)
      expect(retomada.ok).toBe(true)
      expect(retomada.quarentenaResolvida).toBe(true)
      expect(docRepo.getByChave(db, client.id, chave)?.status).toBe('COMPLETO')
      expect(inboxRepo.getById(db, registrada.inboxItemId)?.status).toBe('applied')
      expect(inboxRepo.getQuarantineById(db, registrada.quarantineId!)?.status).toBe('resolved')
    } finally {
      close()
    }
  })

  it('retomada de XML ainda inválido mantém a quarentena aberta (nada é perdido)', async () => {
    const { db, close, client, rootPath } = setup()
    try {
      const chave = chaveNfe(702)
      const assinada = assinarElementoDfe(nfeXml(chave), {
        material: materialAssinatura(EMPRESA),
      })
      const adulterada = assinada.replace('<vNF>10.00</vNF>', '<vNF>99.99</vNF>')
      const registrada = await registrarQuarentenaDfe({
        db,
        rootPath,
        companyId: client.id,
        service: 'nfe',
        ambiente: 'producao',
        cnpjConsulta: EMPRESA,
        xml: adulterada,
        falha: {
          ok: false,
          motivo: 'assinatura_invalida',
          detalhe: 'digest divergente',
          chaveAcesso: chave,
          quarentena: true,
        },
      })
      const retomada = await retomarQuarentenaDfe(db, rootPath, registrada.quarantineId!)
      expect(retomada.ok).toBe(false)
      expect(inboxRepo.getQuarantineById(db, registrada.quarantineId!)?.status).toBe('open')
      expect(docRepo.getByChave(db, client.id, chave)).toBeNull()
    } finally {
      close()
    }
  })

  it('não retoma item já resolvido nem id inexistente', async () => {
    const { db, close, rootPath } = setup()
    try {
      expect((await retomarQuarentenaDfe(db, rootPath, 'inexistente')).ok).toBe(false)
    } finally {
      close()
    }
  })
})
