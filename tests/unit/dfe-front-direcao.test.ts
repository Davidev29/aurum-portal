import { describe, expect, it } from 'vitest'
import {
  dedupeDfeDocumentsByChave,
  extractDfeEmissionYmd,
  matchesDfeDirecao,
  matchesSelectedParty,
  partyOptionId,
  resolveDfeDirecao,
  resolveDfeDirecaoPasta,
  sortDfeDocumentsDesc,
} from '../../shared/dfe-direcao'
interface TestDoc {
  id: string
  companyId: string
  chaveAcesso: string
  modelo: string
  tipo: string
  nsu: string | null
  status: string
  emitenteCnpj: string | null
  emitenteNome: string | null
  valorTotal: string | null
  dataEmissao: string | null
  createdAt?: string
  updatedAt?: string
  xmlPath?: string | null
  xmlHash?: string | null
  numero?: string | null
  numeroNota?: string | null
}

const ALPHA = '11222333000181'
const EXTERNO = '99999999000199'

function doc(partial: Partial<TestDoc>): TestDoc {
  return {
    id: 'id-1',
    companyId: 'company-1',
    chaveAcesso: '3526'.padEnd(44, '0'),
    modelo: '55',
    tipo: 'NF-e',
    nsu: '1',
    status: 'COMPLETO',
    emitenteCnpj: null,
    emitenteNome: null,
    valorTotal: '10.00',
    dataEmissao: null,
    ...partial,
  }
}

describe('DF-e front — direção/cronologia/dedupe (espelho do backend)', () => {
  it('resolveDfeDirecao: destinatário cliente=ENTRADA, emitente cliente=SAIDA', () => {
    expect(
      resolveDfeDirecao({ emitenteCnpj: EXTERNO, destinatarioCnpj: ALPHA, companyCnpj: ALPHA }, [
        ALPHA,
      ]).direcao,
    ).toBe('ENTRADA')
    expect(
      resolveDfeDirecao({ emitenteCnpj: ALPHA, destinatarioCnpj: EXTERNO, companyCnpj: ALPHA }, [
        ALPHA,
      ]).direcao,
    ).toBe('SAIDA')
    expect(matchesDfeDirecao('AMBAS', 'ENTRADA')).toBe(true)
    expect(matchesDfeDirecao('AMBAS', 'SAIDA')).toBe(true)
    expect(matchesDfeDirecao('INDETERMINADA', 'ENTRADA')).toBe(false)
  })

  it('resolveDfeDirecaoPasta separa ENTRADA/SAIDA pela perspectiva da empresa da pasta', () => {
    // Recebida (empresa destinatária/tomadora) ⇒ ENTRADA.
    expect(
      resolveDfeDirecaoPasta(
        { emitenteCnpj: EXTERNO, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
        [ALPHA],
      ),
    ).toBe('ENTRADA')
    // Emitida pela empresa ⇒ SAIDA.
    expect(
      resolveDfeDirecaoPasta(
        { emitenteCnpj: ALPHA, destinatarioCnpj: EXTERNO, companyCnpj: ALPHA },
        [ALPHA],
      ),
    ).toBe('SAIDA')
    // AMBAS (contraparte também cliente): decide pelo polo da empresa da pasta.
    expect(
      resolveDfeDirecaoPasta(
        { emitenteCnpj: ALPHA, destinatarioCnpj: EXTERNO, companyCnpj: ALPHA },
        [ALPHA, EXTERNO],
        [ALPHA],
      ),
    ).toBe('SAIDA')
    expect(
      resolveDfeDirecaoPasta(
        { emitenteCnpj: EXTERNO, destinatarioCnpj: ALPHA, companyCnpj: ALPHA },
        [ALPHA, EXTERNO],
        [ALPHA],
      ),
    ).toBe('ENTRADA')
    // INDETERMINADA cai em ENTRADA (mesma inferência da contagem de coleta).
    expect(resolveDfeDirecaoPasta({ emitenteCnpj: EXTERNO })).toBe('ENTRADA')
  })

  it('extractDfeEmissionYmd mantém o dia fiscal brasileiro', () => {
    expect(extractDfeEmissionYmd('2026-12-07T22:30:00-03:00')).toBe('2026-12-07')
    expect(extractDfeEmissionYmd('2026-12-08T01:30:00.000Z')).toBe('2026-12-07')
  })

  it('sortDfeDocumentsDesc ordena por instante real, não por string', () => {
    const hojeNoiteUtc = doc({
      id: 'hoje',
      dataEmissao: '2026-12-07T22:30:00-03:00',
    })
    const ontem = doc({ id: 'ontem', dataEmissao: '2026-12-06T23:00:00-03:00' })
    const semDataRecente = doc({
      id: 'coleta',
      dataEmissao: null,
      createdAt: '2026-12-07T12:00:00.000Z',
    })
    const sorted = sortDfeDocumentsDesc([ontem, semDataRecente, hojeNoiteUtc])
    expect(sorted.map((d) => d.id)).toEqual(['hoje', 'coleta', 'ontem'])
  })

  it('dedupe por chave na visão unificada prefere COMPLETO com XML', () => {
    const chave = `35${'2612'}${EXTERNO}55${'001'}${'000000777'}1${'00001234'}0`
    const resumo = doc({
      id: 'a',
      chaveAcesso: chave,
      status: 'RESUMO',
      companyId: 'destinatario',
    })
    const completo = doc({
      id: 'b',
      chaveAcesso: chave,
      status: 'COMPLETO',
      companyId: 'emitente',
      xmlPath: 'CLIENTE\\XML\\NF.xml',
      updatedAt: '2026-12-07T10:00:00.000Z',
    })
    const deduped = dedupeDfeDocumentsByChave([resumo, completo])
    expect(deduped).toHaveLength(1)
    expect(deduped[0]?.id).toBe('b')
  })

  it('matchesSelectedParty casa por CNPJ estável (combobox de contraparte)', () => {
    const optionId = partyOptionId('11.222.333/0001-81', 'ALPHA LTDA')
    expect(optionId).toBe(`cnpj:${ALPHA}`)
    expect(matchesSelectedParty(optionId, ALPHA, 'ALPHA LTDA')).toBe(true)
    expect(matchesSelectedParty(optionId, EXTERNO, 'OUTRO LTDA')).toBe(false)
    expect(matchesSelectedParty('', EXTERNO, 'OUTRO LTDA')).toBe(true)
    const nomeId = partyOptionId(null, 'Fornecedor Sem CNPJ')
    expect(matchesSelectedParty(nomeId, null, 'FORNECEDOR SEM CNPJ')).toBe(true)
  })
})
