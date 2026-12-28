import { describe, expect, it } from 'vitest'
import {
  casarSolicitacao,
  classificarFalhaSiga,
  createSigaSessaoFonte,
  mascararSegredos,
  SigaNaoContribuinteError,
  SigaSessaoError,
} from '../../electron/main/dfe/dfe-siga-sessao-fonte'

const CNPJ = '54509552000159'
const XLSX = Buffer.from('conteudo-xlsx-sintetico')

class FakeSessions {
  abertas: Array<Record<string, unknown>> = []
  fechadas: string[] = []
  status: 'authenticated' | 'manual' = 'authenticated'
  navCalls = 0
  listCalls = 0
  scripts: string[] = []
  authorization: string | null = 'Bearer token-fake'
  postOk: boolean
  postBlob: boolean
  perceptionThrowsOnce: boolean
  perceptionCalls = 0
  itensPagina: Array<Record<string, unknown>>
  itensOk: boolean
  postStatus409: boolean
  /** Simula o backend recusando o formato XML (força o fallback XLSX). */
  xmlPostRejected: boolean
  ultimoPeriodo: string | null = null
  ultimoModelo: string | null = null
  statusPorChamada: Array<'authenticated' | 'manual'>
  /** Só existe quando o teste quer simular o reinício duro da partição. */
  limparArmazenamento?: (id: string) => Promise<void>
  limpezas: string[] = []
  /** Expiração informada do Bearer; null = desconhecida. */
  authorizationExp: number | null = null
  /** Primeira chamada de POST responde 401 (simula 401 atrasado). */
  post401UmaVez: boolean
  /** Página devolvida pela percepção do driver (mudável por teste). */
  paginaPercepcao: Record<string, unknown> = {
    host: 'siga.sefaz.ce.gov.br',
    path: `/ui/contribuinte/${CNPJ}/downloads-assincronos`,
    botoesCertificado: false,
    dialogs: [],
    contribuintes: [],
    textos: [],
    menus: [],
    carregando: false,
  }

  constructor(
    opts: {
      postOk?: boolean
      postBlob?: boolean
      postStatus409?: boolean
      perceptionThrowsOnce?: boolean
      itensPagina?: Array<Record<string, unknown>>
      itensOk?: boolean
      xmlPostRejected?: boolean
      statusPorChamada?: Array<'authenticated' | 'manual'>
      post401UmaVez?: boolean
    } = {},
  ) {
    this.postOk = opts.postOk ?? true
    this.postBlob = opts.postBlob ?? false
    this.postStatus409 = opts.postStatus409 ?? false
    this.perceptionThrowsOnce = opts.perceptionThrowsOnce ?? false
    this.itensPagina = opts.itensPagina ?? []
    this.itensOk = opts.itensOk ?? false
    this.xmlPostRejected = opts.xmlPostRejected ?? false
    this.statusPorChamada = [...(opts.statusPorChamada ?? [])]
    this.post401UmaVez = opts.post401UmaVez ?? false
  }

