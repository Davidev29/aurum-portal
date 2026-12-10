import { describe, expect, it } from 'vitest'
import {
  SAIDA_ETA_SIGET_PROCESSING_MS,
  estimateSaidaRow,
  summarizeSaidaByCompany,
  summarizeSaidaEta,
  type SaidaEtaRowFacts,
} from '../../shared/dfe-saida-eta'

const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const HORA = 60 * 60 * 1000

function row(patch: Partial<SaidaEtaRowFacts> = {}): SaidaEtaRowFacts {
  return {
    competencia: '2026-11',
    status: 'pendente',
    attempts: 0,
    requestedAt: null,
    nextRetryAt: null,
    lastStep: null,
    ...patch,
  }
}

describe('DF-e SAÍDA — prazo estimado da coleta', () => {
  it('concluídos são terminais e não entram na fila', () => {
    const baixado = estimateSaidaRow(
      row({ status: 'baixado', downloadedAt: '2026-12-09T10:00:00.000Z' }),
      NOW,
    )
    expect(baixado.terminal).toBe(true)
    expect(baixado.phase).toBe('concluido')
    expect(baixado.estimatedCompletionAt).toBe('2026-12-09T10:00:00.000Z')

    const semMovimento = estimateSaidaRow(row({ status: 'sem-movimento' }), NOW)
    expect(semMovimento.terminal).toBe(true)
    expect(semMovimento.phase).toBe('sem-movimento')
  })

  it('pendente espera a SEFAZ (~48 h) e o download', () => {
    const eta = estimateSaidaRow(row(), NOW)
    expect(eta.phase).toBe('na-fila')
    expect(eta.terminal).toBe(false)
    const conclusao = Date.parse(eta.estimatedCompletionAt!)
    expect(conclusao).toBeGreaterThanOrEqual(NOW + SAIDA_ETA_SIGET_PROCESSING_MS)
  })

  it('solicitado dentro de 48 h aguarda a SEFAZ; vencido, fica pronto para baixar', () => {
    const recente = estimateSaidaRow(
      row({ status: 'solicitado', requestedAt: new Date(NOW - 10 * HORA).toISOString() }),
      NOW,
    )
    expect(recente.phase).toBe('aguardando-sefaz')
    expect(Date.parse(recente.nextActionAt!)).toBeGreaterThan(NOW)

    const vencido = estimateSaidaRow(
      row({ status: 'solicitado', requestedAt: new Date(NOW - 60 * HORA).toISOString() }),
      NOW,
    )
    expect(vencido.phase).toBe('aguardando-sefaz')
    expect(Date.parse(vencido.nextActionAt!)).toBe(NOW)
  })

  it('download já disparado aguarda a captura do XML', () => {
    const eta = estimateSaidaRow(
      row({
        status: 'solicitado',
        lastStep: 'baixar',
        nextRetryAt: new Date(NOW + 15 * 60_000).toISOString(),
      }),
      NOW,
    )
    expect(eta.phase).toBe('aguardando-download')
    expect(eta.nextActionAt).toBe(new Date(NOW + 15 * 60_000).toISOString())
  })

  it('erro com retry vira backoff; erro esgotado exige intervenção sem data', () => {
    const backoff = estimateSaidaRow(
      row({
        status: 'erro',
        attempts: 2,
        nextRetryAt: new Date(NOW + 4 * HORA).toISOString(),
      }),
      NOW,
    )
    expect(backoff.phase).toBe('backoff')
    expect(backoff.estimatedCompletionAt).toBeTruthy()

    const esgotado = estimateSaidaRow(row({ status: 'erro', attempts: 5, nextRetryAt: null }), NOW)
    expect(esgotado.phase).toBe('intervencao')
    expect(esgotado.estimatedCompletionAt).toBeNull()
  })

  it('resumo agrega contagens e serializa a fila (prazo cresce com o tamanho)', () => {
    const um = summarizeSaidaEta([row({ competencia: '2026-11' })], NOW, { actionsPerDay: 2 })
    const tres = summarizeSaidaEta(
      [
        row({ competencia: '2026-09' }),
        row({ competencia: '2026-10' }),
        row({ competencia: '2026-11' }),
      ],
      NOW,
      { actionsPerDay: 2 },
    )
    expect(um.abertas).toBe(1)
    expect(um.concluidas).toBe(0)
    expect(tres.total).toBe(3)
    expect(tres.abertas).toBe(3)
    expect(Date.parse(tres.estimatedCompletionAt!)).toBeGreaterThan(
      Date.parse(um.estimatedCompletionAt!),
    )
  })

  it('intervenção manual não ganha prazo inventado', () => {
    const resumo = summarizeSaidaEta([row({ status: 'erro', attempts: 5, nextRetryAt: null })], NOW)
    expect(resumo.intervencoes).toBe(1)
    expect(resumo.nextActionAt).toBeNull()
    expect(resumo.estimatedCompletionAt).toBeNull()
    expect(resumo.label).toContain('intervenção')
  })

  it('resumo vazio e resumo concluído têm rótulos honestos', () => {
    expect(summarizeSaidaEta([], NOW).label).toBe('Sem competências enfileiradas')
    const concluido = summarizeSaidaEta(
      [row({ status: 'baixado' }), row({ status: 'sem-movimento' })],
      NOW,
    )
    expect(concluido.abertas).toBe(0)
    expect(concluido.label).toBe('Coleta concluída')
    expect(concluido.estimatedCompletionAt).toBeNull()
  })

  it('agrupa por empresa preservando CNPJs e contagem por status', () => {
    const grupos = summarizeSaidaByCompany(
      [
        { ...row({ status: 'solicitado' }), companyId: 'alpha', cnpj: '11222333000181' },
        { ...row({ status: 'baixado' }), companyId: 'alpha', cnpj: '11222333000181' },
        { ...row({ status: 'erro', attempts: 1 }), companyId: 'beta', cnpj: '12345678000195' },
      ],
      NOW,
    )
    expect(grupos).toHaveLength(2)
    const alpha = grupos.find((g) => g.companyId === 'alpha')!
    expect(alpha.cnpjs).toEqual(['11222333000181'])
    expect(alpha.statusCounts).toEqual({ solicitado: 1, baixado: 1 })
    expect(alpha.total).toBe(2)
  })
})
