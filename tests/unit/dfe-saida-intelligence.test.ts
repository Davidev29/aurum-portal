import { describe, expect, it } from 'vitest'
import {
  addMonths,
  backoffMsForAttempt,
  coverageWindow,
  currentCompetencia,
  decideSaidaActions,
  SAIDA_SIGET_PROCESSING_MS,
  type SaidaCompanyFacts,
} from '../../electron/main/dfe/dfe-saida-intelligence'
import type { DfeSaidaCoverage } from '../../electron/main/dfe/repositories/dfe-saida-coverage'

const ALPHA = '11222333000181'
const NOW = Date.parse('2026-12-08T15:00:00.000Z')
const CUR = '2026-12'

function company(patch: Partial<SaidaCompanyFacts> = {}): SaidaCompanyFacts {
  return {
    companyId: 'c1',
    cnpj: ALPHA,
    active: true,
    hasCertificate: true,
    knownEmitter: false,
    ...patch,
  }
}

function row(patch: Partial<DfeSaidaCoverage> = {}): DfeSaidaCoverage {
  return {
    companyId: 'c1',
    cnpj: ALPHA,
    competencia: CUR,
    status: 'pendente',
    requestedAt: null,
    downloadedAt: null,
    attempts: 0,
    nextRetryAt: null,
    lastError: null,
    lastStep: null,
    lastOutcome: null,
    docsCount: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...patch,
  }
}

function decide(overrides: {
  companies?: SaidaCompanyFacts[]
  coverage?: DfeSaidaCoverage[]
  docs?: Record<string, number>
  nowMs?: number
}) {
  return decideSaidaActions({
    companies: overrides.companies ?? [company()],
    coverage: overrides.coverage ?? [],
    docsByCompanyMonth: new Map(Object.entries(overrides.docs ?? {})),
    nowMs: overrides.nowMs ?? NOW,
  })
}

function kindFor(decisions: ReturnType<typeof decide>, competencia: string) {
  return decisions.find((d) => d.competencia === competencia)?.kind
}

describe('inteligência fiscal de emitidas — calendário e backoff', () => {
  it('calcula competências e janela de cobertura em America/Sao_Paulo', () => {
    expect(addMonths('2026-12', -2)).toBe('2026-10')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
    expect(currentCompetencia(NOW)).toBe('2026-12')
    expect(coverageWindow(NOW)).toEqual(['2026-10', '2026-11', '2026-12'])
  })

  it('backoff progressivo com teto', () => {
    expect(backoffMsForAttempt(0)).toBe(60 * 60_000)
    expect(backoffMsForAttempt(1)).toBe(4 * 60 * 60_000)
    expect(backoffMsForAttempt(2)).toBe(12 * 60 * 60_000)
    expect(backoffMsForAttempt(9)).toBe(72 * 60 * 60_000)
    expect(backoffMsForAttempt(0, true)).toBe(2 * 60 * 60_000)
  })
})

describe('inteligência fiscal de emitidas — decisões', () => {
  it('sem cobertura e sem documentos: cria pendente nas 3 competências', () => {
    const decisions = decide({})
    expect(decisions.filter((d) => d.kind === 'criar-pendente')).toHaveLength(3)
  })

  it('documento presente vence: mês com SAÍDA vira baixar-sem-portal (marcar-baixado)', () => {
    const decisions = decide({
      coverage: [row({ status: 'pendente' })],
      docs: { 'c1|2026-12': 4 },
    })
    expect(kindFor(decisions, CUR)).toBe('marcar-baixado')
  })

  it('solicitado: aguarda 48h do SIGET e só então baixa', () => {
    const requestedAt = new Date(NOW - SAIDA_SIGET_PROCESSING_MS + 60_000).toISOString()
    const waiting = decide({
      coverage: [row({ status: 'solicitado', requestedAt, lastStep: 'solicitar' })],
    })
    expect(kindFor(waiting, CUR)).toBe('aguardar-processamento')

    const ready = decide({
      coverage: [
        row({
          status: 'solicitado',
          requestedAt: new Date(NOW - SAIDA_SIGET_PROCESSING_MS - 60_000).toISOString(),
          lastStep: 'solicitar',
        }),
      ],
    })
    expect(kindFor(ready, CUR)).toBe('baixar')
    expect(ready.find((d) => d.competencia === CUR)?.priority).toBe(0)
  })

  it('download sem documentos: tenta baixar de novo e encerra no limite', () => {
    // Re-solicitar reiniciaria a espera de 48 h e duplicaria o pedido; o
    // download vazio deve ser reparado por outra tentativa de download.
    const repair = decide({
      coverage: [row({ status: 'solicitado', lastStep: 'baixar', attempts: 1 })],
    })
    expect(kindFor(repair, CUR)).toBe('baixar')

    const done = decide({
      coverage: [row({ status: 'solicitado', lastStep: 'baixar', attempts: 5 })],
    })
    expect(kindFor(done, CUR)).toBe('marcar-sem-movimento')
  })

  it('erro: respeita nextRetryAt e pede intervenção após 5 tentativas', () => {
    const future = new Date(NOW + 60 * 60_000).toISOString()
    const waiting = decide({
      coverage: [row({ status: 'erro', attempts: 1, nextRetryAt: future })],
    })
    expect(kindFor(waiting, CUR)).toBe('aguardar-retry')

    const exhausted = decide({
      coverage: [row({ status: 'erro', attempts: 5, nextRetryAt: future })],
    })
    expect(kindFor(exhausted, CUR)).toBe('intervencao')
  })

  it('empresa sem certificado ou sem CNPJ-âncora é pulada com motivo claro', () => {
    const noCert = decide({ companies: [company({ hasCertificate: false })] })
    expect(noCert[0]?.kind).toBe('pular-sem-certificado')

    const noAnchor = decide({ companies: [company({ cnpj: '' })] })
    expect(noAnchor[0]?.kind).toBe('pular-sem-certificado')
  })

  it('empresa emissora conhecida tem prioridade de coleta sobre sondagem', () => {
    const decisions = decide({
      companies: [
        company({ companyId: 'c1' }),
        company({ companyId: 'c2', cnpj: '12345678000195', knownEmitter: true }),
      ],
      coverage: [row(), row({ companyId: 'c2', cnpj: '12345678000195' })],
    })
    const firstPortal = decisions.find((d) => d.kind === 'solicitar')
    expect(firstPortal?.companyId).toBe('c2')
  })

  it('processa competências históricas enfileiradas fora da janela automática', () => {
    const decisions = decide({
      coverage: [row({ competencia: '2020-03', status: 'pendente' })],
    })
    expect(kindFor(decisions, '2020-03')).toBe('solicitar')
    // A janela automática continua sendo criada quando não há linha.
    expect(decisions.filter((d) => d.kind === 'criar-pendente')).toHaveLength(3)
  })
})
