import { createHmac, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeColetaCasos, dfeColetaEventos } from '../../db/schema'
import {
  append,
  jsonCanonico,
  topo,
  verificarCadeia,
  type AppendEventoInput,
  type EventoPersistido,
  type VerificacaoCadeia,
} from '../repositories/dfe-coleta-eventos'
import { sanitizarDetalhe } from './sanitizar'

/**
 * Camada de serviço da evidência do orquestrador.
 *
 * Não recalcula hash: a trilha e a cadeia vivem no repositório
 * (`dfe-coleta-eventos`). Aqui só há o vínculo evento ↔ caso, a âncora externa
 * do topo (HMAC) e a verificação fail-closed da âncora.
 */

const ANCORA_ARQUIVO = 'dfe-evidencia-ancora.json'

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor)
}

/**
 * Registra um evento na trilha e aponta o caso para ele.
 *
 * O detalhe passa pelo sanitizador antes de tocar o banco; saída que não seja
 * objeto não é persistida (o sanitizador nunca lança). O `versao` do caso não é
 * alterado: este vínculo não é transição de estado nem claim de lease.
 */
export function registrarEvento(db: AppDatabase, input: AppendEventoInput): EventoPersistido {
  const limpo = input.detalhe ? sanitizarDetalhe(input.detalhe) : null
  const detalhe = ehRegistro(limpo) ? limpo : null
  const persistido = append(db, { ...input, detalhe })
  db.update(dfeColetaCasos)
    .set({ lastEventId: persistido.seq })
    .where(eq(dfeColetaCasos.id, input.casoId))
    .run()
  return persistido
}

/** Verificação completa da cadeia (delegada ao repositório). */
export function verificarEvidencia(db: AppDatabase): VerificacaoCadeia {
  return verificarCadeia(db)
}

/** Conteúdo persistido da âncora externa do topo da cadeia. */
export interface AncoraConteudo {
  seq: number
  hash: string
  em: string
  hmac: string
}

function conteudoHmac(ancora: Pick<AncoraConteudo, 'seq' | 'hash' | 'em'>): string {
  return `${ancora.seq}:${ancora.hash}:${ancora.em}`
}

function calcularHmac(
  chaveHmac: string,
  ancora: Pick<AncoraConteudo, 'seq' | 'hash' | 'em'>,
): string {
  return createHmac('sha256', chaveHmac).update(conteudoHmac(ancora)).digest('hex')
}

/** Compara HMAC em tempo constante; tamanhos diferentes já são inválidos. */
function hmacConfere(chaveHmac: string, ancora: AncoraConteudo): boolean {
  const esperado = Buffer.from(calcularHmac(chaveHmac, ancora), 'hex')
  const informado = Buffer.from(ancora.hmac, 'hex')
  return esperado.length === informado.length && timingSafeEqual(esperado, informado)
}

function ehAncoraValida(valor: unknown): valor is AncoraConteudo {
  if (typeof valor !== 'object' || valor === null) return false
  const bruto = valor as Record<string, unknown>
  return (
    typeof bruto.seq === 'number' &&
    Number.isInteger(bruto.seq) &&
    bruto.seq > 0 &&
    typeof bruto.hash === 'string' &&
    bruto.hash.length > 0 &&
    typeof bruto.em === 'string' &&
    bruto.em.length > 0 &&
    typeof bruto.hmac === 'string' &&
    bruto.hmac.length > 0
  )
}

/**
 * Ancora o topo atual da cadeia em `dir/dfe-evidencia-ancora.json`.
 *
 * Falha fechada sem topo: uma trilha vazia não tem o que ancorar. A escrita é
 * atômica (temporário + rename) para nunca deixar âncora truncada no disco.
 */
export function ancorarTopo(input: {
  db: AppDatabase
  dir: string
  chaveHmac: string
  agoraIso: string
}): { arquivo: string; seq: number; hash: string } {
  const topoAtual = topo(input.db)
  if (!topoAtual) throw new Error('trilha de evidência vazia: nada para ancorar')
  const conteudo = { seq: topoAtual.seq, hash: topoAtual.hash, em: input.agoraIso }
  const ancora: AncoraConteudo = { ...conteudo, hmac: calcularHmac(input.chaveHmac, conteudo) }
  mkdirSync(input.dir, { recursive: true })
  const arquivo = path.join(input.dir, ANCORA_ARQUIVO)
  const temporario = `${arquivo}.${process.pid}.tmp`
  writeFileSync(temporario, jsonCanonico(ancora), 'utf8')
  renameSync(temporario, arquivo)
  return { arquivo, seq: ancora.seq, hash: ancora.hash }
}

/**
 * Confere a âncora externa contra o banco. Nunca lança.
 *
 * Detecta âncora adulterada (HMAC inválido), remoção da última linha (topo
 * atual menor que a âncora) e reescrita da linha ancorada (hash divergente).
 * Uma âncora mais nova não invalida a anterior: basta o topo ter seq >= o da
 * âncora verificada.
 */
export function verificarAncora(input: { db: AppDatabase; dir: string; chaveHmac: string }): {
  ok: boolean
  motivo: string | null
} {
  try {
    const arquivo = path.join(input.dir, ANCORA_ARQUIVO)
    let bruto: string
    try {
      bruto = readFileSync(arquivo, 'utf8')
    } catch {
      return { ok: false, motivo: 'âncora ausente ou ilegível' }
    }
    let lido: unknown
    try {
      lido = JSON.parse(bruto)
    } catch {
      return { ok: false, motivo: 'âncora com JSON inválido' }
    }
    if (!ehAncoraValida(lido)) return { ok: false, motivo: 'âncora com formato inválido' }
    const ancora = lido
    if (!hmacConfere(input.chaveHmac, ancora)) {
      return { ok: false, motivo: 'HMAC da âncora não confere (âncora adulterada)' }
    }
    const topoAtual = topo(input.db)
    if (!topoAtual || topoAtual.seq < ancora.seq) {
      return {
        ok: false,
        motivo: `topo atual (${topoAtual?.seq ?? 0}) anterior à âncora (${ancora.seq})`,
      }
    }
    const linha = input.db
      .select({ hash: dfeColetaEventos.hash })
      .from(dfeColetaEventos)
      .where(eq(dfeColetaEventos.seq, ancora.seq))
      .get()
    if (!linha) {
      return { ok: false, motivo: `evento ancorado (seq ${ancora.seq}) não existe mais` }
    }
    if (linha.hash !== ancora.hash) {
      return { ok: false, motivo: `hash divergente no evento ancorado (seq ${ancora.seq})` }
    }
    return { ok: true, motivo: null }
  } catch (erro) {
    return {
      ok: false,
      motivo: `falha ao verificar âncora: ${erro instanceof Error ? erro.message : String(erro)}`,
    }
  }
}
