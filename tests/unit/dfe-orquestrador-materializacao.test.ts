import { describe, expect, it } from 'vitest'
import { createDatabase, type AppDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import {
  dfeChaveJobs,
  dfeDocuments,
  dfePortalJobs,
  dfeSigaCompetencias,
  dfeStatusChecks,
  type NewDfeChaveJobRow,
  type NewDfeDocumentRow,
  type NewDfePortalJobRow,
  type NewDfeSigaCompetenciaRow,
  type NewDfeStatusCheckRow,
} from '../../electron/main/db/schema'
import {
  aplicarTransicao,
  ensure,
  getById,
  getPorIdentidade,
} from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import { append, listarPorCaso } from '../../electron/main/dfe/repositories/dfe-coleta-eventos'
import { materializarCasos } from '../../electron/main/dfe/orquestrador/materializacao'
import { reconciliarNoBoot } from '../../electron/main/dfe/orquestrador/reconciliacao-boot'
import { caminhoDeTransicoes } from '../../electron/main/dfe/orquestrador/politica'
import { type CasoEstado } from '../../electron/main/dfe/orquestrador/tipos'

const AGORA = '2026-12-19T12:00:00.000Z'
const MAIS_1H = '2026-12-19T13:00:00.000Z'
const MAIS_6H = '2026-12-19T18:00:00.000Z'
const MAIS_24H = '2026-12-20T12:00:00.000Z'
const MAIS_48H = '2026-12-21T12:00:00.000Z'
const PASSADO = '2026-12-19T11:00:00.000Z'
const CNPJ = '11222333000181'
const CHAVE_A = '35261112345678000199550030000012341000012340'
const CHAVE_B = '35261112345678000199550030000012351000012350'
const CHAVE_C = '35261112345678000199550030000012361000012360'
const CHAVE_D = '35261112345678000199550030000012371000012370'
const CHAVE_E = '35261112345678000199550030000012381000012380'
const CHAVE_F = '35261112345678000199550030000012391000012390'
const CHAVE_G = '35261112345678000199550030000012401000012400'

let sequencia = 0
function proximoId(prefixo: string): string {
  sequencia += 1
  return `${prefixo}-${sequencia}`
}

interface Cenario {
  db: AppDatabase
  companyId: string
  fechar: () => void
}

function cenario(): Cenario {
  const { db, close } = createDatabase(':memory:')
  const empresa = createClient(db, { type: 'PJ', name: 'EMPRESA ALFA LTDA', document: CNPJ })
  return { db, companyId: empresa.id, fechar: close }
}

function inserirCompetencia(
  db: AppDatabase,
  companyId: string,
  over: Partial<NewDfeSigaCompetenciaRow> = {},
): string {
  const id = over.id ?? proximoId('comp')
  db.insert(dfeSigaCompetencias)
    .values({
      id,
      companyId,
      cnpj: CNPJ,
      modelo: '55',
      competencia: '2026-11',
      tipoOperacao: 'SAIDA',
      status: 'pendente',
      createdAt: AGORA,
      updatedAt: AGORA,
      ...over,
    })
    .run()
  return id
}

function inserirChaveJob(
  db: AppDatabase,
  companyId: string,
  over: Partial<NewDfeChaveJobRow> = {},
): string {
  const id = over.id ?? proximoId('job')
  db.insert(dfeChaveJobs)
    .values({
      id,
      companyId,
      cnpj: CNPJ,
      chaveAcesso: CHAVE_A,
      createdAt: AGORA,
      updatedAt: AGORA,
      ...over,
    })
    .run()
  return id
}

function inserirDocumento(
  db: AppDatabase,
  companyId: string,
  over: Partial<NewDfeDocumentRow> = {},
): string {
  const id = over.id ?? proximoId('doc')
  db.insert(dfeDocuments)
    .values({
      id,
      companyId,
      chaveAcesso: CHAVE_A,
      modelo: '55',
      tipo: 'NF-e',
      createdAt: AGORA,
      updatedAt: AGORA,
      ...over,
    })
    .run()
  return id
}

function inserirStatusCheck(
  db: AppDatabase,
  companyId: string,
  over: Partial<NewDfeStatusCheckRow> = {},
): void {
  db.insert(dfeStatusChecks)
    .values({
      companyId,
      chaveAcesso: CHAVE_A,
      ambiente: 'producao',
      situacao: 'pendente',
      proximaConsultaAt: AGORA,
      createdAt: AGORA,
      updatedAt: AGORA,
      ...over,
    })
    .run()
}

function inserirPortalJob(
  db: AppDatabase,
  companyId: string,
  over: Partial<NewDfePortalJobRow> = {},
): string {
  const id = over.id ?? proximoId('portal')
  db.insert(dfePortalJobs)
    .values({
      id,
      companyId,
      cnpj: CNPJ,
      chaveAcesso: CHAVE_A,
      createdAt: AGORA,
      updatedAt: AGORA,
      ...over,
    })
    .run()
  return id
}

/** Leva o caso pelas transições válidas até `alvo` (falha se a máquina recusar). */
function levarCasoAte(db: AppDatabase, casoId: string, alvo: CasoEstado): void {
  const inicial = getById(db, casoId)
  if (!inicial) throw new Error('caso ausente')
  const caminho = caminhoDeTransicoes(inicial.estado, alvo)
  if (!caminho) throw new Error(`sem caminho de ${inicial.estado} até ${alvo}`)
  for (const passo of caminho) {
    const atual = getById(db, casoId)
    if (!atual) throw new Error('caso desapareceu')
    const ok = aplicarTransicao(db, {
      id: atual.id,
      de: atual.estado,
      para: passo,
      versaoEsperada: atual.versao,
      agoraIso: AGORA,
    })
    if (!ok) throw new Error(`transição recusada: ${atual.estado} -> ${passo}`)
  }
}

describe('materialização e reaper do ledger', () => {
  it('materializa toda linha não-terminal e ignora terminais; repetir é idempotente', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirCompetencia(db, companyId, { status: 'pendente' })
      inserirCompetencia(db, companyId, { status: 'concluido', competencia: '2026-10' })
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_A, status: 'pendente' })
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_B, status: 'baixado' })
      inserirDocumento(db, companyId, { chaveAcesso: CHAVE_C, status: 'COLETANDO' })
      inserirDocumento(db, companyId, {
        chaveAcesso: CHAVE_D,
        status: 'COMPLETO',
        xmlPath: '/acervo/d.xml',
      })
      inserirStatusCheck(db, companyId, {
        chaveAcesso: CHAVE_E,
        proximaConsultaAt: PASSADO,
        situacao: 'pendente',
      })
      inserirStatusCheck(db, companyId, {
        chaveAcesso: CHAVE_F,
        proximaConsultaAt: PASSADO,
        situacao: 'cancelada',
      })
      inserirStatusCheck(db, companyId, {
        chaveAcesso: CHAVE_G,
        proximaConsultaAt: MAIS_1H,
        situacao: 'pendente',
      })

      const resumo = materializarCasos(db, AGORA)
      expect(resumo).toEqual({
        casosCriados: 4,
        reaperEstacionados: 0,
        reaperConciliados: 0,
      })

      const segunda = materializarCasos(db, AGORA)
      expect(segunda).toEqual({
        casosCriados: 0,
        reaperEstacionados: 0,
        reaperConciliados: 0,
      })
    } finally {
      fechar()
    }
  })

  it('respeita o filtro de empresas da materialização', () => {
    const { db, companyId, fechar } = cenario()
    try {
      const outra = createClient(db, {
        type: 'PJ',
        name: 'EMPRESA BETA LTDA',
        document: '99888777000100',
      })
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_A })
      inserirChaveJob(db, outra.id, { chaveAcesso: CHAVE_A })

      expect(materializarCasos(db, AGORA, { companyIds: [outra.id] }).casosCriados).toBe(1)
      expect(materializarCasos(db, AGORA, { companyIds: [] }).casosCriados).toBe(0)
      expect(materializarCasos(db, AGORA, { companyIds: [companyId] }).casosCriados).toBe(1)
    } finally {
      fechar()
    }
  })

  it('reaper estaciona job em erro sem retry e não repete na segunda rodada', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirChaveJob(db, companyId, {
        chaveAcesso: CHAVE_A,
        status: 'erro',
        attempts: 5,
        nextRetryAt: null,
      })

      const resumo = materializarCasos(db, AGORA)
      expect(resumo).toEqual({ casosCriados: 1, reaperEstacionados: 1, reaperConciliados: 0 })

      const caso = getPorIdentidade(db, `chave:${companyId}:producao:${CHAVE_A}`)
      expect(caso).toMatchObject({
        estado: 'estacionado',
        motivo: 'fila-terminal:erro',
        proximoEm: MAIS_24H,
      })
      if (!caso) throw new Error('caso não materializado')
      const eventos = listarPorCaso(db, caso.id)
      expect(eventos).toHaveLength(1)
      expect(eventos[0]).toMatchObject({ agente: 'materializador', desfecho: 'estacionado' })

      expect(materializarCasos(db, AGORA)).toEqual({
        casosCriados: 0,
        reaperEstacionados: 0,
        reaperConciliados: 0,
      })
      expect(listarPorCaso(db, caso.id)).toHaveLength(1)
    } finally {
      fechar()
    }
  })

  it('reaper concilia o caso quando o documento já está COMPLETO', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirDocumento(db, companyId, {
        chaveAcesso: CHAVE_A,
        status: 'COMPLETO',
        xmlPath: '/acervo/a.xml',
      })
      inserirChaveJob(db, companyId, {
        chaveAcesso: CHAVE_A,
        status: 'erro',
        attempts: 6,
        nextRetryAt: null,
      })

      const resumo = materializarCasos(db, AGORA)
      expect(resumo).toMatchObject({ reaperConciliados: 1, reaperEstacionados: 0 })

      const caso = getPorIdentidade(db, `chave:${companyId}:producao:${CHAVE_A}`)
      expect(caso?.estado).toBe('conciliado')
      if (!caso) throw new Error('caso não materializado')
      expect(listarPorCaso(db, caso.id)[0]).toMatchObject({ desfecho: 'progresso' })

      expect(materializarCasos(db, AGORA)).toMatchObject({
        reaperEstacionados: 0,
        reaperConciliados: 0,
      })
      expect(listarPorCaso(db, caso.id)).toHaveLength(1)
    } finally {
      fechar()
    }
  })

  it('reaper estaciona competência em erro crônico com recheck de 6 h', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirCompetencia(db, companyId, {
        status: 'erro',
        attempts: 8,
        nextRetryAt: null,
      })

      expect(materializarCasos(db, AGORA)).toEqual({
        casosCriados: 1,
        reaperEstacionados: 1,
        reaperConciliados: 0,
      })
      const caso = getPorIdentidade(db, `competencia:${companyId}:producao:55:2026-11:SAIDA`)
      expect(caso).toMatchObject({
        estado: 'estacionado',
        motivo: 'competencia-erro-cronico',
        proximoEm: MAIS_6H,
      })

      expect(materializarCasos(db, AGORA).reaperEstacionados).toBe(0)
    } finally {
      fechar()
    }
  })

  it('reaper estaciona job legado do portal sem retry com recheck de 48 h', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirPortalJob(db, companyId, { chaveAcesso: CHAVE_A, status: 'captcha' })

      expect(materializarCasos(db, AGORA)).toEqual({
        casosCriados: 1,
        reaperEstacionados: 1,
        reaperConciliados: 0,
      })
      const caso = getPorIdentidade(db, `chave:${companyId}:producao:${CHAVE_A}`)
      expect(caso).toMatchObject({
        estado: 'estacionado',
        motivo: 'portal-legado',
        proximoEm: MAIS_48H,
      })

      expect(materializarCasos(db, AGORA).reaperEstacionados).toBe(0)
    } finally {
      fechar()
    }
  })

  it('pagina cada fonte até esvaziar: 501 linhas não ficam presas no teto de uma página', () => {
    const { db, companyId, fechar } = cenario()
    try {
      for (let i = 0; i < 501; i += 1) {
        inserirChaveJob(db, companyId, {
          id: `job-pagina-${i}`,
          chaveAcesso: String(i).padStart(44, '0'),
        })
      }
      const resumo = materializarCasos(db, AGORA, { limite: 100 })
      expect(resumo.casosCriados).toBe(501)
      // Segunda ronda: tudo já tem caso, nada é relido.
      expect(materializarCasos(db, AGORA, { limite: 100 }).casosCriados).toBe(0)
    } finally {
      fechar()
    }
  })

  it('reaper estaciona caso ativo de competência já terminal por 7 dias', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirCompetencia(db, companyId, { status: 'sem-dados' })
      const { caso } = ensure(
        db,
        {
          tipo: 'competencia',
          companyId,
          modelo: '55',
          competencia: '2026-11',
          direcao: 'SAIDA',
        },
        AGORA,
      )
      const mais7Dias = '2026-12-26T12:00:00.000Z'
      expect(materializarCasos(db, AGORA).reaperEstacionados).toBe(1)
      expect(getById(db, caso.id)).toMatchObject({
        estado: 'estacionado',
        motivo: 'competencia-terminal:sem-dados',
        proximoEm: mais7Dias,
      })
      // Já estacionado e fora do prazo: não reestaciona nem volta ao laço.
      expect(materializarCasos(db, AGORA).reaperEstacionados).toBe(0)
    } finally {
      fechar()
    }
  })

  it('reaper estaciona caso ativo de chave não encontrada/cancelada', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_B, status: 'nao_encontrado' })
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_B }, AGORA)
      expect(materializarCasos(db, AGORA).reaperEstacionados).toBe(1)
      expect(getById(db, caso.id)).toMatchObject({
        estado: 'estacionado',
        motivo: 'fila-terminal:nao_encontrado',
        proximoEm: '2026-12-26T12:00:00.000Z',
      })
    } finally {
      fechar()
    }
  })

  it('máquina de estados: transição inválida nunca é aplicada', () => {
    const { db, companyId, fechar } = cenario()
    try {
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      expect(
        aplicarTransicao(db, {
          id: caso.id,
          de: 'novo',
          para: 'resolvido',
          versaoEsperada: caso.versao,
          agoraIso: AGORA,
        }),
      ).toBe(false)
      expect(getById(db, caso.id)).toMatchObject({ estado: 'novo', versao: 0 })

      expect(
        aplicarTransicao(db, {
          id: caso.id,
          de: 'novo',
          para: 'em_coleta',
          versaoEsperada: caso.versao,
          agoraIso: AGORA,
        }),
      ).toBe(true)
      expect(getById(db, caso.id)).toMatchObject({ estado: 'em_coleta', versao: 1 })

      levarCasoAte(db, caso.id, 'resolvido')
      const terminal = getById(db, caso.id)
      if (!terminal) throw new Error('caso ausente')
      expect(terminal.estado).toBe('resolvido')
      expect(
        aplicarTransicao(db, {
          id: caso.id,
          de: 'resolvido',
          para: 'em_coleta',
          versaoEsperada: terminal.versao,
          agoraIso: AGORA,
        }),
      ).toBe(false)
      expect(getById(db, caso.id)?.estado).toBe('resolvido')
    } finally {
      fechar()
    }
  })
})

