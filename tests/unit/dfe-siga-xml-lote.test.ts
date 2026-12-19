import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  classificarArquivoSiga,
  executarColetaSiga,
  type SigaXlsxFonte,
} from '../../electron/main/dfe/dfe-siga-coleta'

const ALPHA = '11222333000181'
const NFE = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe><infNFe Id="NFe35261112345678000199550030000012341000012340" versao="4.00"></infNFe></NFe></nfeProc>`

function fonteCom(bytes: Buffer, nomeArquivo = 'lote.xml'): SigaXlsxFonte {
  return { obter: async () => [{ bytes, nomeArquivo }] }
}

describe('lote XML do SIGA', () => {
  it('classifica pelos bytes: XML/ZIP fiscal × XLSX × outro', () => {
    expect(classificarArquivoSiga(Buffer.from(NFE))).toBe('xml')
    expect(classificarArquivoSiga(Buffer.from('coluna,valor\n1,2'))).toBe('outro')
    expect(classificarArquivoSiga(Buffer.alloc(0))).toBe('outro')
  })

  it('XML devolvido pelo SIGA entra pelo ingestor do acervo, sem parser de planilha', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA, uf: 'CE' })
      const root = mkdtempSync(path.join(tmpdir(), 'siga-xml-'))
      const recebidos: string[] = []
      const resumo = await executarColetaSiga({
        db,
        fonte: fonteCom(Buffer.from(NFE)),
        companyId: client.id,
        cnpj: ALPHA,
        cnpjsPermitidos: [ALPHA],
        modelos: ['55'],
        periodoIni: '2026-11',
        periodoFim: '2026-11',
        formatoArquivo: 'XML',
        rootPath: root,
        ingerirXml: async (files) => {
          recebidos.push(...files.map((f) => f.name))
          return { importados: 2, atualizados: 1, rejeitados: 1 }
        },
      })
      expect(recebidos).toEqual(['lote.xml'])
      expect(resumo.modelos[0]?.xmlsImportados).toBe(3)
      expect(resumo.modelos[0]?.xmlsRejeitados).toBe(1)
      expect(resumo.modelos[0]?.chavesUnicas).toBe(0)
    } finally {
      close()
    }
  })

  it('sem raiz nem ingestor o XML é diagnosticado, nunca descartado em silêncio', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const client = createClient(db, { type: 'PJ', name: 'ALFA', document: ALPHA, uf: 'CE' })
      const resumo = await executarColetaSiga({
        db,
        fonte: fonteCom(Buffer.from(NFE)),
        companyId: client.id,
        cnpj: ALPHA,
        cnpjsPermitidos: [ALPHA],
        modelos: ['55'],
        formatoArquivo: 'XML',
      })
      expect(resumo.modelos[0]?.diagnosticos).toContain('xml-do-siga-sem-raiz-de-armazenamento')
    } finally {
      close()
    }
  })
})
