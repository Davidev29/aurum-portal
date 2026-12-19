import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createDatabase } from '../../electron/main/db/database'
import { createClient } from '../../electron/main/db/repositories/clients'
import { dfeColetaEventos } from '../../electron/main/db/schema'
import { ensure, getById } from '../../electron/main/dfe/repositories/dfe-coleta-casos'
import type { AppendEventoInput } from '../../electron/main/dfe/repositories/dfe-coleta-eventos'
import {
  ancorarTopo,
  registrarEvento,
  verificarAncora,
  verificarEvidencia,
} from '../../electron/main/dfe/orquestrador/evidencia'

const CNPJ = '11222333000181'
const CHAVE = '35261112345678000199550030000012341000012340'
const AGORA = '2026-12-19T12:00:00.000Z'
const CHAVE_HMAC = 'chave-hmac-de-teste'
const ANCORA = 'dfe-evidencia-ancora.json'

let sequencia = 0

function evento(casoId: string, over: Partial<AppendEventoInput> = {}): AppendEventoInput {
  sequencia += 1
  return {
    casoId,
    eventoChave: `evt-${sequencia}`,
    agente: 'guardiao-integridade',
    agenteVersao: '1.0.0',
    acao: 'verificar-evidencia',
    desfecho: 'progresso',
    ocorridoEm: AGORA,
    ...over,
  }
}

function preparar() {
  const { db, sqlite, close } = createDatabase(':memory:')
  const empresa = createClient(db, { type: 'PJ', name: 'EMPRESA EVIDENCIA LTDA', document: CNPJ })
  const caso = ensure(db, { tipo: 'chave', companyId: empresa.id, chaveAcesso: CHAVE }, AGORA).caso
  const dir = mkdtempSync(path.join(tmpdir(), 'dfe-evidencia-'))
  return { db, sqlite, casoId: caso.id, dir, fechar: close }
}

const abertos: ReturnType<typeof preparar>[] = []

function abrir() {
  const ctx = preparar()
  abertos.push(ctx)
  return ctx
}

afterEach(() => {
  while (abertos.length > 0) {
    const ctx = abertos.pop()
    if (!ctx) continue
    ctx.fechar()
    rmSync(ctx.dir, { recursive: true, force: true })
  }
})