describe('reconciliação de boot', () => {
  it('documento terminal projeta o caso para conciliado, grava evento e é idempotente', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirDocumento(db, companyId, {
        chaveAcesso: CHAVE_A,
        status: 'COMPLETO',
        xmlPath: '/acervo/a.xml',
      })
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      levarCasoAte(db, caso.id, 'ingerido')

      expect(reconciliarNoBoot(db, AGORA)).toEqual({
        casosAnalisados: 1,
        divergencias: 1,
        corrigidas: 1,
        estacionadas: 0,
      })
      expect(getById(db, caso.id)?.estado).toBe('conciliado')
      const eventos = listarPorCaso(db, caso.id)
      expect(eventos).toHaveLength(1)
      expect(eventos[0]).toMatchObject({
        eventoChave: `boot:${AGORA}`,
        agente: 'reconciliador',
        acao: 'boot',
        desfecho: 'conciliado',
      })

      expect(reconciliarNoBoot(db, AGORA)).toEqual({
        casosAnalisados: 1,
        divergencias: 0,
        corrigidas: 0,
        estacionadas: 0,
      })
      expect(listarPorCaso(db, caso.id)).toHaveLength(1)
    } finally {
      fechar()
    }
  })

  it('estado avançado sem documento vira estacionado(projecao-divergente) por 1 h', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_A, status: 'pendente' })
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      levarCasoAte(db, caso.id, 'ingerido')

      const resumo = reconciliarNoBoot(db, AGORA)
      expect(resumo).toMatchObject({ divergencias: 1, estacionadas: 1, corrigidas: 0 })
      expect(getById(db, caso.id)).toMatchObject({
        estado: 'estacionado',
        motivo: 'projecao-divergente',
        proximoEm: MAIS_1H,
      })
      expect(listarPorCaso(db, caso.id)[0]).toMatchObject({ desfecho: 'estacionado' })
      expect(reconciliarNoBoot(db, AGORA).divergencias).toBe(0)
    } finally {
      fechar()
    }
  })

  it('caso sem documento e sem fila vira estacionado(fila-sumiu) por 24 h', () => {
    const { db, companyId, fechar } = cenario()
    try {
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      levarCasoAte(db, caso.id, 'em_coleta')

      expect(reconciliarNoBoot(db, AGORA)).toMatchObject({
        divergencias: 1,
        estacionadas: 1,
      })
      expect(getById(db, caso.id)).toMatchObject({
        estado: 'estacionado',
        motivo: 'fila-sumiu',
        proximoEm: MAIS_24H,
      })
    } finally {
      fechar()
    }
  })

  it('limbo (caso ativo vencido há 24 h) é reagendado no boot e não repete', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_A, status: 'pendente' })
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      const vencido = '2026-12-18T10:00:00.000Z'
      expect(
        aplicarTransicao(db, {
          id: caso.id,
          de: 'novo',
          para: 'em_coleta',
          versaoEsperada: caso.versao,
          agoraIso: AGORA,
          proximoEm: vencido,
        }),
      ).toBe(true)

      expect(reconciliarNoBoot(db, AGORA)).toMatchObject({ divergencias: 1, corrigidas: 1 })
      expect(getById(db, caso.id)?.proximoEm).toBe(AGORA)
      expect(reconciliarNoBoot(db, AGORA)).toMatchObject({ divergencias: 0, corrigidas: 0 })
    } finally {
      fechar()
    }
  })

  it('conflito de eventoChave duplicado não derruba o boot nem duplica a trilha', () => {
    const { db, companyId, fechar } = cenario()
    try {
      inserirChaveJob(db, companyId, { chaveAcesso: CHAVE_A, status: 'pendente' })
      const { caso } = ensure(db, { tipo: 'chave', companyId, chaveAcesso: CHAVE_A }, AGORA)
      levarCasoAte(db, caso.id, 'ingerido')
      append(db, {
        casoId: caso.id,
        eventoChave: `boot:${AGORA}`,
        agente: 'teste',
        agenteVersao: '1',
        acao: 'boot',
        desfecho: 'estacionado',
        ocorridoEm: AGORA,
      })

      expect(reconciliarNoBoot(db, AGORA)).toMatchObject({
        divergencias: 1,
        estacionadas: 1,
      })
      expect(getById(db, caso.id)?.estado).toBe('estacionado')
      expect(listarPorCaso(db, caso.id)).toHaveLength(1)
    } finally {
      fechar()
    }
  })
})
