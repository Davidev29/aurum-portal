import { describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import {
  consumirPortal,
  estadoSvrs,
  intervaloMinimoSvrs,
  IP_DESCONHECIDO,
  LIMITE_SVRS_APOS_BLOQUEIO,
  LIMITE_SVRS_POR_HORA,
  limiteSvrsEfetivo,
  portalBloqueadoAte,
  proximaConsultaSvrsPermitida,
  registrarBloqueioPortal,
  resumoJanela,
  resolverIpPortal,
} from '../../electron/main/dfe/repositories/dfe-portal-consumo'
import {
  creditosPendentes,
  devolver,
  estado,
  garantir,
  reservar,
} from '../../electron/main/dfe/repositories/dfe-orcamentos'

const IP = '192.168.0.10'

describe('orçamento durável do Portal SVRS (fonte única: dfe_orcamentos)', () => {
  it('intervalo mínimo entre consultas é 61–70 min, determinístico por IP', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const a = intervaloMinimoSvrs(IP)
      expect(a).toBeGreaterThanOrEqual(61 * 60_000)
      expect(a).toBeLessThanOrEqual(70 * 60_000)
      expect(intervaloMinimoSvrs(IP)).toBe(a)
      // Sem histórico: nada a esperar.
      expect(proximaConsultaSvrsPermitida(db, IP)).toBeNull()
      const agora = Date.now()
      consumirPortal(db, agora, undefined, undefined, IP)
      expect(proximaConsultaSvrsPermitida(db, IP)).toBe(agora + a)
      // Bloqueio maior que o intervalo domina o semáforo.
      const lock = registrarBloqueioPortal(
        db,
        agora,
        2 * 60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(proximaConsultaSvrsPermitida(db, IP)).toBe(Date.parse(lock))
    } finally {
      close()
    }
  })

  it('bloqueio sobrevive e escala em vez de reiniciar em 1h', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      const primeiro = registrarBloqueioPortal(
        db,
        agora,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(portalBloqueadoAte(db, agora)).toBe(primeiro)
      expect(consumirPortal(db, agora, undefined, undefined, IP).permitido).toBe(false)

      // Nova recusa durante o bloqueio: dobra a partir do fim atual.
      const segundo = registrarBloqueioPortal(
        db,
        agora + 10 * 60_000,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(Date.parse(segundo)).toBeGreaterThan(Date.parse(primeiro))

      // Após o bloqueio expirar, o serviço volta.
      expect(portalBloqueadoAte(db, Date.parse(segundo) + 1)).toBeNull()
      expect(consumirPortal(db, Date.parse(segundo) + 1, undefined, undefined, IP).permitido).toBe(
        true,
      )
    } finally {
      close()
    }
  })

  it('escala o bloqueio 1h→2h→4h→6h nas recusas consecutivas (mesmo após expirar)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const t0 = Date.now()
      const primeiro = registrarBloqueioPortal(
        db,
        t0,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(Date.parse(primeiro) - t0).toBe(60 * 60_000)
      const t1 = Date.parse(primeiro) + 1_000
      const segundo = registrarBloqueioPortal(
        db,
        t1,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(Date.parse(segundo) - t1).toBe(2 * 60 * 60_000)
      const t2 = Date.parse(segundo) + 1_000
      const terceiro = registrarBloqueioPortal(
        db,
        t2,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(Date.parse(terceiro) - t2).toBe(4 * 60 * 60_000)
      const t3 = Date.parse(terceiro) + 1_000
      const quarto = registrarBloqueioPortal(
        db,
        t3,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      expect(Date.parse(quarto) - t3).toBe(6 * 60 * 60_000)
      // Recusas consecutivas persistidas na fonte única.
      expect(estado(db, 'svrs', IP)?.recusas).toBe(4)
    } finally {
      close()
    }
  })

  it('reduz a janela para 1/h por 24 h após um bloqueio e recupera depois', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const t0 = Date.now()
      // Instalação limpa: teto padrão.
      expect(limiteSvrsEfetivo(db, t0)).toBe(LIMITE_SVRS_POR_HORA)
      const lock = registrarBloqueioPortal(
        db,
        t0,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      // Bloqueado ou recém-desbloqueado: janela de 1/h.
      expect(limiteSvrsEfetivo(db, t0)).toBe(LIMITE_SVRS_APOS_BLOQUEIO)
      const depoisDoLock = Date.parse(lock) + 1_000
      expect(limiteSvrsEfetivo(db, depoisDoLock)).toBe(LIMITE_SVRS_APOS_BLOQUEIO)
      // Passada a carência de 24 h, volta ao teto.
      expect(limiteSvrsEfetivo(db, depoisDoLock + 25 * 60 * 60_000)).toBe(LIMITE_SVRS_POR_HORA)
    } finally {
      close()
    }
  })

  it('dentro da carência pós-bloqueio só uma consulta entra na janela nova', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const t0 = Date.now()
      const lock = registrarBloqueioPortal(
        db,
        t0,
        60 * 60_000,
        'múltiplas consultas',
        undefined,
        IP,
      )
      const depoisDoLock = Date.parse(lock) + 11 * 60_000
      expect(consumirPortal(db, depoisDoLock, undefined, undefined, IP).permitido).toBe(true)
      // Segunda consulta na mesma janela é recusada pelo teto reduzido.
      const segunda = consumirPortal(db, depoisDoLock + 1_000, undefined, undefined, IP)
      expect(segunda.permitido).toBe(false)
      expect(estado(db, 'svrs', IP)?.limite).toBe(LIMITE_SVRS_APOS_BLOQUEIO)
    } finally {
      close()
    }
  })

  it('reserva do despachante não é debitada de novo pela chamada (um débito por chamada)', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = new Date().toISOString()
      garantir(db, { dimensao: 'svrs', chave: IP, limite: 10, agoraIso: agora })
      // O orquestrador reserva ANTES de ativar o especialista.
      expect(reservar(db, { dimensao: 'svrs', chave: IP, agoraIso: agora }).ok).toBe(true)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(1)
      expect(creditosPendentes(db, 'svrs', IP)).toBe(1)

      // A chamada real consome o crédito: continua 1, não 2.
      expect(consumirPortal(db, Date.parse(agora), undefined, undefined, IP).permitido).toBe(true)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(1)
      expect(creditosPendentes(db, 'svrs', IP)).toBe(0)

      // Chamada sem reserva prévia debita normalmente (2).
      expect(consumirPortal(db, Date.parse(agora), undefined, undefined, IP).permitido).toBe(true)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(2)
    } finally {
      close()
    }
  })

  it('reserva devolvida não vira crédito de chamada', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = new Date().toISOString()
      garantir(db, { dimensao: 'svrs', chave: IP, limite: 10, agoraIso: agora })
      expect(reservar(db, { dimensao: 'svrs', chave: IP, agoraIso: agora }).ok).toBe(true)
      devolver(db, { dimensao: 'svrs', chave: IP, n: 1, agoraIso: agora })
      expect(creditosPendentes(db, 'svrs', IP)).toBe(0)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(0)

      consumirPortal(db, Date.parse(agora), undefined, undefined, IP)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(1)
    } finally {
      close()
    }
  })

  it('10 chamadas concorrentes nunca passam do limite (débito atômico)', async () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      const resultados = await Promise.all(
        Array.from({ length: 25 }, async () => consumirPortal(db, agora, undefined, undefined, IP)),
      )
      expect(resultados.filter((r) => r.permitido)).toHaveLength(LIMITE_SVRS_POR_HORA)
      expect(estado(db, 'svrs', IP)?.contagem).toBe(LIMITE_SVRS_POR_HORA)
    } finally {
      close()
    }
  })

  it('adota o consumo legado de dfe_portal_consumo uma única vez', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      const agoraIso = new Date(agora).toISOString()
      // A migração v67 copia a linha legada para o bucket conservador.
      db.run(
        `INSERT INTO dfe_orcamentos (dimensao, chave, janela_inicio, contagem, limite, bloqueado_ate, atualizado_em, ultimo_erro)
         VALUES ('svrs', 'desconhecido', '${agoraIso}', 4, 10, NULL, '${agoraIso}', 'múltiplas consultas')`,
      )
      const r = consumirPortal(db, agora, undefined, undefined, IP)
      expect(r.permitido).toBe(true)
      // 4 legadas + 1 desta chamada, sem contar duas vezes.
      expect(estado(db, 'svrs', IP)?.contagem).toBe(5)
      // O bucket legado foi movido (a tabela dfe_portal_consumo original fica).
      expect(estado(db, 'svrs', IP_DESCONHECIDO)).toBeNull()
      expect(estadoSvrs(db)).toHaveLength(1)
    } finally {
      close()
    }
  })

  it('bloqueio 429 alimenta o breaker do orçamento usado pelo orquestrador', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      const agoraIso = new Date(agora).toISOString()
      garantir(db, { dimensao: 'svrs', chave: IP, limite: 10, agoraIso })
      const ate = registrarBloqueioPortal(
        db,
        agora,
        60 * 60_000,
        '429 Too Many Requests',
        undefined,
        IP,
      )
      const reserva = reservar(db, { dimensao: 'svrs', chave: IP, agoraIso })
      expect(reserva).toMatchObject({ ok: false, motivo: 'bloqueado', retryAt: ate })
    } finally {
      close()
    }
  })

  it('resumoJanela deriva da mesma fonte e reflete limite, uso e bloqueio', () => {
    const { db, close } = createDatabase(':memory:')
    try {
      const agora = Date.now()
      consumirPortal(db, agora, undefined, undefined, IP)
      consumirPortal(db, agora, undefined, undefined, IP)
      registrarBloqueioPortal(db, agora, 60 * 60_000, '429', undefined, IP)

      const resumo = resumoJanela(db, agora)
      expect(resumo.usadas).toBe(2)
      expect(resumo.limite).toBe(LIMITE_SVRS_POR_HORA)
      expect(resumo.restantes).toBe(LIMITE_SVRS_POR_HORA - 2)
      expect(resumo.bloqueadoAte).not.toBeNull()
      expect(resumo.ultimoErro).toBe('429')
    } finally {
      close()
    }
  })
})

