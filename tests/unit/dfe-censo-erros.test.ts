import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { get, triar } from '../../electron/main/dfe/repositories/dfe-erro-censo'
import {
  censoAbertoParaCaso,
  normalizarFingerprint,
  registrarDesconhecido,
} from '../../electron/main/dfe/orquestrador/censo-erros'
import {
  CAMPOS_SENSIVEIS,
  sanitizarDetalhe,
  sanitizarTexto,
} from '../../electron/main/dfe/orquestrador/sanitizar'

const UUID_A = '550e8400-e29b-41d4-a716-446655440000'
const UUID_B = '6ba7b810-9dad-11d1-80b4-00c04fd430c8'
const CHAVE_A = '1234567890'.repeat(4) + '1234'
const CHAVE_B = '9876543210'.repeat(4) + '4321'
const CNPJ_A = '12345678000190'
const CPF_A = '12345678901'

describe('fingerprint do censo de erros', () => {
  it('normaliza id, tempo, chave e CNPJ antes do hash', () => {
    const base = {
      lane: 'consulta-dfe',
      endpoint: 'https://consulta.example/dfe?nsu=1',
      httpStatus: 500,
      cstat: null,
    }
    const a = normalizarFingerprint({
      ...base,
      corpo: `Falha ${UUID_A} em 2026-01-01T10:00:00Z chave ${CHAVE_A} CNPJ 12.345.678/0001-90`,
    })
    const b = normalizarFingerprint({
      ...base,
      endpoint: 'https://consulta.example/dfe?nsu=999',
      corpo: `Falha ${UUID_B} em 2026-02-03T11:22:33Z chave ${CHAVE_B} CNPJ 98.765.432/0001-10`,
    })

    expect(a.fingerprint).toBe(b.fingerprint)
    expect(a.fingerprint).toMatch(/^[0-9a-f]{16}$/)
    expect(a.campos.hashCorpo).toBe(b.campos.hashCorpo)
    expect(a.campos.endpoint).toBe('https://consulta.example/dfe')
  })

  it('lane diferente separa fingerprints', () => {
    const corpo = 'erro sem detalhe util'
    const coleta = normalizarFingerprint({ lane: 'coleta', corpo })
    const consulta = normalizarFingerprint({ lane: 'consulta-dfe', corpo })
    expect(coleta.fingerprint).not.toBe(consulta.fingerprint)
  })

  it('registro agrupa ocorrências e move ultimaEm', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const primeiro = registrarDesconhecido(db, {
        lane: 'coleta',
        endpoint: 'https://consulta.example/coleta',
        corpo: `falha ${UUID_A}`,
        classe: 'DESCONHECIDO',
        exemplo: 'falha',
        agoraIso: '2026-01-01T00:00:00.000Z',
      })
      const segundo = registrarDesconhecido(db, {
        lane: 'coleta',
        endpoint: 'https://consulta.example/coleta?ts=1',
        corpo: `falha ${UUID_B}`,
        classe: 'DESCONHECIDO',
        exemplo: 'falha',
        agoraIso: '2026-01-02T00:00:00.000Z',
      })

      expect(segundo).toBe(primeiro)
      const linha = get(db, primeiro)
      expect(linha?.ocorrencias).toBe(2)
      expect(linha?.primeiraEm).toBe('2026-01-01T00:00:00.000Z')
      expect(linha?.ultimaEm).toBe('2026-01-02T00:00:00.000Z')
    } finally {
      close()
    }
  })

  it('censo aberto enquanto o status é novo', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const fingerprint = registrarDesconhecido(db, {
        lane: 'consulta',
        classe: 'DESCONHECIDO',
        agoraIso: '2026-01-01T00:00:00.000Z',
      })
      expect(censoAbertoParaCaso(db, fingerprint)).toBe(true)
      expect(
        triar(db, {
          fingerprint,
          status: 'triado',
          agoraIso: '2026-01-03T00:00:00.000Z',
        }),
      ).toBe(true)
      expect(censoAbertoParaCaso(db, fingerprint)).toBe(false)
      expect(censoAbertoParaCaso(db, 'fingerprint-inexistente')).toBe(false)
    } finally {
      close()
    }
  })
})

