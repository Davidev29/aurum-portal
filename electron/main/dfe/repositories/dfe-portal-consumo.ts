import os from 'node:os'
import { and, eq } from 'drizzle-orm'
import type { AppDatabase } from '../../db/database'
import { dfeOrcamentos } from '../../db/schema'
import {
  consumirCredito,
  estado,
  garantir,
  listarPorDimensao,
  registrarBloqueio,
  reservar,
} from './dfe-orcamentos'

/**
 * Orçamento durável dos portais fiscais, agora com UMA fonte de verdade:
 * `dfe_orcamentos` na dimensão `svrs`, chaveada por IP/escritório.
 *
 * O Portal SVRS bloqueia por IP ("múltiplas consultas"), não por CNPJ: o
 * contador precisa ser compartilhado por todas as empresas, sobreviver a
 * reinício e ser o MESMO que o orquestrador usa ao reservar a cota antes de
 * despachar. A tabela legada `dfe_portal_consumo` não é mais escrita nem
 * lida: seu conteúdo é copiado na migração v67 e adotado pela primeira janela
 * do IP real (ver `adotarConsumoLegado`). Ela permanece no banco para não
 * perder histórico.
 */
export const SERVICO_SVRS = 'svrs-download-xml'

/** Janela móvel de consultas ao SVRS. Desconhecido o limite oficial: conservador. */
export const LIMITE_SVRS_POR_HORA = 10
const JANELA_MS = 60 * 60_000
const TETO_BLOQUEIO_MS = 6 * 60 * 60_000

/** Chave usada quando não há IP algum (bucket conservador compartilhado). */
export const IP_DESCONHECIDO = 'desconhecido'

/**
 * IP do escritório para a cota SVRS.
 *
 * Ordem: override explícito `AURUMBIT_SVRS_IP`; senão o primeiro IPv4 não
 * interno de `os.networkInterfaces()` (interfaces ordenadas por nome, para ser
 * determinístico); senão `desconhecido`. Nunca inventa um IP público: um
 * endereço privado é honesto sobre a cota que o portal enxerga, e o bucket
 * `desconhecido` é conservador (compartilha o limite entre todos).
 */
export function resolverIpPortal(
  env: NodeJS.ProcessEnv = process.env,
  interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces(),
): string {
  const override = env.AURUMBIT_SVRS_IP?.trim()
  if (override) return override
  const candidatos: string[] = []
  for (const nome of Object.keys(interfaces).sort()) {
    for (const endereco of interfaces[nome] ?? []) {
      if (endereco.internal) continue
      const ipv4 = endereco.family === 'IPv4' || (endereco.family as unknown) === 4
      if (ipv4 && endereco.address) candidatos.push(endereco.address)
    }
  }
  // Link-local (169.254/16) não identifica o escritório: só serve se for o único.
  return candidatos.find((ip) => !ip.startsWith('169.254.')) ?? candidatos[0] ?? IP_DESCONHECIDO
}

function listarSvrs(db: AppDatabase) {
  return listarPorDimensao(db, 'svrs')
}

function bloqueioAtivo(rows: ReturnType<typeof listarSvrs>, nowIso: string): string | null {
  let maior: string | null = null
  for (const row of rows) {
    if (row.bloqueadoAte && row.bloqueadoAte > nowIso && (!maior || row.bloqueadoAte > maior)) {
      maior = row.bloqueadoAte
    }
  }
  return maior
}

/** Bloqueio ativo (ISO) ou null. Lê o breaker durável do orçamento. */
export function portalBloqueadoAte(
  db: AppDatabase,
  nowMs: number = Date.now(),
  _servico = SERVICO_SVRS,
): string | null {
  return bloqueioAtivo(listarSvrs(db), new Date(nowMs).toISOString())
}

/**
 * Move o consumo copiado da tabela legada para a linha do IP real. O valor
 * migrado não pode ser contado duas vezes: ao final a linha do bucket
 * `desconhecido` é removida de `dfe_orcamentos` (a tabela original
 * `dfe_portal_consumo` continua intacta como histórico). O bloqueio e o último
 * erro são sempre preservados, mesmo com janela vencida, porque são o breaker.
 */
