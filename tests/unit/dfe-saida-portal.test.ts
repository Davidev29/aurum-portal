import { afterEach, describe, expect, it } from 'vitest'
import {
  beginSaidaPortalCollection,
  buildBaixarXmlSolicitadoScript,
  buildSolicitarXmlScript,
  clearSaidaPortalCollection,
  getPendingSaidaCollection,
  matchSaidaDownload,
  parsePortalStepResult,
} from '../../electron/main/dfe/dfe-saida-portal'

afterEach(() => clearSaidaPortalCollection())

describe('DF-e SAÍDA — robô do portal SEFAZ/DT-e (scripts e captura)', () => {
  it('script de solicitação navega por texto visível e devolve manual quando falta alvo', () => {
    const script = buildSolicitarXmlScript('2026-12')
    expect(script).toContain('documentos fiscais')
    expect(script).toContain('solicitar xml')
    expect(script).toContain('2026-12')
    expect(script).toContain('emitid')
    expect(script).toContain("return 'manual:")
    expect(script).toContain("return 'ok:solicitacao-enviada'")
    expect(() => buildSolicitarXmlScript('2026-13')).toThrow()
    expect(() => buildSolicitarXmlScript('dezembro')).toThrow()
  })

  it('script de download procura ação de baixar visível', () => {
    const script = buildBaixarXmlSolicitadoScript()
    expect(script).toContain('baixar xml')
    expect(script).toContain('download')
    expect(script).toContain('nenhum-download-disponivel')
  })

  it('classifica o retorno do portal sem inventar sucesso', () => {
    expect(parsePortalStepResult('ok:solicitacao-enviada')).toEqual({
      outcome: 'ok',
      detail: 'solicitacao-enviada',
    })
    expect(parsePortalStepResult('manual:campo-de-periodo-nao-encontrado').outcome).toBe('manual')
    expect(parsePortalStepResult('erro:boom').outcome).toBe('erro')
    expect(parsePortalStepResult(null).outcome).toBe('erro')
    expect(parsePortalStepResult('qualquer-coisa').outcome).toBe('erro')
  })

  it('captura do download só com coleta pendente e XML/ZIP concluído', () => {
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'completed',
        savePath: 'C:/dl/notas.zip',
      }),
    ).toBeNull()

    const pending = beginSaidaPortalCollection({
      companyId: 'company-1',
      cnpj: '11222333000181',
      competencia: '2026-12',
      sessionId: 'session-1',
      etapa: 'baixar',
    })
    expect(getPendingSaidaCollection()).toEqual(pending)
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'completed',
        savePath: 'C:/dl/notas.zip',
      }),
    ).toEqual(pending)
    expect(
      matchSaidaDownload({ filename: 'nota.xml', state: 'completed', savePath: 'C:/dl/nota.xml' }),
    ).toEqual(pending)
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'progressing',
        savePath: 'C:/dl/notas.zip',
      }),
    ).toBeNull()
    expect(
      matchSaidaDownload({
        filename: 'boleto.pdf',
        state: 'completed',
        savePath: 'C:/dl/boleto.pdf',
      }),
    ).toBeNull()

    clearSaidaPortalCollection()
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'completed',
        savePath: 'C:/dl/notas.zip',
      }),
    ).toBeNull()
  })
})