describe('sanitização de erro do orquestrador', () => {
  it('lista canônica cobre credenciais, sessão e chave privada', () => {
    expect(CAMPOS_SENSIVEIS).toContain('authorization')
    expect(CAMPOS_SENSIVEIS).toContain('x-xsrf-token')
    expect(CAMPOS_SENSIVEIS).toContain('chave_privada')
    expect(CAMPOS_SENSIVEIS).toContain('jsessionid')
  })

  it('remove Bearer, cookie, senha, PFX, chave, CNPJ e CPF do texto', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.segredo.assinatura'
    const blob = 'MIIK'.repeat(40)
    const sujo = [
      `Authorization: Bearer ${token}`,
      'Cookie: sessionid=abc123; outro=xyz',
      'senha=SuperSecreta123',
      `-----BEGIN PKCS12-----${blob}-----END PKCS12-----`,
      `sessao em persist:empresa-1/cookies`,
      `chave ${CHAVE_A}`,
      `CNPJ ${CNPJ_A}`,
      `CPF ${CPF_A}`,
    ].join('\n')

    const limpo = sanitizarTexto(sujo)
    expect(limpo).not.toContain(token)
    expect(limpo).not.toContain('abc123')
    expect(limpo).not.toContain('SuperSecreta123')
    expect(limpo).not.toContain(blob)
    expect(limpo).not.toContain('persist:empresa-1')
    expect(limpo).not.toContain(CHAVE_A)
    expect(limpo).not.toContain(CNPJ_A)
    expect(limpo).not.toContain(CPF_A)
    expect(limpo).toContain('123456****901234')
    expect(limpo).toContain('12****90')
    expect(limpo).toContain('12****01')
  })

  it('limita o tamanho com reticências', () => {
    const longo = 'palavra '.repeat(200)
    const limpo = sanitizarTexto(longo)
    expect(limpo.length).toBe(500)
    expect(limpo.endsWith('…')).toBe(true)
    expect(sanitizarTexto('abc', 2)).toBe('a…')
    expect(sanitizarTexto('abc', 0)).toBe('')
  })

  it('mascara campos sensíveis e documentos em objeto aninhado', () => {
    const detalhe = sanitizarDetalhe({
      endpoint: 'https://portal.example/consulta',
      id: UUID_A,
      headers: {
        Authorization: 'Bearer segredo-do-portal',
        'Set-Cookie': 'sessionid=abc; Path=/',
        'X-XSRF-TOKEN': 'xsrf-secreto',
      },
      corpo: {
        senha: 'SenhaDoUsuario',
        chavePrivada: 'conteudo-pfx',
        cnpj: CNPJ_A,
        cpf: '123.456.789-01',
        chave: CHAVE_A,
      },
    })
    const serializado = JSON.stringify(detalhe)

    expect(serializado).not.toContain('segredo-do-portal')
    expect(serializado).not.toContain('sessionid=abc')
    expect(serializado).not.toContain('xsrf-secreto')
    expect(serializado).not.toContain('SenhaDoUsuario')
    expect(serializado).not.toContain('conteudo-pfx')
    expect(serializado).not.toContain(CNPJ_A)
    expect(serializado).not.toContain('123.456.789-01')
    expect(serializado).not.toContain(CHAVE_A)
    // Id não é segredo: UUID continua visível para diagnóstico.
    expect(serializado).toContain(UUID_A)
    expect(serializado).toContain('12****90')
  })

  it('nunca lança com circular, profundidade absurda ou tipos exóticos', () => {
    const circular: Record<string, unknown> = { nome: 'raiz' }
    circular.eu = circular
    circular.lista = [circular]

    let profundo: Record<string, unknown> = { fim: true }
    for (let i = 0; i < 50; i++) profundo = { nivel: i, filho: profundo }

    expect(() => sanitizarDetalhe(circular)).not.toThrow()
    expect(JSON.stringify(sanitizarDetalhe(circular))).toContain('[circular]')
    expect(JSON.stringify(sanitizarDetalhe(profundo))).toContain('[profundidade-maxima]')
    expect(sanitizarDetalhe(Symbol('x'))).toBe('[symbol]')
    expect(sanitizarDetalhe(10n)).toBe('10')
    expect(sanitizarDetalhe(new Date('invalida'))).toBe('[data-invalida]')
  })

  it('exemplo persistido sai sanitizado', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const fingerprint = registrarDesconhecido(db, {
        lane: 'consulta-dfe',
        classe: 'DESCONHECIDO',
        exemplo: `chave ${CHAVE_A} CNPJ ${CNPJ_A} CPF ${CPF_A} Authorization: Bearer token-secreto`,
        agoraIso: '2026-01-01T00:00:00.000Z',
      })
      const linha = get(db, fingerprint)

      expect(linha?.exemplo).not.toContain('token-secreto')
      expect(linha?.exemplo).not.toContain(CHAVE_A)
      expect(linha?.exemplo).not.toContain(CNPJ_A)
      expect(linha?.exemplo).not.toContain(CPF_A)
      expect(linha?.exemplo).toContain('[REDACTED]')
      expect(linha?.exemplo).toContain('****')
    } finally {
      close()
    }
  })
})