  async open(request: Record<string, unknown>) {
    this.abertas.push(request)
    return { sessionId: 'sessao-1', reused: false }
  }
  list() {
    const proximo = this.statusPorChamada.shift()
    return [{ id: 'sessao-1', status: proximo ?? this.status }]
  }
  close(id: string) {
    this.fechadas.push(id)
  }
  authorizationFor(_id: string): string | null {
    return this.authorization
  }
  authorizationExpiraEm(_id: string): number | null {
    return this.authorizationExp
  }
  async executeInSession(_id: string, script: string): Promise<unknown> {
    this.scripts.push(script)
    if (script.includes('Boolean(window.__pvSigaToken)')) return false
    if (script.includes('temCallback')) {
      // Percepção da camada adaptativa: por padrão já estamos em Downloads.
      this.perceptionCalls += 1
      if (this.perceptionThrowsOnce && this.perceptionCalls === 1) {
        throw new Error('Execution context was destroyed durante a navegacao')
      }
      return this.paginaPercepcao
    }
    if (script.includes('location.assign')) {
      this.navCalls += 1
      return { stage: 'navegando' }
    }
    if (script.includes("method: 'POST'")) {
      if (this.post401UmaVez) {
        this.post401UmaVez = false
        return {
          stage: 'solicitar',
          status: 401,
          ok: false,
          comAuth: true,
          wwwAuth: null,
          body: '',
        }
      }
      const periodo = script.match(/dat-referencia[^\d]{0,10}(\d{4}-\d{2})/)
      if (periodo) this.ultimoPeriodo = periodo[1]!
      const modelo = script.match(/documentos-fiscais\/'?\s*\+\s*"([^"]+)"/)
      if (modelo) this.ultimoModelo = modelo[1]!
      if (this.xmlPostRejected && script.includes('"XML"')) {
        return { stage: 'solicitar', status: 400, ok: false, body: 'formato invalido' }
      }
      if (this.postStatus409) {
        return {
          stage: 'solicitar',
          status: 409,
          ok: false,
          body: '{"data":{"message":"Request already exists"},"version":"v1"}',
        }
      }
      return this.postBlob
        ? {
            stage: 'solicitar',
            status: 200,
            ok: true,
            comAuth: true,
            arquivoBase64: XLSX.toString('base64'),
            contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          }
        : { stage: 'solicitar', status: this.postOk ? 200 : 400, ok: this.postOk, body: '' }
    }
    if (script.includes("params.set('size'")) {
      if (!this.itensOk) return { stage: 'itens', status: 400, ok: false, corpo: null }
      return {
        stage: 'itens',
        status: 200,
        ok: true,
        corpo: { data: { content: this.itensPagina } },
      }
    }
    if (script.includes("'/api/v1/solicitacoes?sort=")) {
      this.listCalls += 1
      if (this.listCalls === 1) {
        return {
          stage: 'listar',
          status: 200,
          ok: true,
          itens: [
            {
              id: 10,
              nomeArquivo: 'antigo.xlsx',
              status: 'Concluído',
              cnpj: CNPJ,
              descricao: 'NF-e - antigo',
              filtro: { 'dat-referencia': '1999-01' },
            },
          ],
        }
      }
      const modeloArquivo = this.ultimoModelo === 'nfc-e' ? 'NFC-e' : 'NF-e'
      return {
        stage: 'listar',
        status: 200,
        ok: true,
        itens: [
          {
            id: 11,
            nomeArquivo: `Informações Fiscais - ${modeloArquivo} - Emissor - Detalhamento.xlsx`,
            status: 'Concluído',
            cnpj: CNPJ,
            descricao: `Informações Fiscais - ${modeloArquivo} - Emissor - Detalhamento`,
            filtro: { 'dat-referencia': this.ultimoPeriodo ?? '2026-05' },
          },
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
  overrides: {
    status?: 'authenticated' | 'manual'
    certificateId?: string | null
    postOk?: boolean
    postBlob?: boolean
    postStatus409?: boolean
    perceptionThrowsOnce?: boolean
    itensPagina?: Array<Record<string, unknown>>
    itensOk?: boolean
    xmlPostRejected?: boolean
    statusPorChamada?: Array<'authenticated' | 'manual'>
    now?: Date
    tokenWaitMs?: number
    tokenWaitAfterResetMs?: number
    post401UmaVez?: boolean
  } = {},
) {
  const sessions = new FakeSessions(overrides)
  if (overrides.status) sessions.status = overrides.status
  const fonte = createSigaSessaoFonte({
    sessions,
    resolveCertificateId: () =>
      overrides.certificateId === undefined ? 'cert-1' : overrides.certificateId,
    now: () => overrides.now ?? new Date(2026, 4, 10),
    sleep: async () => {},
    authPollMs: 1,
    downloadPollMs: 1,
    authTimeoutMs: 50,
    downloadTimeoutMs: 50,
    tokenWaitMs: overrides.tokenWaitMs ?? 5,
    tokenWaitAfterResetMs: overrides.tokenWaitAfterResetMs ?? 5,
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
      captureAuthorization: true,
      injectScripts: [expect.stringContaining('__pvSigaTokenHook')],
    })
    expect(sessions.fechadas).toEqual(['sessao-1'])
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain('/documentos-fiscais/')
    expect(solicitar).toContain('"nf-e"')
    expect(solicitar).toContain('formato-arquivo')
    expect(solicitar).toContain('SAIDA')
    expect(solicitar).toContain('Authorization')
    // O token vem do main no momento da chamada (não depende de global da página).
    expect(solicitar).toContain('Bearer token-fake')
    // Path da API usa 14 dígitos: CNPJ pontuado quebra a rota (404).
    expect(solicitar).toContain(CNPJ)
    expect(solicitar).not.toContain('54.509.552/0001-59')
  })

  it('usa o slug nfc-e para o modelo 65', async () => {
    const { sessions, fonte } = setup()
    await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '65', periodoIni: '2026-12' })
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain('"nfc-e"')
  })

  it('formato XML: pula a listagem por documento e pede a exportação fiscal', async () => {
    const { sessions, fonte } = setup()
    const arquivos = await fonte.obter({
      companyId: 'c1',
      cnpj: CNPJ,
      modelo: '55',
      periodoIni: '2026-12',
      formatoArquivo: 'XML',
    })
    expect(arquivos).toHaveLength(1)
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain(`params.set('formato-arquivo', "XML")`)
    // Não gastou a listagem por documento (params.set('size').
    expect(sessions.scripts.some((s) => s.includes("params.set('size'"))).toBe(false)
  })

  it('XML recusado pelo backend cai para XLSX no mesmo mês', async () => {
    const { sessions, fonte } = setup({ xmlPostRejected: true })
    const arquivos = await fonte.obter({
      companyId: 'c1',
      cnpj: CNPJ,
      modelo: '55',
      periodoIni: '2026-12',
      formatoArquivo: 'XML',
    })
    expect(arquivos[0]?.bytes.equals(XLSX)).toBe(true)
    const posts = sessions.scripts.filter((s) => s.includes("method: 'POST'"))
    expect(posts.some((s) => s.includes('"XML"'))).toBe(true)
    expect(posts.some((s) => s.includes('"XLSX"'))).toBe(true)
  })

  it('nunca reutiliza exportação de ENTRADA numa coleta de SAÍDA (e vice-versa)', () => {
    const item = {
      id: 1,
      nomeArquivo: 'x.xlsx',
      status: 'Concluído',
      cnpj: CNPJ,
      descricao: 'NF-e',
      filtro: { 'dat-referencia': '2026-12', 'tipo-operacao': 'ENTRADA' },
    }
    expect(
      casarSolicitacao(item, {
        cnpj: CNPJ,
        periodo: '2026-12',
        modeloSlug: 'nf-e',
        tipoOperacao: 'SAIDA',
      }),
    ).toBe(false)
    expect(
      casarSolicitacao(item, {
        cnpj: CNPJ,
        periodo: '2026-12',
        modeloSlug: 'nf-e',
        tipoOperacao: 'ENTRADA',
      }),
    ).toBe(true)
    // Item legado sem direção só serve para SAÍDA.
    const legado = { ...item, filtro: { 'dat-referencia': '2026-12' } }
    expect(
      casarSolicitacao(legado, {
        cnpj: CNPJ,
        periodo: '2026-12',
        modeloSlug: 'nf-e',
        tipoOperacao: 'SAIDA',
      }),
    ).toBe(true)
    expect(
      casarSolicitacao(legado, {
        cnpj: CNPJ,
        periodo: '2026-12',
        modeloSlug: 'nf-e',
        tipoOperacao: 'ENTRADA',
      }),
    ).toBe(false)
  })

  it('sem certificado vinculado falha fechado sem abrir sessão', async () => {
    const { sessions, fonte } = setup({ certificateId: null })
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-certificado-ausente',
    })
    expect(sessions.abertas).toHaveLength(0)
  })

  it('sessão que pede ação humana vira erro após uma reabertura e as sessões são fechadas', async () => {
    const { sessions, fonte } = setup({ status: 'manual' })
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-sessao-nao-autenticada',
    })
    // Auto-recuperação limitada: a sessão é reaberta uma vez e sempre fechada.
    expect(sessions.fechadas).toEqual(['sessao-1', 'sessao-1'])
    expect(
      sessions.scripts.some((s) => s.includes('location.assign') || s.includes("method: 'POST'")),
    ).toBe(false)
  })

  it('sessão manual em worker se recupera sozinha: limpa a partição e reautentica', async () => {
    const { sessions, fonte } = setup({ statusPorChamada: ['manual', 'authenticated'] })
    sessions.limparArmazenamento = async (id: string) => {
      sessions.limpezas.push(id)
    }
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    // Reiniciou a partição em vez de desistir e reabrir às cegas.
    expect(sessions.limpezas).toEqual(['sessao-1'])
    expect(sessions.abertas).toHaveLength(1)
  })

  it('sem Bearer após reiniciar a partição falha como sessão, nunca gasta chamada na API', async () => {
    const { sessions, fonte } = setup({})
    sessions.authorization = null
    sessions.limparArmazenamento = async (id: string) => {
      sessions.limpezas.push(id)
    }
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-sessao-sem-token',
    })
    expect(sessions.scripts.some((s) => s.includes("method: 'POST'"))).toBe(false)
  })

  it('401 atrasado com token já renovado não recarrega a página de novo', async () => {
    const { sessions, fonte } = setup({ post401UmaVez: true })
    // Token com folga: outra lane já renovou quando o 401 chega.
    sessions.authorizationExp = Date.now() + 10 * 60_000
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(sessions.scripts.filter((s) => s.includes('location.reload'))).toHaveLength(0)
  })

  it('sem período usa o mês corrente no dat-referencia da exportação', async () => {
    const { sessions, fonte } = setup({ now: new Date(2026, 4, 10) })
    await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    const solicitar = sessions.scripts.find((s) => s.includes("method: 'POST'"))
    expect(solicitar).toContain('dat-referencia')
    expect(solicitar).toContain('"2026-05"')
  })

  it('percepção que falha uma vez não aborta: re-percebe e segue', async () => {
    const { sessions, fonte } = setup({ perceptionThrowsOnce: true })
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(sessions.perceptionCalls).toBeGreaterThan(1)
  })

  it('exportação síncrona (POST devolve o arquivo) é usada direto, sem fila', async () => {
    const { fonte } = setup({ postBlob: true })
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(arquivos[0]?.bytes.equals(XLSX)).toBe(true)
  })

  it('409 "Request already exists" reaproveita a solicitação da fila', async () => {
    const { fonte } = setup({ postStatus409: true })
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(arquivos[0]?.bytes.equals(XLSX)).toBe(true)
  })

  it('mascara tokens mas preserva a classificação do Bearer', () => {
    expect(mascararSegredos('Bearer ausente')).toBe('Bearer ausente')
    expect(mascararSegredos('Bearer recusado')).toBe('Bearer recusado')
    expect(mascararSegredos('Bearer eyJhbGciOi.abc.def')).toBe('Bearer [REDACTED]')
    expect(mascararSegredos('Bearer abcdefghijklmnopqrstuvwx')).toBe('Bearer [REDACTED]')
    expect(mascararSegredos('token=abc123&x=1')).toContain('token=[REDACTED]')
    expect(mascararSegredos('Cookie: a=b; c=d')).toContain('[REDACTED]')
  })

  it('casa a solicitação real por raiz-8, período e modelo', () => {
    const item = {
      id: '3242712b-8963-4fa7-95ee-d4a3e041264d',
      nomeArquivo: '',
      status: 'SOLICITADO',
      cnpj: '41984763000100',
      descricao: 'AurumBit - coleta automatica de saida NF-e 2026-12',
      filtro: { 'dat-referencia': '2026-12-01' },
      expiracao: '2026-12-20',
    }
    expect(
      casarSolicitacao(item, {
        cnpj: '41984763000199',
        periodo: '2026-12',
        modeloSlug: 'nf-e',
      }),
    ).toBe(true)
    expect(
      casarSolicitacao(item, {
        cnpj: '41984763000199',
        periodo: '2026-11',
        modeloSlug: 'nf-e',
      }),
    ).toBe(false)
    expect(
      casarSolicitacao(item, {
        cnpj: '41984763000199',
        periodo: '2026-12',
        modeloSlug: 'nfc-e',
      }),
    ).toBe(false)
  })

  it('erro transitório de autenticação reabre a sessão uma vez e conclui', async () => {
    const { sessions, fonte } = setup({ statusPorChamada: ['manual', 'authenticated'] })
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(sessions.abertas).toHaveLength(2)
  })

  it('listagem por documento responde: é a fonte primária, sem exportar', async () => {
    const { sessions, fonte } = setup({
      itensOk: true,
      itensPagina: [{ chaveAcesso: '35261254509552000159550010000000011100000010' }],
    })
    const arquivos = await fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })
    expect(arquivos).toHaveLength(1)
    expect(arquivos[0]?.itens).toEqual([
      { chaveAcesso: '35261254509552000159550010000000011100000010' },
    ])
    // Não abre solicitação assíncrona quando a listagem já respondeu.
    expect(sessions.scripts.some((s) => s.includes("method: 'POST'"))).toBe(false)
  })

  it('listagem e exportação falham: o erro compõe as duas causas', async () => {
    const { fonte } = setup({ postOk: false })
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-exportacao-e-itens-falharam',
      message: expect.stringContaining('Listagem por documento: HTTP 400'),
    })
  })

  it('portal DTE fora do SIGA falha com motivo e ultimoEstado na mensagem (sem query)', async () => {
    const { sessions, fonte } = setup()
    sessions.paginaPercepcao = {
      host: 'portal-dte.sefaz.ce.gov.br',
      path: '/?token=segredo#x',
      dialogs: [],
      contribuintes: [],
      textos: [],
      menus: [],
      carregando: false,
    }
    const erro = await fonte
      .obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55', periodoIni: '2026-12' })
      .catch((e: unknown) => e)
    expect(erro).toBeInstanceOf(SigaSessaoError)
    const falha = erro as SigaSessaoError
    expect(falha.code).toBe('siga-contribuinte-nao-abriu')
    expect(falha.message).toContain('portal-nao-siga')
    expect(falha.message).toContain('dte-portal:desistir')
    expect(falha.message).toContain(
      'ultimoEstado={"host":"portal-dte.sefaz.ce.gov.br","path":"/","carregando":false,"contribuintes":0}',
    )
    expect(falha.message).not.toContain('segredo')
    // Nunca executou ação no portal errado; as sessões abertas foram fechadas.
    expect(sessions.scripts.some((s) => s.includes('location.assign'))).toBe(false)
    expect(sessions.fechadas.length).toBeGreaterThan(0)
  })

  it('orçamento de reinício esgotado falha como sessão retentável, sem laço de login', async () => {
    const { sessions, fonte } = setup({ status: 'manual' })
    let tentativas = 0
    sessions.limparArmazenamento = async () => {
      tentativas += 1
      throw new Error('Orçamento de reinício automático da partição esgotado')
    }
    await expect(fonte.obter({ companyId: 'c1', cnpj: CNPJ, modelo: '55' })).rejects.toMatchObject({
      code: 'siga-sessao-nao-autenticada',
    })
    // Uma tentativa por sessão reaberta (no máximo 2), sem laço de login.
    expect(tentativas).toBe(2)
    expect(sessions.abertas).toHaveLength(2)
  })
})

