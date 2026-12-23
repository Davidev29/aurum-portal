import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as nsuRepo from '../../electron/main/dfe/repositories/dfe-nsu-control'
import { runDfeStatusTick } from '../../electron/main/dfe/dfe-status-runner'
import type { ConsultaProtocoloResultado } from '../../electron/main/dfe/nfe-consulta-protocolo-client'
import { assinarElementoDfe, chaveComDv, materialAssinatura } from './dfe-signing-fixtures'

const ALPHA = '11222333000181'
const CHAVE = chaveComDv('3526111234567800019955003000001234100001234')

function resposta(patch: Partial<ConsultaProtocoloResultado>): ConsultaProtocoloResultado {
  return {
    cStat: '100',
    xMotivo: 'Autorizado o uso da NF-e',
    chNFe: CHAVE,
    nProt: '135260000000001',
    dhRecbto: '2026-11-20T10:31:00-03:00',
    digVal: null,
    cancelada: false,
    denegada: false,
    inexistente: false,
    situacao: 'autorizada',
    eventos: [],
    xml: null,
    ...patch,
  }
}

function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'dfe-status-runner-'))
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, {
    type: 'PJ',
    name: 'EMPRESA ALFA LTDA',
    document: ALPHA,
    uf: 'CE',
  })
  docRepo.upsert(db, {
    companyId: client.id,
    chaveAcesso: CHAVE,
    modelo: '55',
    tipo: 'NF-e',
    status: 'COMPLETO',
    emitenteCnpj: '12345678000199',
    destinatarioCnpj: ALPHA,
    xmlPath: 'dfe/x.xml',
    xmlHash: 'hash',
  })
  const base = {
    db,
    getSettings: () => ({ dfeModuleEnabled: true, filesRoot: { path: root } }) as never,
    isVaultUnlocked: () => true,
    vault: {},
    rootPath: root,
    pacingMs: 0,
    sleep: async () => undefined,
    resolveTransport: async () => ({
      fetchImpl: (async () => new Response('')) as typeof fetch,
      cnpj: ALPHA,
    }),
  }
  return { db, close, client, root, base }
}

describe('verificação autônoma de status (consSitNFe)', () => {
  it('autorizada: registra o veredito e agenda rechecagem diária sem regredir o documento', async () => {
    const { close, base } = setup()
    try {
      let chamadas = 0
      const out = await runDfeStatusTick({
        ...base,
        consultarProtocolo: async () => {
          chamadas += 1
          return resposta({})
        },
      })
      expect(out.consultados).toBe(1)
      expect(out.autorizadas).toBe(1)
      expect(chamadas).toBe(1)
      expect(out.divergencias).toBe(0)
      // Rechecagem agendada: não entra de novo no mesmo dia.
      const segunda = await runDfeStatusTick({
        ...base,
        consultarProtocolo: async () => {
          chamadas += 1
          return resposta({})
        },
      })
      expect(segunda.ran).toBe(false)
      expect(chamadas).toBe(1)
    } finally {
      close()
    }
  })

  it('cancelada: marca o documento CANCELADO, absorve o evento e não reconsulta', async () => {
    const { db, close, base, client } = setup()
    try {
      const eventoXml = assinarElementoDfe(
        `<procEventoNFe><evento><infEvento Id="ID110111${CHAVE}01"><chNFe>${CHAVE}</chNFe><tpEvento>110111</tpEvento><nSeqEvento>1</nSeqEvento></infEvento></evento></procEventoNFe>`,
        { material: materialAssinatura('12345678000199'), elemento: 'infEvento' },
      )
      const out = await runDfeStatusTick({
        ...base,
        consultarProtocolo: async () =>
          resposta({
            cStat: '101',
            situacao: 'cancelada',
            cancelada: true,
            eventos: [{ chaveAcesso: CHAVE, tpEvento: '110111', nSeqEvento: '1', xml: eventoXml }],
          }),
      })
      expect(out.canceladas).toBe(1)
      expect(out.eventosAbsorvidos).toBe(1)
      expect(docRepo.getByChave(db, client.id, CHAVE)?.status).toBe('CANCELADO')
    } finally {
      close()
    }
  })

  it('656: abre backoff compartilhado e não insiste no lote', async () => {
    const { db, close, base, client } = setup()
    try {
      const out = await runDfeStatusTick({
        ...base,
        consultarProtocolo: async () => resposta({ cStat: '656', xMotivo: 'Consumo indevido' }),
      })
      expect(out.bloqueados).toBe(1)
      expect(nsuRepo.emBackoff(db, client.id, ALPHA)).toBeTruthy()
    } finally {
      close()
    }
  })

  it('orçamento horário esgotado: bloqueia sem chamar a SEFAZ', async () => {
    const { db, close, base, client } = setup()
    try {
      for (let i = 0; i < nsuRepo.LIMITE_CONSULTAS_POR_HORA; i++) {
        nsuRepo.consumirConsulta(db, client.id, ALPHA)
      }
      let chamadas = 0
      const out = await runDfeStatusTick({
        ...base,
        consultarProtocolo: async () => {
          chamadas += 1
          return resposta({})
        },
      })
      expect(chamadas).toBe(0)
      expect(out.bloqueados).toBe(1)
    } finally {
      close()
    }
  })
})
