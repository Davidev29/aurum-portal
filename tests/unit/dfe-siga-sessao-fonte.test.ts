import { describe, expect, it } from 'vitest'
import { createSigaSessaoFonte } from '../../electron/main/dfe/dfe-siga-sessao-fonte'

const CNPJ = '54509552000159'
const XLSX = Buffer.from('conteudo-xlsx-sintetico')

class FakeSessions {
  abertas: Array<Record<string, unknown>> = []
  fechadas: string[] = []
  status: 'authenticated' | 'manual' = 'authenticated'
  navCalls = 0
  listCalls = 0
  scripts: string[] = []

  async open(request: Record<string, unknown>) {
    this.abertas.push(request)
    return { sessionId: 'sessao-1', reused: false }
  }
  list() {
    return [{ id: 'sessao-1', status: this.status }]
  }
  close(id: string) {
    this.fechadas.push(id)
  }
  async executeInSession(_id: string, script: string): Promise<unknown> {
    this.scripts.push(script)
    if (script.includes('location.assign')) {
      this.navCalls += 1
      return this.navCalls === 1 ? { stage: 'navegando' } : { stage: 'pronto' }
    }
    if (script.includes("method: 'POST'")) {
      return { stage: 'solicitar', status: 200, ok: true, body: '' }
    }
    if (script.includes("'/api/v1/solicitacoes?sort=")) {
      this.listCalls += 1
      if (this.listCalls === 1) {
        return {
          stage: 'listar',
          status: 200,
          itens: [{ id: 10, nomeArquivo: 'antigo.xlsx', status: 'Concluído' }],
        }
      }
      return {
        stage: 'listar',
        status: 200,
        itens: [
          {
            id: 11,
            nomeArquivo: 'Informações Fiscais - NF-e - Emissor - Detalhamento.xlsx',
            status: 'Concluído',
          },
          { id: 10, nomeArquivo: 'antigo.xlsx', status: 'Concluído' },
        ],
      }
    }
    if (script.includes("'/download'")) {
      return { stage: 'baixar', status: 200, base64: XLSX.toString('base64') }
    }
    return {}
  }
}

function setup(
  overrides: { status?: 'authenticated' | 'manual'; certificateId?: string | null } = {},
) {
  const sessions = new FakeSessions()
  if (overrides.status) sessions.status = overrides.status
  const fonte = createSigaSessaoFonte({
    sessions,
    resolveCertificateId: () =>
      overrides.certificateId === undefined ? 'cert-1' : overrides.certificateId,
    sleep: async () => {},
    authPollMs: 1,
    downloadPollMs: 1,
    authTimeoutMs: 50,
    downloadTimeoutMs: 50,
  })
  return { sessions, fonte }
}

describe('SigaXlsxFonte por sessão invisível', () => {
  it('abre sessão background, solicita, aguarda e baixa o XLSX, fechando a sessão', async () => {
    const { sessions, fonte } = setup()
    const arquivos = await fonte.obter({
      companyId: 'c1',
      cnpj: CNPJ,
      modelo: '55',
      periodoIni: '2026-12',
    })
    expect(arquivos).toHaveLength(1)
    expect(arquivos[0]?.bytes.equals(XLSX)).toBe(true)
    expect(arquivos[0]?.nomeArquivo).toContain('Detalhamento')
    expect(sessions.abertas[0]).toMatchObject({
      clientId: 'c1',
      certificateId: 'cert-1',
      authMethod: 'certificate',
      background: true,
      forceNew: true,
    })
    expect(sessions.fechadas).toEqual(['sessao-1'])
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain('/documentos-fiscais/')
    expect(solicitar).toContain('"nf-e"')
    expect(solicitar).toContain('formato-arquivo')
    expect(solicitar).toContain('EMITENTE')
  })

  it('usa o slug nfc-e para o modelo 65', async () => {
    const { sessions, fonte } = setup()
    await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '65', periodoIni: '2026-12' })
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain('"nfc-e"')
  })

  it('sem certificado vinculado falha fechado sem abrir sessão', async () => {
    const { sessions, fonte } = setup({ certificateId: null })
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-certificado-ausente',
    })
    expect(sessions.abertas).toHaveLength(0)
  })

  it('sessão que pede ação humana vira erro e a sessão é fechada', async () => {
    const { sessions, fonte } = setup({ status: 'manual' })
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-sessao-nao-autenticada',
    })
    expect(sessions.fechadas).toEqual(['sessao-1'])
    expect(sessions.scripts).toHaveLength(0)
  })
})