function adotarConsumoLegado(
  db: AppDatabase,
  chave: string,
  limite: number,
  agoraIso: string,
): void {
  if (chave === IP_DESCONHECIDO) return
  db.transaction((tx) => {
    const legado = tx
      .select()
      .from(dfeOrcamentos)
      .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, IP_DESCONHECIDO)))
      .get()
    if (!legado) return
    const alvo = tx
      .select()
      .from(dfeOrcamentos)
      .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, chave)))
      .get()
    const agoraMs = Date.parse(agoraIso)
    const janelaValida = (inicio: string | null | undefined): boolean => {
      const ms = inicio ? Date.parse(inicio) : NaN
      return Number.isFinite(ms) && agoraMs - ms < JANELA_MS
    }
    if (!janelaValida(alvo?.janelaInicio) && janelaValida(legado.janelaInicio)) {
      tx.update(dfeOrcamentos)
        .set({
          janelaInicio: legado.janelaInicio,
          contagem: Math.min(legado.contagem ?? 0, alvo?.limite ?? limite),
          atualizadoEm: agoraIso,
        })
        .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, chave)))
        .run()
    }
    const bloqueios = [alvo?.bloqueadoAte, legado.bloqueadoAte].filter((v): v is string => !!v)
    tx.update(dfeOrcamentos)
      .set({
        bloqueadoAte: bloqueios.length > 0 ? bloqueios.sort().at(-1)! : null,
        ultimoErro: legado.ultimoErro ?? alvo?.ultimoErro ?? null,
        atualizadoEm: agoraIso,
      })
      .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, chave)))
      .run()
    tx.delete(dfeOrcamentos)
      .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, IP_DESCONHECIDO)))
      .run()
  })
}

/**
 * Debita UMA consulta da janela. `permitido:false` quando o limite estourou
 * ou quando o serviço está bloqueado (com `bloqueadoAte` para agendar).
 *
 * Se o orquestrador já reservou esta chamada (crédito pendente), apenas a
 * consome: a mesma chamada nunca é debitada duas vezes.
 */
export function consumirPortal(
  db: AppDatabase,
  nowMs: number = Date.now(),
  _servico = SERVICO_SVRS,
  limite = LIMITE_SVRS_POR_HORA,
  ip?: string,
): { permitido: boolean; restantes: number; janelaInicio: string; bloqueadoAte: string | null } {
  const agoraIso = new Date(nowMs).toISOString()
  const chave = ip ?? resolverIpPortal()
  const bloqueadoAte = portalBloqueadoAte(db, nowMs)
  const atual = estado(db, 'svrs', chave)
  if (bloqueadoAte) {
    return {
      permitido: false,
      restantes: 0,
      janelaInicio: atual?.janelaInicio ?? agoraIso,
      bloqueadoAte,
    }
  }

  garantir(db, { dimensao: 'svrs', chave, limite, agoraIso })
  // Move o consumo/bloqueio legado uma única vez (a linha legada some depois).
  adotarConsumoLegado(db, chave, limite, agoraIso)

  if (consumirCredito(db, 'svrs', chave)) {
    const pago = estado(db, 'svrs', chave)
    return {
      permitido: true,
      restantes: Math.max(0, (pago?.limite ?? limite) - (pago?.contagem ?? 0)),
      janelaInicio: pago?.janelaInicio ?? agoraIso,
      bloqueadoAte: null,
    }
  }

  const r = reservar(db, { dimensao: 'svrs', chave, agoraIso })
  if (r.ok) {
    // Remove o crédito criado por este próprio débito: um débito, uma chamada.
    consumirCredito(db, 'svrs', chave)
    const depois = estado(db, 'svrs', chave)
    return {
      permitido: true,
      restantes: Math.max(0, (depois?.limite ?? limite) - (depois?.contagem ?? 0)),
      janelaInicio: depois?.janelaInicio ?? agoraIso,
      bloqueadoAte: null,
    }
  }
  return {
    permitido: false,
    restantes: 0,
    janelaInicio: estado(db, 'svrs', chave)?.janelaInicio ?? agoraIso,
    bloqueadoAte: r.motivo === 'bloqueado' ? r.retryAt : null,
  }
}