describe('evidência do orquestrador', () => {
  it('registrarEvento aponta last_event_id e grava detalhe sanitizado sem mexer em versao', () => {
    const ctx = abrir()
    const persistido = registrarEvento(
      ctx.db,
      evento(ctx.casoId, { detalhe: { motivo: 'janela', tentativa: 2 } }),
    )
    const caso = getById(ctx.db, ctx.casoId)
    expect(caso?.lastEventId).toBe(persistido.seq)
    expect(caso?.versao).toBe(0)
    const linha = ctx.db
      .select()
      .from(dfeColetaEventos)
      .where(eq(dfeColetaEventos.seq, persistido.seq))
      .get()
    expect(linha?.hash).toBe(persistido.hash)
    expect(JSON.parse(linha?.detalhe ?? 'null')).toEqual({ motivo: 'janela', tentativa: 2 })
  })

  it('verificarEvidencia confirma a cadeia após N eventos', () => {
    const ctx = abrir()
    for (let i = 0; i < 3; i += 1) registrarEvento(ctx.db, evento(ctx.casoId))
    expect(verificarEvidencia(ctx.db)).toEqual({
      ok: true,
      verificados: 3,
      quebradoEm: null,
      motivo: null,
    })
  })

  it('adulteração de linha é detectada apontando o seq', () => {
    const ctx = abrir()
    const seqs = [0, 1, 2].map(() => registrarEvento(ctx.db, evento(ctx.casoId)).seq)
    ctx.sqlite.exec('DROP TRIGGER dfe_coleta_eventos_no_update')
    ctx.sqlite
      .prepare('UPDATE dfe_coleta_eventos SET detalhe = ?, hash = ? WHERE seq = ?')
      .run('{"forjado":true}', 'f'.repeat(64), seqs[1])
    const verificacao = verificarEvidencia(ctx.db)
    expect(verificacao.ok).toBe(false)
    expect(verificacao.quebradoEm).toBe(seqs[1])
  })

  it('remoção da última linha só é detectada pela âncora', () => {
    const ctx = abrir()
    for (let i = 0; i < 3; i += 1) registrarEvento(ctx.db, evento(ctx.casoId))
    const ancora = ancorarTopo({
      db: ctx.db,
      dir: ctx.dir,
      chaveHmac: CHAVE_HMAC,
      agoraIso: AGORA,
    })
    ctx.sqlite.exec('DROP TRIGGER dfe_coleta_eventos_no_delete')
    ctx.sqlite.prepare('DELETE FROM dfe_coleta_eventos WHERE seq = ?').run(ancora.seq)
    // A cadeia restante continua íntegra: quem acusa é a âncora externa.
    expect(verificarEvidencia(ctx.db).ok).toBe(true)
    const verificacao = verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC })
    expect(verificacao.ok).toBe(false)
    expect(verificacao.motivo).toContain('topo')
  })

  it('âncora verificada com outra chave HMAC falha', () => {
    const ctx = abrir()
    registrarEvento(ctx.db, evento(ctx.casoId))
    ancorarTopo({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC, agoraIso: AGORA })
    const verificacao = verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: 'outra-chave' })
    expect(verificacao.ok).toBe(false)
    expect(verificacao.motivo).toContain('HMAC')
  })

  it('âncora adulterada no disco falha pelo HMAC', () => {
    const ctx = abrir()
    registrarEvento(ctx.db, evento(ctx.casoId))
    const { arquivo } = ancorarTopo({
      db: ctx.db,
      dir: ctx.dir,
      chaveHmac: CHAVE_HMAC,
      agoraIso: AGORA,
    })
    const bruto = JSON.parse(readFileSync(arquivo, 'utf8')) as Record<string, unknown>
    writeFileSync(arquivo, JSON.stringify({ ...bruto, hash: 'a'.repeat(64) }), 'utf8')
    const verificacao = verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC })
    expect(verificacao.ok).toBe(false)
    expect(verificacao.motivo).toContain('HMAC')
  })

  it('ancorar sem eventos falha fechado e verificar sem âncora não lança', () => {
    const ctx = abrir()
    expect(() =>
      ancorarTopo({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC, agoraIso: AGORA }),
    ).toThrow()
    expect(existsSync(path.join(ctx.dir, ANCORA))).toBe(false)
    expect(verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC })).toEqual({
      ok: false,
      motivo: 'âncora ausente ou ilegível',
    })
  })

  it('a segunda âncora não invalida a primeira (topo atual >= seq ancorado)', () => {
    const ctx = abrir()
    registrarEvento(ctx.db, evento(ctx.casoId))
    registrarEvento(ctx.db, evento(ctx.casoId))
    const primeira = ancorarTopo({
      db: ctx.db,
      dir: ctx.dir,
      chaveHmac: CHAVE_HMAC,
      agoraIso: AGORA,
    })
    const conteudoPrimeira = readFileSync(primeira.arquivo, 'utf8')

    registrarEvento(ctx.db, evento(ctx.casoId))
    const segunda = ancorarTopo({
      db: ctx.db,
      dir: ctx.dir,
      chaveHmac: CHAVE_HMAC,
      agoraIso: '2026-12-19T13:00:00.000Z',
    })
    expect(segunda.seq).toBeGreaterThan(primeira.seq)
    expect(verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC })).toEqual({
      ok: true,
      motivo: null,
    })

    // Restaura a âncora antiga: continua válida porque o topo avançou.
    writeFileSync(primeira.arquivo, conteudoPrimeira, 'utf8')
    expect(verificarAncora({ db: ctx.db, dir: ctx.dir, chaveHmac: CHAVE_HMAC })).toEqual({
      ok: true,
      motivo: null,
    })
  })
})
