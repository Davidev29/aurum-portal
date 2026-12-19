import { describe, expect, it } from 'vitest'
import { classificarCStat, classificarHttp } from '../../electron/main/dfe/dfe-error-classification'

describe('classificação única de erros DF-e', () => {
  it('cStat canônicos têm classe e terminalidade estáveis', () => {
    expect(classificarCStat('656')).toMatchObject({ classe: 'THROTTLE', stopBatch: true })
    expect(classificarCStat('641')).toMatchObject({ classe: 'SEM_ACESSO', terminal: false })
    expect(classificarCStat('618')).toMatchObject({ classe: 'SEM_ACESSO', terminal: false })
    expect(classificarCStat('215')).toMatchObject({ classe: 'PERMANENTE', terminal: true })
    expect(classificarCStat('108').retryMs).toBeGreaterThan(0)
    expect(classificarCStat('137').retryMs).toBeGreaterThan(0)
  })

  it('texto só desempata quando o código não tem regra', () => {
    expect(classificarCStat('999', 'Rejeicao: Consumo Indevido').classe).toBe('THROTTLE')
    expect(classificarCStat('999', 'captcha na página')).toMatchObject({
      classe: 'CAPTCHA',
      retryMs: null,
    })
    expect(classificarCStat('999', 'certificado expirado').classe).toBe('CERTIFICADO')
    expect(classificarCStat('999', 'sessão expirada').classe).toBe('SESSAO')
    expect(classificarCStat('999', 'motivo qualquer')).toMatchObject({
      classe: 'DESCONHECIDO',
      terminal: false,
    })
  })

  it('HTTP: throttle, indisponibilidade e recusa permanente', () => {
    expect(classificarHttp(429)).toMatchObject({ classe: 'THROTTLE', stopBatch: true })
    expect(classificarHttp(503).classe).toBe('TRANSIENTE')
    expect(classificarHttp(403).classe).toBe('SESSAO')
    expect(classificarHttp(400)).toMatchObject({ classe: 'PERMANENTE', terminal: true })
  })

  it('aceita retry-after como backoff', () => {
    expect(classificarHttp(429, 5 * 60_000).retryMs).toBe(5 * 60_000)
  })
})
