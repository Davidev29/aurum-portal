import { describe, expect, it, vi } from 'vitest'
import {
  chaveNFeDvValida,
  criarGuardiaoIntegridade,
  type GuardiaoDeps,
} from '../../electron/main/dfe/orquestrador/especialistas/guardiao-integridade'
import type {
  ContextoAcao,
  Desfecho,
  FatosDoCaso,
} from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = new Date('2026-12-19T12:00:00.000Z')
// Chave NF-e com DV módulo-11 válido (44º dígito = 6).
const CHAVE = '35261112345678000199550030000012341000012346'
const XML =
  '<nfeProc><NFe><infNFe Id="NFe35261112345678000199550030000012341000012346">x</infNFe></NFe></nfeProc>'

function fatos(sobre: Partial<FatosDoCaso> = {}): FatosDoCaso {
  return {
    caso: {
      id: 'caso-1',
      tipo: 'chave',
      companyId: 'empresa-1',
      ambiente: 'producao',
      chaveAcesso: CHAVE,
      modelo: '55',
      competencia: null,
      direcao: 'SAIDA',
      estado: 'em_coleta',
      tentativas: 0,
      versao: 1,
    },
    agoraMs: AGORA.getTime(),
    documento: { status: 'COMPLETO', xmlPath: '/acervo/nota.xml', xmlHash: 'hash-ok' },
    filaChave: null,
    competencia: null,
    statusCheck: null,
    ultimaFalha: null,
    janela: { bloqueadoAte: null, cotaRestante: null },
    leaseLivre: true,
    censoAberto: 0,
    cnpjConsulta: '12345678000199',
    ipPortal: null,
    certificadoId: null,
    ...sobre,
  }
}

function contexto(): ContextoAcao {
  return {
    agora: AGORA,
    prazoMs: 60_000,
    sinalAborto: new AbortController().signal,
    lease: { token: 1, certificadoId: 'cert-1', dono: 'teste' },
  }
}

function depsCompletas(over: Partial<GuardiaoDeps> = {}): GuardiaoDeps {
  return {
    existeArquivo: () => true,
    lerArquivo: () => XML,
    hashArquivo: () => 'hash-ok',
    validarSeguranca: () => ({ ok: true }),
    chaveValida: chaveNFeDvValida,
    emitentePertence: () => true,
    verificarAssinatura: () => ({ ok: true, signerCnpj: '12345678000199' }),
    ...over,
  }
}

async function agir(deps: GuardiaoDeps, f: FatosDoCaso = fatos()): Promise<Desfecho> {
  return criarGuardiaoIntegridade(deps).agir(f, contexto())
}

describe('guardião de integridade', () => {
  it('DV módulo-11: aceita chave válida e recusa dígito trocado', () => {
    expect(chaveNFeDvValida(CHAVE)).toBe(true)
    expect(chaveNFeDvValida(`${CHAVE.slice(0, 43)}0`)).toBe(false)
    expect(chaveNFeDvValida('123')).toBe(false)
  })

  it('só pode agir quando há XML projetado', () => {
    const esp = criarGuardiaoIntegridade(depsCompletas())
    expect(esp.podeAgir(fatos())).toBe(true)
    expect(esp.podeAgir(fatos({ documento: null }))).toBe(false)
    expect(esp.podeAgir(fatos({ documento: { status: 'COLETANDO', xmlPath: null } }))).toBe(false)
  })

  it('sem dependências de conteúdo mantém a checagem rasa de existência', async () => {
    const existeArquivo = vi.fn(() => true)
    expect(await agir({ existeArquivo })).toMatchObject({ tipo: 'progresso' })
    expect(existeArquivo).toHaveBeenCalledWith('/acervo/nota.xml')
  })

  it('com integridade provada delega a prova final ao verificador', async () => {
    await expect(agir(depsCompletas())).resolves.toEqual({
      tipo: 'delegar',
      para: 'verificador',
      motivo: 'integridade-ok',
    })
  })

  it('hash do arquivo divergente ou ausente falha fechado', async () => {
    await expect(agir(depsCompletas({ hashArquivo: () => 'outro-hash' }))).resolves.toEqual({
      tipo: 'falha',
      classe: 'PERMANENTE',
      erro: 'hash-divergente',
    })
    await expect(
      agir(
        depsCompletas({
          lerArquivo: () => XML,
        }),
        fatos({ documento: { status: 'COMPLETO', xmlPath: '/acervo/nota.xml', xmlHash: null } }),
      ),
    ).resolves.toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'hash-ausente' })
    await expect(agir(depsCompletas({ hashArquivo: () => null }))).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'hash-indisponivel',
    })
  })

  it('XML inseguro (DOCTYPE/ENTITY) estaciona sem parsear', async () => {
    const validarSeguranca = vi.fn(() => ({ ok: false, reason: 'doctype' as const }))
    await expect(agir(depsCompletas({ validarSeguranca }))).resolves.toEqual({
      tipo: 'estacionar',
      motivo: 'xml-inseguro:doctype',
      recheckEm: '2026-12-20T12:00:00.000Z',
    })
  })

  it('chave com DV inválido é falha permanente antes de qualquer assinatura', async () => {
    const verificarAssinatura = vi.fn(() => ({ ok: true }))
    await expect(
      agir(
        depsCompletas({ verificarAssinatura }),
        fatos({ caso: { ...fatos().caso, chaveAcesso: `${CHAVE.slice(0, 43)}0` } }),
      ),
    ).resolves.toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'chave-invalida' })
    expect(verificarAssinatura).not.toHaveBeenCalled()
  })

  it('emitente da chave fora da empresa falha por posse', async () => {
    await expect(agir(depsCompletas({ emitentePertence: () => false }))).resolves.toEqual({
      tipo: 'falha',
      classe: 'PERMANENTE',
      erro: 'emitente-divergente',
    })
  })

  it('assinante do certificado fora da empresa falha por posse', async () => {
    await expect(
      agir(
        depsCompletas({
          emitentePertence: (_companyId, cnpj) => cnpj !== '99999999000199',
          verificarAssinatura: () => ({ ok: true, signerCnpj: '99999999000199' }),
        }),
      ),
    ).resolves.toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'assinante-divergente' })
  })

  it('XMLDSig inválida é falha permanente com o motivo', async () => {
    await expect(
      agir(
        depsCompletas({ verificarAssinatura: () => ({ ok: false, reason: 'digest_divergente' }) }),
      ),
    ).resolves.toEqual({ tipo: 'falha', classe: 'PERMANENTE', erro: 'xmlsig:digest_divergente' })
  })

  it('arquivo ausente delega à aquisição; XML ilegível vira falha desconhecida', async () => {
    await expect(agir(depsCompletas({ existeArquivo: () => false }))).resolves.toEqual({
      tipo: 'delegar',
      para: 'aquisicao-xml',
      motivo: 'xml-fora-do-disco',
    })
    await expect(agir(depsCompletas({ lerArquivo: () => null }))).resolves.toEqual({
      tipo: 'falha',
      classe: 'DESCONHECIDO',
      erro: 'xml-ilegivel',
    })
  })

  it('não lança quando uma dependência lança', async () => {
    await expect(
      agir(
        depsCompletas({
          hashArquivo: () => {
            throw new Error('disco offline')
          },
        }),
      ),
    ).resolves.toEqual({ tipo: 'falha', classe: 'DESCONHECIDO', erro: 'disco offline' })
  })
})