/**
 * Fotografia da janela para o painel: quantas consultas já foram usadas na
 * hora corrente, quanto resta e se há bloqueio ativo. Somente leitura, derivada
 * da MESMA fonte do débito (nunca uma cópia paralela).
 */
export function resumoJanela(
  db: AppDatabase,
  nowMs: number = Date.now(),
  _servico = SERVICO_SVRS,
): {
  janelaInicio: string
  usadas: number
  limite: number
  restantes: number
  bloqueadoAte: string | null
  ultimoErro: string | null
} {
  const agoraIso = new Date(nowMs).toISOString()
  const rows = listarSvrs(db)
  const bloqueadoAte = bloqueioAtivo(rows, agoraIso)
  let usadas = 0
  let limite = 0
  let janelaInicio: string | null = null
  let ultimoErro: string | null = null
  let erroEm = ''
  for (const row of rows) {
    limite += row.limite
    const inicioMs = row.janelaInicio ? Date.parse(row.janelaInicio) : NaN
    if (Number.isFinite(inicioMs) && nowMs - inicioMs < JANELA_MS) {
      usadas += row.contagem
      if (!janelaInicio || (row.janelaInicio ?? '') < janelaInicio) {
        janelaInicio = row.janelaInicio
      }
    }
    if (row.atualizadoEm >= erroEm) {
      const erro = lerUltimoErro(db, row.chave)
      if (erro) {
        erroEm = row.atualizadoEm
        ultimoErro = erro
      }
    }
  }
  const limiteEfetivo = limite > 0 ? limite : LIMITE_SVRS_POR_HORA
  return {
    janelaInicio: janelaInicio ?? agoraIso,
    usadas,
    limite: limiteEfetivo,
    restantes: Math.max(0, limiteEfetivo - usadas),
    bloqueadoAte,
    ultimoErro,
  }
}

function lerUltimoErro(db: AppDatabase, chave: string): string | null {
  const row = db
    .select()
    .from(dfeOrcamentos)
    .where(and(eq(dfeOrcamentos.dimensao, 'svrs'), eq(dfeOrcamentos.chave, chave)))
    .get()
  return row?.ultimoErro ?? null
}

/**
 * Registra bloqueio do portal no breaker durável. Escalona quando já havia
 * bloqueio ativo (1h → 2h → ... até 6h) em vez de reiniciar sempre em 1h, que
 * era o que permitia um novo ciclo de martelada a cada hora.
 */
export function registrarBloqueioPortal(
  db: AppDatabase,
  nowMs: number,
  duracaoMs: number,
  motivo: string,
  _servico = SERVICO_SVRS,
  ip?: string,
): string {
  const agoraIso = new Date(nowMs).toISOString()
  const chave = ip ?? resolverIpPortal()
  garantir(db, { dimensao: 'svrs', chave, limite: LIMITE_SVRS_POR_HORA, agoraIso })
  const atual = estado(db, 'svrs', chave)
  const existente = atual?.bloqueadoAte ? Date.parse(atual.bloqueadoAte) : NaN
  const base = Number.isFinite(existente) && existente > nowMs ? existente : nowMs
  const untilMs = Math.min(base + duracaoMs, nowMs + TETO_BLOQUEIO_MS)
  const bloqueadoAte = new Date(untilMs).toISOString()
  registrarBloqueio(db, {
    dimensao: 'svrs',
    chave,
    ateIso: bloqueadoAte,
    agoraIso,
    motivo: motivo.slice(0, 500),
  })
  return bloqueadoAte
}

/** Estado completo da dimensão SVRS (painel e testes). */
export function estadoSvrs(db: AppDatabase) {
  return listarSvrs(db)
}