describe('resolverIpPortal (item 7: IP real, nunca inventado)', () => {
  const interfaces = {
    Ethernet: [
      {
        address: '169.254.10.20',
        netmask: '255.255.0.0',
        family: 'IPv4' as const,
        mac: '00:00:00:00:00:01',
        internal: false,
        cidr: null,
      },
    ],
    'vEthernet (WSL)': [
      {
        address: '172.20.0.1',
        netmask: '255.255.240.0',
        family: 'IPv4' as const,
        mac: '00:00:00:00:00:02',
        internal: false,
        cidr: null,
      },
    ],
    Loopback: [
      {
        address: '127.0.0.1',
        netmask: '255.0.0.0',
        family: 'IPv4' as const,
        mac: '00:00:00:00:00:03',
        internal: true,
        cidr: null,
      },
    ],
  }

  it('AURUMBIT_SVRS_IP tem precedência', () => {
    expect(resolverIpPortal({ AURUMBIT_SVRS_IP: '203.0.113.9' }, interfaces)).toBe('203.0.113.9')
  })

  it('sem override usa o primeiro IPv4 não interno (determinístico por nome)', () => {
    expect(resolverIpPortal({}, interfaces)).toBe('172.20.0.1')
  })

  it('sem IPv4 não interno cai em desconhecido', () => {
    expect(resolverIpPortal({}, { Loopback: interfaces.Loopback })).toBe(IP_DESCONHECIDO)
    expect(resolverIpPortal({}, {})).toBe(IP_DESCONHECIDO)
  })
})
