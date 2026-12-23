import { afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import * as casoRepo from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import * as eventoRepo from '../../electron/main/dfe/repositories/dfe-coleta-eventos'
import type { CasoEstado } from '../../electron/main/dfe/orquestrador/tipos'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const NOW = '2026-12-19T12:00:00.000Z'
const MAIS_1H = '2026-12-19T13:00:00.000Z'

function setup() {
  const { db, close } = createDatabase(':memory:')
  const client = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  return { db, close, client }
}

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

describe('fundação do orquestrador (v56)', () => {
  it('ensure é idempotente pela identidade do caso', () => {
    const { db, close, client } = setup()
    cleanup = close
    const primeiro = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const segundo = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    expect(primeiro.created).toBe(true)
    expect(segundo.created).toBe(false)
    expect(segundo.caso.id).toBe(primeiro.caso.id)
    expect(segundo.caso.estado).toBe('novo')
    expect(segundo.caso.proximoEm).toBe(NOW)
  })

  it('recusa transição fora da máquina de estados', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const ok = casoRepo.aplicarTransicao(db, {
      id: caso.id,
      de: 'novo',
      para: 'resolvido',
      versaoEsperada: caso.versao,
      agoraIso: NOW,
    })
    expect(ok).toBe(false)
    expect(casoRepo.getById(db, caso.id)?.estado).toBe('novo')
  })

  it('claim é otimista: a segunda versão perde a corrida', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const primeiro = casoRepo.claim(db, caso.id, caso.versao, NOW)
    const segundo = casoRepo.claim(db, caso.id, caso.versao, NOW)
    expect(primeiro?.token).toBe(1)
    expect(segundo).toBeNull()
  })

  it('trilha encadeia e verifica; UPDATE/DELETE são recusados por trigger', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const a = eventoRepo.append(db, {
      casoId: caso.id,
      eventoChave: 'e1',
      agente: 'aquisicao-xml',
      agenteVersao: '1',
      acao: 'agir',
      desfecho: 'progresso',
      ocorridoEm: NOW,
    })
    eventoRepo.append(db, {
      casoId: caso.id,
      eventoChave: 'e2',
      agente: 'aquisicao-xml',
      agenteVersao: '1',
      acao: 'agir',
      desfecho: 'falha',
      classeErro: 'TRANSIENTE',
      detalhe: { cstat: '108' },
      ocorridoEm: MAIS_1H,
    })
    const verificacao = eventoRepo.verificarCadeia(db)
    expect(verificacao.ok).toBe(true)
    expect(verificacao.verificados).toBe(2)
    expect(eventoRepo.topo(db)?.seq).toBe(a.seq + 1)

    expect(() =>
      db.run(sql`UPDATE dfe_coleta_eventos SET desfecho = 'resolvido' WHERE seq = ${a.seq}`),
    ).toThrow()
    expect(() => db.run(sql`DELETE FROM dfe_coleta_eventos WHERE seq = ${a.seq}`)).toThrow()
  })

  it('detecta adulteração no meio da cadeia quando o trigger é removido', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const a = eventoRepo.append(db, {
      casoId: caso.id,
      eventoChave: 'e1',
      agente: 'reconciliador',
      agenteVersao: '1',
      acao: 'agir',
      desfecho: 'progresso',
      ocorridoEm: NOW,
    })
    eventoRepo.append(db, {
      casoId: caso.id,
      eventoChave: 'e2',
      agente: 'reconciliador',
      agenteVersao: '1',
      acao: 'agir',
      desfecho: 'progresso',
      ocorridoEm: NOW,
    })
    db.run(sql`DROP TRIGGER dfe_coleta_eventos_no_update`)
    db.run(sql`UPDATE dfe_coleta_eventos SET desfecho = 'resolvido' WHERE seq = ${a.seq}`)
    const verificacao = eventoRepo.verificarCadeia(db)
    expect(verificacao.ok).toBe(false)
    expect(verificacao.quebradoEm).toBe(a.seq)
  })

  it('transição exige o lease_token do claim (fencing)', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    const claim = casoRepo.claim(db, caso.id, caso.versao, NOW)
    expect(claim).not.toBeNull()
    if (!claim) return
    expect(
      casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: 'novo',
        para: 'em_coleta',
        versaoEsperada: caso.versao + 1,
        agoraIso: NOW,
        leaseTokenEsperado: claim.token - 1,
      }),
    ).toBe(false)
    expect(
      casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: 'novo',
        para: 'em_coleta',
        versaoEsperada: caso.versao + 1,
        agoraIso: NOW,
        leaseTokenEsperado: claim.token,
      }),
    ).toBe(true)
  })

  it('terminal é write-once e estacionado exige motivo', () => {
    const { db, close, client } = setup()
    cleanup = close
    const { caso } = casoRepo.ensure(
      db,
      { tipo: 'chave', companyId: client.id, chaveAcesso: CHAVE },
      NOW,
    )
    // Estacionar sem motivo é recusado; com motivo é aceito.
    expect(
      casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: 'novo',
        para: 'estacionado',
        versaoEsperada: caso.versao,
        agoraIso: NOW,
      }),
    ).toBe(false)
    expect(
      casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: 'novo',
        para: 'estacionado',
        versaoEsperada: caso.versao,
        agoraIso: NOW,
        motivo: 'captcha',
        proximoEm: NOW,
      }),
    ).toBe(true)

    // Do estacionado até resolvido, terminal não aceita mais escrita.
    const caminho: CasoEstado[] = [
      'em_coleta',
      'xml_recebido',
      'ingerido',
      'conciliado',
      'resolvido',
    ]
    let versao = caso.versao + 1
    let de: CasoEstado = 'estacionado'
    for (const para of caminho) {
      expect(
        casoRepo.aplicarTransicao(db, {
          id: caso.id,
          de,
          para,
          versaoEsperada: versao,
          agoraIso: NOW,
        }),
      ).toBe(true)
      de = para
      versao += 1
    }
    expect(
      casoRepo.aplicarTransicao(db, {
        id: caso.id,
        de: 'resolvido',
        para: 'resolvido',
        versaoEsperada: versao,
        agoraIso: NOW,
        motivo: 'reabertura indevida',
      }),
    ).toBe(false)
  })
})
