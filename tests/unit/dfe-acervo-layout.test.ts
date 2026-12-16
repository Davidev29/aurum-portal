import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as docRepo from '../../electron/main/dfe/repositories/dfe-documents'
import * as eventRepo from '../../electron/main/dfe/repositories/dfe-events'
import {
  classifyDfeAcervoPath,
  isDfeEventoXml,
  reconcileDfeAcervoLayout,
  rootElementName,
} from '../../electron/main/dfe/dfe-acervo-layout'
import { resolveDfeEventoSubDir } from '../../electron/main/dfe/dfe-sync'

const CLIENTE = { name: 'ACME LTDA', document: '11222333000181' }
const PASTA = 'ACME LTDA'

function chave(seq: number): string {
  // 6 (cUF+AAMM) + 14 (CNPJ) + 2 (modelo) + 3 (série) + 9 (número) + 1 + 8 + 1 = 44
  return `232611${CLIENTE.document}57001${String(seq).padStart(9, '0')}1${String(seq).padStart(8, '0')}0`
}

function docXml(chaveAcesso: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><cteProc><CTe><infCte Id="CTe${chaveAcesso}"><ide/></infCte></CTe></cteProc>`
}

function eventoXml(chaveAcesso: string): string {
  return `<?xml version="1.0"?><evento><infEvento><chNFe>${chaveAcesso}</chNFe><tpEvento>210210</tpEvento></infEvento></evento>`
}

function escrever(root: string, rel: string, conteudo: string): string {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, conteudo, 'utf8')
  return abs
}

const fiscal = (rest: string): string => path.join(PASTA, 'DEPARTAMENTOS', 'FISCAL', rest)

describe('classificação do acervo DF-e', () => {
  it('reconhece o layout canônico, o legado fiscal e a raiz dfe antiga', () => {
    expect(classifyDfeAcervoPath(fiscal('NF 55\\2026\\2026-12\\ENTRADA\\XML\\a.xml'))).toBe(
      'canonical',
    )
    expect(classifyDfeAcervoPath(fiscal('CT-e 57\\2026\\2026-11\\SAIDA\\PDF\\a.pdf'))).toBe(
      'canonical',
    )
    expect(classifyDfeAcervoPath(fiscal('NF 55\\2026\\2026-12\\XML\\a.xml'))).toBe('legacy-fiscal')
    expect(classifyDfeAcervoPath('dfe\\empresa-1\\chave.xml')).toBe('legacy-root')
    // NFS-e tem layout próprio: o passo DF-e nunca toca nela.
    expect(classifyDfeAcervoPath(fiscal('NFS-e\\2026\\11.2026\\ENTRADAS\\a.xml'))).toBe('other')
    expect(classifyDfeAcervoPath('.quarantine\\dfe-legado\\a.xml')).toBe('other')
    expect(classifyDfeAcervoPath('CLIENTE\\DEPARTAMENTOS\\CONTABIL\\a.xml')).toBe('other')
  })

  it('reconhece a raiz do XML (documento × evento)', () => {
    expect(rootElementName('<?xml version="1.0"?>\n<cteProc><CTe/></cteProc>')).toBe('cteproc')
    expect(rootElementName('<?xml version="1.0"?><nfe:nfeProc xmlns:nfe="x"/>')).toBe('nfeproc')
    expect(isDfeEventoXml(eventoXml(chave(1)))).toBe(true)
    expect(isDfeEventoXml(docXml(chave(1)))).toBe(false)
  })
})

describe('gravação de eventos no layout canônico', () => {
  it('herda a pasta XML do documento; sem documento usa a direção padrão (nunca dfe/<empresa>)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, { type: 'PJ', ...CLIENTE })
      const chaveA = chave(9)
      const xmlPath = fiscal('NF 55\\2026\\2026-12\\ENTRADA\\XML\\NF N°9.xml')
      docRepo.upsert(db, {
        companyId: cliente.id,
        chaveAcesso: chaveA,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        xmlPath,
      })
      const doc = docRepo.getByChave(db, cliente.id, chaveA)
      expect(resolveDfeEventoSubDir(db, cliente.id, chaveA, doc)).toBe(path.dirname(xmlPath))

      const semDoc = resolveDfeEventoSubDir(db, cliente.id, chave(10), null, 'SAIDA')
      // buildDfeSubDir usa separadores duplicados (tolerados pelo Windows):
      // normaliza antes de comparar.
      expect(path.win32.normalize(semDoc)).toContain('\\SAIDA\\XML')
      expect(path.win32.normalize(semDoc)).not.toMatch(/(^|\\)dfe(\\|$)/)
    } finally {
      close()
    }
  })
})

describe('reconciliação do acervo DF-e', () => {
  it('quarentena o legado com canônico existente, restaura o canônico ausente e preserva o resto', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'dfe-acervo-'))
    const { db, close } = createDatabase(':memory:')
    try {
      const cliente = createClient(db, { type: 'PJ', ...CLIENTE })
      const chaveA = chave(1)
      const chaveB = chave(2)
      const chaveC = chave(3)

      const canonicoA = fiscal('NF 55\\2026\\2026-12\\ENTRADA\\XML\\NF N°10.xml')
      escrever(root, canonicoA, docXml(chaveA))
      docRepo.upsert(db, {
        companyId: cliente.id,
        chaveAcesso: chaveA,
        modelo: '55',
        tipo: 'NF-e',
        status: 'COMPLETO',
        xmlPath: canonicoA,
      })

      // Legado sem direção, cópia canônica existe → quarentena (XML + PDF).
      escrever(root, fiscal('NF 55\\2026\\2026-12\\XML\\NF N°10.xml'), docXml(chaveA))
      escrever(root, fiscal('NF 55\\2026\\2026-12\\XML\\NF N°10.pdf'), '%PDF legado')

      // Legado sem direção e canônico AUSENTE → restaura no caminho do banco.
      const canonicoB = fiscal('CT-e 57\\2026\\2026-11\\SAIDA\\XML\\CT-e N°20.xml')
      escrever(root, fiscal('CT-e 57\\2026\\2026-11\\XML\\CT-e N°20.xml'), docXml(chaveB))
      docRepo.upsert(db, {
        companyId: cliente.id,
        chaveAcesso: chaveB,
        modelo: '57',
        tipo: 'CT-e',
        status: 'COMPLETO',
        xmlPath: canonicoB,
      })

      // Evento legado com canônico existente → quarentena (nunca restaurado).
      const canonicoC = fiscal('MDF-e 58\\2026\\2026-10\\ENTRADA\\XML\\MDF-e N°30.xml')
      escrever(root, canonicoC, docXml(chaveC))
      const eventoLegado = fiscal('MDF-e 58\\2026\\2026-10\\XML\\evento.xml')
      escrever(root, eventoLegado, eventoXml(chaveC))
      const eventoRow = eventRepo.create(db, {
        dfeDocumentId: null,
        chaveAcesso: chaveC,
        tpEvento: '210210',
        descricaoEvento: null,
        nsu: null,
        xmlPath: eventoLegado,
        dataEvento: null,
      })
      docRepo.upsert(db, {
        companyId: cliente.id,
        chaveAcesso: chaveC,
        modelo: '58',
        tipo: 'MDF-e',
        status: 'COMPLETO',
        xmlPath: canonicoC,
      })

      // Raiz legada dfe/<empresa>/ → quarentena.
      escrever(root, path.join('dfe', cliente.id, `${chaveA}.xml`), docXml(chaveA))
      escrever(root, path.join('dfe', cliente.id, `${chaveA}.pdf`), '%PDF raiz')

      // Fora do escopo DF-e: NFS-e e outro modelo fiscal do departamento.
      const nfse = fiscal('NFS-e\\2026\\11.2026\\ENTRADAS\\nota.xml')
      escrever(root, nfse, '<NFSe/>')
      const iss = fiscal('CERTIFICADO DE ESCRITURAÇÃO DO ISS\\2026\\11.2026\\cert.pdf')
      escrever(root, iss, '%PDF ISS')

      const result = await reconcileDfeAcervoLayout({ db, rootPath: root })

      // XML+PDF legado A, evento e XML+PDF da raiz → 5 em quarentena.
      expect(result.quarantined).toBe(5)
      // B restaurado no caminho canônico.
      expect(result.restored).toBe(1)
      expect(result.errors).toBe(0)

      // Canônico intacto e legado fora da vista.
      expect(existsSync(path.join(root, canonicoA))).toBe(true)
      expect(existsSync(path.join(root, fiscal('NF 55\\2026\\2026-12\\XML\\NF N°10.xml')))).toBe(
        false,
      )
      expect(
        existsSync(
          path.join(
            root,
            '.quarantine',
            'dfe-legado',
            fiscal('NF 55\\2026\\2026-12\\XML\\NF N°10.xml'),
          ),
        ),
      ).toBe(true)
      expect(
        existsSync(
          path.join(
            root,
            '.quarantine',
            'dfe-legado',
            fiscal('NF 55\\2026\\2026-12\\XML\\NF N°10.pdf'),
          ),
        ),
      ).toBe(true)

      // Restaurado no destino exato do banco.
      expect(existsSync(path.join(root, canonicoB))).toBe(true)

      // Pasta antiga sem direção foi podada.
      expect(existsSync(path.join(root, fiscal('NF 55\\2026\\2026-12\\XML')))).toBe(false)

      // O caminho do evento no banco acompanhou o arquivo (nunca fica órfão).
      const eventoAtualizado = eventRepo.listByChave(db, chaveC).find((e) => e.id === eventoRow.id)
      expect(eventoAtualizado?.xmlPath).toContain('.quarantine')

      // Escopos alheios intocados.
      expect(existsSync(path.join(root, nfse))).toBe(true)
      expect(existsSync(path.join(root, iss))).toBe(true)

      // Raiz dfe/<empresa> esvaziada e podada.
      expect(existsSync(path.join(root, 'dfe', cliente.id))).toBe(false)
    } finally {
      close()
    }
  })
})