describe('classificação estável de falhas SIGA', () => {
  it('código explícito vence o texto genérico de sessão', () => {
    expect(
      classificarFalhaSiga(
        new SigaSessaoError(
          'siga-sessao-nao-autenticada',
          'Sessão SIGA terminou em "manual" (certificado, captcha ou desafio do portal).',
        ),
      ),
    ).toBe('SESSAO')
    expect(
      classificarFalhaSiga(new SigaSessaoError('siga-certificado-ausente', 'certificado')),
    ).toBe('CERTIFICADO')
    expect(classificarFalhaSiga(new SigaNaoContribuinteError())).toBe('CONTRATO')
  })

  it('separa contrato, captcha, throttle e transitório por código/texto', () => {
    expect(classificarFalhaSiga(new Error('planilha XLSX com layout inesperado'))).toBe('CONTRATO')
    expect(classificarFalhaSiga(new Error('captcha exigido pelo portal'))).toBe('CAPTCHA')
    expect(classificarFalhaSiga(new Error('HTTP 429 consumo indevido'))).toBe('THROTTLE')
    expect(classificarFalhaSiga(new Error('HTTP 503 temporário'))).toBe('TRANSIENTE')
    expect(
      classificarFalhaSiga(
        new SigaSessaoError('siga-solicitacao-falhou', 'A solicitação terminou em "erro".'),
      ),
    ).toBe('TRANSIENTE')
  })

  it('HTTP explícito na mensagem de código transitório vence a classe padrão', () => {
    expect(
      classificarFalhaSiga(
        new SigaSessaoError('siga-solicitacao-falhou', 'HTTP 401 Bearer ausente'),
      ),
    ).toBe('SESSAO')
    expect(classificarFalhaSiga(new SigaSessaoError('siga-solicitacao-falhou', 'HTTP 429'))).toBe(
      'THROTTLE',
    )
  })
})
