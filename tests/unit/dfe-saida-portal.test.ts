import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  beginSaidaPortalCollection,
  buildBaixarXmlSolicitadoScript,
  buildSolicitarXmlScript,
  clearSaidaPortalCollection,
  executeSaidaPortalStep,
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

  it('scripts gerados são sintaticamente válidos (o portal executa o texto cru)', () => {
    // Regressão: o script de solicitação já foi gerado com parêntese faltando
    // e o portal sempre devolvia erro de sintaxe. Validar com o parser real.
    for (const competencia of ['2026-02', '2026-12', '2024-02']) {
      expect(() => new Function(buildSolicitarXmlScript(competencia))).not.toThrow()
    }
    expect(() => new Function(buildBaixarXmlSolicitadoScript())).not.toThrow()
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

  it('reserva atômica: duas aberturas concorrentes, só uma abre sessão', async () => {
    let resolveOpen: ((value: { sessionId: string; reused: boolean }) => void) | undefined
    const openPromise = new Promise<{ sessionId: string; reused: boolean }>((resolve) => {
      resolveOpen = resolve
    })
    const sessions = {
      open: vi.fn(() => openPromise),
      executeInSession: vi.fn(async () => 'ok:passo'),
      list: () => [{ id: 'sess-1', status: 'authenticated', background: true }],
    }
    const base = {
      sessions,
      companyId: 'company-1',
      certificateId: 'cert-1',
      competencia: '2026-11',
      etapa: 'solicitar' as const,
      sleep: async () => {},
    }
    const primeira = executeSaidaPortalStep(base)
    const segunda = executeSaidaPortalStep(base)
    resolveOpen?.({ sessionId: 'sess-1', reused: false })
    const [r1, r2] = await Promise.all([primeira, segunda])
    expect(sessions.open).toHaveBeenCalledTimes(1)
    expect([r1.stage, r2.stage].sort()).toEqual(['ocupado', 'solicitado'])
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
        sessionId: 'session-1',
      }),
    ).toEqual(pending)
    expect(
      matchSaidaDownload({
        filename: 'nota.xml',
        state: 'completed',
        savePath: 'C:/dl/nota.xml',
        sessionId: 'session-1',
      }),
    ).toEqual(pending)
    // Sessão diferente (ou ambígua) nunca captura.
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'completed',
        savePath: 'C:/dl/notas.zip',
        sessionId: 'session-2',
      }),
    ).toBeNull()
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'completed',
        savePath: 'C:/dl/notas.zip',
      }),
    ).toBeNull()
    expect(
      matchSaidaDownload({
        filename: 'notas.zip',
        state: 'progressing',
        savePath: 'C:/dl/notas.zip',
        sessionId: 'session-1',
      }),
    ).toBeNull()
    expect(
      matchSaidaDownload({
        filename: 'boleto.pdf',
        state: 'completed',
        savePath: 'C:/dl/boleto.pdf',
        sessionId: 'session-1',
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
