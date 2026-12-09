/**
 * Teste de fluxo real DF-e contra a SEFAZ (homologação por padrão).
 * Nunca grava certificado, senha ou XML real no repositório.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { gzipSync } from 'node:zlib'
import { createDatabase } from '../electron/main/db/database'
import { createClient } from '../electron/main/db/repositories/clients'
import { createMtlsFetch } from '../electron/main/nfse/infrastructure/mtls-transport'
import { syncCompany } from '../electron/main/dfe/dfe-sync'
import * as nsuRepo from '../electron/main/dfe/repositories/dfe-nsu-control'
import * as docRepo from '../electron/main/dfe/repositories/dfe-documents'
import * as inboxRepo from '../electron/main/dfe/repositories/dfe-inbox'

const certPath = process.env.DFE_CERT_PATH
const passphrase = process.env.DFE_CERT_PASS
const cnpj = process.env.DFE_CNPJ ?? '20426311000124'
const simulado = process.env.DFE_SIMULADO === '1'
const ambiente = process.env.DFE_AMBIENTE === 'producao' ? 'producao' : 'homologacao'
const evidencePath =
  process.env.DFE_EVIDENCE_PATH ??
  (simulado ? 'docs/evidencias/dfe/fluxo-simulado.json' : 'docs/evidencias/dfe/fluxo-real.json')

if (!simulado && (!certPath || !passphrase)) {
  console.error('DFE_CERT_PATH e DFE_CERT_PASS são obrigatórios')
  process.exit(2)
}

function maskChave(chave: string): string {
  return `${chave.slice(0, 6)}...${chave.slice(-6)}`
}

// ---------------------------------------------------------------------------
// Seção por empresa (pós-correção DF-e): cursor, último log de coleta,
// direção, modelo/status, quarentena e equações de reconciliação.
// O script NÃO é standalone: já importa produção (createDatabase,
// docRepo, nsuRepo, syncCompany). Por isso a direção vem da listagem
// enriquecida existente (`docRepo.listByCompanyAndModelo`, que resolve
// ENTRADA/SAIDA/AMBAS/INDETERMINADA via resolveDfeDirecao com a
// proveniência `consultaCnpj` gravada na coleta) — nenhuma regra de
// direção é reimplementada aqui, exceto no fallback pré-v36 abaixo.
// Nunca emitir PFX/senha/XML integral/CNPJ ou chave completos.
// ---------------------------------------------------------------------------

type SqliteDb = ReturnType<typeof createDatabase>['sqlite']
type AppDb = ReturnType<typeof createDatabase>['db']

interface DocResumo {
  chaveAcesso: string
  modelo: string
  tipo: string
  status: string
  direcao?: string | null
  emitenteCnpj: string | null
  emitenteNome: string | null
  destinatarioCnpj: string | null
  destinatarioNome: string | null
  valorTotal: string | null
  dataEmissao: string | null
}

interface PorDirecao {
  ENTRADA: number
  SAIDA: number
  AMBAS: number
  INDETERMINADA: number
  total: number
}

function onlyDigits(v: string | null | undefined): string {
  return (v ?? '').replace(/\D/g, '')
}

/** Máscara estrita p/ CNPJ/CPF nas seções novas: só 2 primeiros + 2 últimos dígitos. */
function maskDocumento(doc: string | null | undefined): string | null {
  const d = onlyDigits(doc)
  if (!d) return null
  if (d.length < 4) return '****'
  return `${d.slice(0, 2)}****${d.slice(-2)}`
}

/** Nome mascarado por iniciais (ex.: "EMITENTE EXEMPLO" -> "E. E."). */
function maskNome(nome: string | null | undefined): string | null {
  const trimmed = (nome ?? '').trim()
  if (!trimmed) return null
  return trimmed
    .split(/\s+/)
    .map((w) => `${w.charAt(0).toUpperCase()}.`)
    .join(' ')
}

/** Erro resumido e sem CNPJ/CPF completo (máx. 200 caracteres). */
function resumirErro(erro: unknown): string | null {
  if (erro == null || erro === '') return null
  const s = String(erro)
    .replace(/\d{11,14}/g, (m) => maskDocumento(m) ?? '****')
    .replace(/\s+/g, ' ')
    .trim()
  return s ? s.slice(0, 200) : null
}

function numOrNull(v: unknown): number | null {
  if (v == null) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** Diferença maxNSU-ultNSU (>=0) via BigInt; null se algum cursor estiver ausente. */
function diffNsuPendente(
  ultNsu: string | null | undefined,
  maxNsu: string | null | undefined,
): number | null {
  if (ultNsu == null || maxNsu == null) return null
  try {
    const diff = BigInt(onlyDigits(maxNsu) || '0') - BigInt(onlyDigits(ultNsu) || '0')
    return Number(diff < 0n ? 0n : diff)
  } catch {
    return null
  }
}

function isCursorAhead(
  ultNsu: string | null | undefined,
  maxNsu: string | null | undefined,
): boolean {
  if (ultNsu == null || maxNsu == null) return false
  try {
    return BigInt(onlyDigits(ultNsu) || '0') > BigInt(onlyDigits(maxNsu) || '0')
  } catch {
    return false
  }
}

function countBy(values: string[]): Record<string, number> {
  const mapa = new Map<string, number>()
  for (const v of values) mapa.set(v, (mapa.get(v) ?? 0) + 1)
  const out: Record<string, number> = {}
  for (const k of [...mapa.keys()].sort()) out[k] = mapa.get(k) ?? 0
  return out
}

function contarPorDirecao(docs: DocResumo[]): PorDirecao {
  const por: PorDirecao = { ENTRADA: 0, SAIDA: 0, AMBAS: 0, INDETERMINADA: 0, total: docs.length }
  for (const d of docs) {
    const dir = (d.direcao ?? 'INDETERMINADA').toUpperCase()
    if (dir === 'ENTRADA' || dir === 'SAIDA' || dir === 'AMBAS') por[dir]++
    else por.INDETERMINADA++
  }
  return por
}

function colunasDaTabela(sqlite: SqliteDb, tabela: string): Set<string> {
  try {
    const rows = sqlite.prepare(`PRAGMA table_info(${tabela})`).all() as Array<{ name: string }>
    return new Set(rows.map((r) => r.name))
  } catch {
    return new Set()
  }
}

/**
 * Fallback pré-v36 (colunas novas ausentes): conta a direção por SQL direto
 * sobre as colunas de polo disponíveis, com a MESMA regra documentada em
 * shared/dfe-direcao.ts de forma aproximada — emitente ∈ referência⇒SAIDA;
 * dest/tomador ∈ referência⇒ENTRADA; ambos⇒AMBAS; sem <dest> e emitente
 * não-referência⇒entrada inferida da consulta (ENTRADA); senão
 * INDETERMINADA. Referência = documentos de clientes ∪ CNPJ consultado.
 * Não cobre autXML nem a regra de raiz-8 (limitação declarada do fallback);
 * o caminho principal é sempre a listagem enriquecida do docRepo.
 */
function contarPorDirecaoFallback(
  sqlite: SqliteDb,
  companyId: string,
  cnpjConsulta: string,
): PorDirecao | null {
  try {
    const cols = colunasDaTabela(sqlite, 'dfe_documents')
    if (!cols.has('chave_acesso')) return null
    const expr = (col: string, alias: string) =>
      cols.has(col) ? `${col} AS ${alias}` : `NULL AS ${alias}`
    const rows = sqlite
      .prepare(
        `SELECT ${expr('chave_acesso', 'chave')}, ${expr('emitente_cnpj', 'emitenteCnpj')}, ` +
          `${expr('destinatario_cnpj', 'destinatarioCnpj')}, ${expr('tomador_cnpj', 'tomadorCnpj')}, ` +
          `${expr('consulta_cnpj', 'consultaCnpj')} FROM dfe_documents WHERE company_id = ?`,
      )
      .all(companyId) as Array<Record<string, unknown>>
    const referencia = new Set<string>()
    const consultaDigits = onlyDigits(cnpjConsulta)
    if (consultaDigits) referencia.add(consultaDigits)
    try {
      const clientes = sqlite.prepare('SELECT document FROM clients').all() as Array<{
        document: string | null
      }>
      for (const c of clientes) {
        const d = onlyDigits(c.document)
        if (d) referencia.add(d)
      }
    } catch {
      // sem cadastro de clientes legível: referência fica só com o consultado
    }
    const str = (v: unknown): string => (typeof v === 'string' ? v : '')
    const por: PorDirecao = { ENTRADA: 0, SAIDA: 0, AMBAS: 0, INDETERMINADA: 0, total: rows.length }
    for (const row of rows) {
      const chave = onlyDigits(str(row.chave))
      const emitente =
        onlyDigits(str(row.emitenteCnpj)) || (chave.length >= 44 ? chave.slice(6, 20) : '')
      const consulta = onlyDigits(str(row.consultaCnpj)) || consultaDigits
      let entrada = onlyDigits(str(row.destinatarioCnpj)) || onlyDigits(str(row.tomadorCnpj))
      const emitEhRef = Boolean(emitente) && (referencia.has(emitente) || emitente === consulta)
      if (!entrada && consulta && !emitEhRef) entrada = consulta // inferida da consulta
      const entradaEhRef = Boolean(entrada) && (referencia.has(entrada) || entrada === consulta)
      if (emitEhRef && entradaEhRef && emitente !== entrada) por.AMBAS++
      else if (emitEhRef) por.SAIDA++
      else if (entradaEhRef) por.ENTRADA++
      else por.INDETERMINADA++
    }
    return por
  } catch {
    return null
  }
}

/**
 * Último log de coleta da empresa/ambiente/CNPJ consultado.
 * `dfe-sync-logs` (repo) só expõe `create()` — não há leitura —, então a
 * leitura é SQL direto via `sqlite.prepare` (mesmo padrão já usado p/
 * `clients` neste script), com PRAGMA p/ tolerar banco pré-v36: coluna
 * ausente vira `NULL` na saída (nunca quebra, nunca inventa 0).
 */
function lerUltimoLogColeta(
  sqlite: SqliteDb,
  companyId: string,
  cnpjConsulta: string,
  ambiente: string,
): Record<string, unknown> {
  const cols = colunasDaTabela(sqlite, 'dfe_sync_logs')
  if (cols.size === 0)
    return { disponivel: false, motivo: 'tabela dfe_sync_logs ausente neste banco' }
  const expr = (col: string, alias: string) =>
    cols.has(col) ? `${col} AS ${alias}` : `NULL AS ${alias}`
  const selectList = [
    expr('cstat', 'cStat'),
    expr('origem', 'origem'),
    expr('created_at', 'quando'),
    expr('ambiente', 'ambienteLog'),
    expr('cnpj_consulta', 'cnpjConsultaLog'),
    expr('service', 'service'),
    expr('recebidos', 'recebidos'),
    expr('docs_novos', 'docsNovos'),
    expr('docs_upgrade', 'docsUpgrade'),
    expr('duplicados', 'duplicados'),
    expr('quarentena', 'qtdQuarentena'),
    expr('qtd_documentos', 'qtdDocumentos'),
    expr('qtd_eventos', 'qtdEventos'),
    expr('qtd_entradas', 'qtdEntradas'),
    expr('qtd_saidas', 'qtdSaidas'),
    expr('ult_nsu_inicio', 'ultNsuInicio'),
    expr('ult_nsu_fim', 'ultNsuFim'),
    expr('erro', 'erro'),
  ].join(', ')
  const base = `SELECT ${selectList} FROM dfe_sync_logs WHERE company_id = ?`
  const order = ' ORDER BY created_at DESC, rowid DESC LIMIT 1'
  const tentativas: Array<{ sql: string; params: unknown[] }> = []
  if (cols.has('ambiente') && cols.has('cnpj_consulta')) {
    tentativas.push({
      sql: `${base} AND ambiente = ? AND cnpj_consulta = ?${order}`,
      params: [companyId, ambiente, cnpjConsulta],
    })
  }
  if (cols.has('ambiente')) {
    tentativas.push({ sql: `${base} AND ambiente = ?${order}`, params: [companyId, ambiente] })
  }
  tentativas.push({ sql: `${base}${order}`, params: [companyId] })
  tentativas.push({ sql: `${base} ORDER BY rowid DESC LIMIT 1`, params: [companyId] })
  for (const t of tentativas) {
    try {
      const row = sqlite.prepare(t.sql).get(...t.params) as Record<string, unknown> | undefined
      if (!row) continue
      return {
        disponivel: true,
        cStat: row.cStat ?? null,
        origem: row.origem ?? null,
        quando: row.quando ?? null,
        ambiente: row.ambienteLog ?? null,
        cnpjConsultaMascarado: maskDocumento(
          typeof row.cnpjConsultaLog === 'string' ? row.cnpjConsultaLog : null,
        ),
        service: row.service ?? null,
        recebidos: numOrNull(row.recebidos),
        docsNovos: numOrNull(row.docsNovos),
        docsUpgrade: numOrNull(row.docsUpgrade),
        duplicados: numOrNull(row.duplicados),
        qtdQuarentena: numOrNull(row.qtdQuarentena),
        qtdDocumentos: numOrNull(row.qtdDocumentos),
        qtdEventos: numOrNull(row.qtdEventos),
        qtdEntradas: numOrNull(row.qtdEntradas),
        qtdSaidas: numOrNull(row.qtdSaidas),
        ultNsuInicio: row.ultNsuInicio ?? null,
        ultNsuFim: row.ultNsuFim ?? null,
        erro: resumirErro(row.erro),
        colunasV36Presentes:
          cols.has('ambiente') &&
          cols.has('cnpj_consulta') &&
          cols.has('qtd_entradas') &&
          cols.has('qtd_saidas') &&
          cols.has('origem'),
      }
    } catch {
      // próxima tentativa (ex.: created_at ausente em banco muito antigo)
    }
  }
  return { disponivel: false, motivo: 'nenhum log de coleta encontrado para a empresa/ambiente' }
}

/** Quarentena ABERTA agrupada por reasonCode (repo real: inboxRepo.listQuarantined). */
function lerQuarentenaAberta(
  db: AppDb,
  sqlite: SqliteDb,
  companyId: string,
): {
  disponivel: boolean
  total: number | null
  porReasonCode: Array<{ reasonCode: string; total: number }>
  possivelTruncamento?: boolean
  motivo?: string
} {
  try {
    const itens = inboxRepo.listQuarantined(db, { companyId, status: 'open', limit: 5000 })
    const contagem = countBy(itens.map((i) => i.reasonCode || 'SEM_REASON_CODE'))
    const porReasonCode = Object.entries(contagem)
      .map(([reasonCode, total]) => ({ reasonCode, total }))
      .sort((a, b) => b.total - a.total || a.reasonCode.localeCompare(b.reasonCode))
    return {
      disponivel: true,
      total: itens.length,
      porReasonCode,
      // listQuarantined limita a 5000 itens: no teto, o total pode estar truncado.
      possivelTruncamento: itens.length >= 5000,
    }
  } catch {
    try {
      const cols = colunasDaTabela(sqlite, 'dfe_quarantine')
      if (!cols.has('reason_code')) {
        return {
          disponivel: false,
          total: null,
          porReasonCode: [],
          motivo: 'tabela dfe_quarantine/reason_code ausente neste banco',
        }
      }
      const rows = sqlite
        .prepare(
          "SELECT reason_code AS reasonCode, COUNT(*) AS total FROM dfe_quarantine WHERE company_id = ? AND status = 'open' GROUP BY reason_code",
        )
        .all(companyId) as Array<{ reasonCode: string | null; total: number }>
      const porReasonCode = rows
        .map((r) => ({ reasonCode: r.reasonCode || 'SEM_REASON_CODE', total: Number(r.total) }))
        .sort((a, b) => b.total - a.total || a.reasonCode.localeCompare(b.reasonCode))
      return {
        disponivel: true,
        total: porReasonCode.reduce((s, r) => s + r.total, 0),
        porReasonCode,
      }
    } catch {
      return {
        disponivel: false,
        total: null,
        porReasonCode: [],
        motivo: 'leitura de quarentena indisponível neste banco',
      }
    }
  }
}

function amostraMascarada(doc: DocResumo | undefined): Record<string, unknown> | null {
  if (!doc) return null
  return {
    direcao: doc.direcao ?? 'INDETERMINADA',
    chave: maskChave(doc.chaveAcesso),
    modelo: doc.modelo,
    tipo: doc.tipo,
    status: doc.status,
    emitente: {
      nomeMascarado: maskNome(doc.emitenteNome),
      documentoMascarado: maskDocumento(doc.emitenteCnpj),
    },
    destinatario: {
      nomeMascarado: maskNome(doc.destinatarioNome),
      documentoMascarado: maskDocumento(doc.destinatarioCnpj),
    },
    valor: doc.valorTotal,
    dataEmissao: doc.dataEmissao,
  }
}

/**
 * Monta a seção `empresas[]` a partir do estado logo APÓS a primeira
 * coleta (antes do reset p/ o teste de idempotência): é esse estado que
 * as equações relacionam com o último log da coleta, sem a contaminação
 * dos duplicados da segunda passada (que segue evidenciada nos campos
 * legados `fluxo.segundaConsultaMesmoLote`/`persistencia`).
 */
function montarEmpresa(args: {
  db: AppDb
  sqlite: SqliteDb
  companyId: string
  cnpj: string
  ambiente: string
  docs: DocResumo[]
  cursor: { ultNsu: string | null; maxNsu: string | null } | null
}): Record<string, unknown> {
  const { db, sqlite, companyId, cnpj, ambiente, docs, cursor } = args
  const cnpjDigits = onlyDigits(cnpj)

  let porDirecao: PorDirecao | null = null
  let fonteDirecao =
    'docRepo.listByCompanyAndModelo (enriquecida: resolveDfeDirecao + consultaCnpj)'
  try {
    porDirecao = contarPorDirecao(docs)
  } catch {
    porDirecao = contarPorDirecaoFallback(sqlite, companyId, cnpjDigits)
    fonteDirecao = 'fallback-sqlite-pre-v36 (colunas de polo + consulta; sem autXML/raiz-8)'
  }
  if (!porDirecao) {
    porDirecao = { ENTRADA: 0, SAIDA: 0, AMBAS: 0, INDETERMINADA: 0, total: docs.length }
    fonteDirecao = 'indisponivel'
  }

  const ultLog = lerUltimoLogColeta(sqlite, companyId, cnpjDigits, ambiente)
  const quarentena = lerQuarentenaAberta(db, sqlite, companyId)

  const ultNsu = cursor?.ultNsu ?? null
  const maxNsu = cursor?.maxNsu ?? null
  const pendente = diffNsuPendente(ultNsu, maxNsu)
  const ahead = isCursorAhead(ultNsu, maxNsu)

  // Equações (banco temporário do script nasce vazio: locais == aplicados).
  const somaDirecoes =
    porDirecao.ENTRADA + porDirecao.SAIDA + porDirecao.AMBAS + porDirecao.INDETERMINADA
  const logOk = ultLog.disponivel === true
  const recebidos = logOk ? numOrNull(ultLog.recebidos) : null
  const docsNovos = logOk ? numOrNull(ultLog.docsNovos) : null
  const docsUpgrade = logOk ? numOrNull(ultLog.docsUpgrade) : null
  const duplicados = logOk ? numOrNull(ultLog.duplicados) : null
  const qtdQuarentenaLog = logOk ? numOrNull(ultLog.qtdQuarentena) : null
  const qtdEventosLog = logOk ? numOrNull(ultLog.qtdEventos) : null
  const identidadeCompleta =
    recebidos != null &&
    docsNovos != null &&
    docsUpgrade != null &&
    duplicados != null &&
    qtdQuarentenaLog != null &&
    qtdEventosLog != null
  const somaDecomposicao = identidadeCompleta
    ? (docsNovos as number) +
      (docsUpgrade as number) +
      (qtdEventosLog as number) +
      (duplicados as number) +
      (qtdQuarentenaLog as number)
    : null
  const diferenca = recebidos != null ? recebidos - somaDirecoes : null
  const diferencaExplicavel =
    identidadeCompleta && diferenca != null
      ? (docsUpgrade as number) +
        (qtdEventosLog as number) +
        (duplicados as number) +
        (qtdQuarentenaLog as number)
      : null
  const qtdEntradasLog = logOk ? numOrNull(ultLog.qtdEntradas) : null
  const qtdSaidasLog = logOk ? numOrNull(ultLog.qtdSaidas) : null
  const entradasLocaisComAmbas = porDirecao.ENTRADA + porDirecao.AMBAS
  const saidasLocaisComAmbas = porDirecao.SAIDA + porDirecao.AMBAS

  const checagens = {
    cursorAtual: {
      ultNsu,
      maxNsu,
      pendente,
      drenado: pendente != null ? pendente === 0 && !ahead : null,
      cursorAhead: ahead,
    },
    alertaPendente:
      pendente != null && pendente > 0
        ? `PENDENTE>0: ultNSU<maxNSU (pendente=${pendente}) — coleta NAO drenada; repetir a coleta ate ultNsu==maxNsu`
        : pendente == null
          ? 'cursor ausente/ilegivel neste banco'
          : null,
    somaPorDirecaoDistinta: somaDirecoes,
    totalDocumentosLocais: porDirecao.total,
    somaDirecoesConfereTotalLocal: somaDirecoes === porDirecao.total,
    recebidosUltimoLog: recebidos,
    diferencaRecebidosMenosSomaDirecoes: diferenca,
    identidadeRecebidos: {
      confere:
        somaDecomposicao != null && recebidos != null ? recebidos === somaDecomposicao : null,
      somaDecomposicao: somaDecomposicao,
      decomposicao: {
        docsNovos,
        docsUpgrade,
        qtdEventos: qtdEventosLog,
        duplicados,
        qtdQuarentena: qtdQuarentenaLog,
      },
      formula: 'recebidos == docsNovos + docsUpgrade + qtdEventos + duplicados + qtdQuarentena',
    },
    reconciliacaoRecebidosVsLocais: {
      // Vale p/ o banco temporário do script (nasce vazio): soma das direcoes
      // locais == docsNovos, logo recebidos - soma == upgrade+eventos+dup+quarentena.
      confere:
        diferenca != null && diferencaExplicavel != null ? diferenca === diferencaExplicavel : null,
      diferencaEsperadaExplicavel: diferencaExplicavel,
      nota: 'Em base real pre-existente, comparar o DELTA entre antes/depois (docsNovos da rodada), nao o total local acumulado.',
    },
    direcaoUltimoLogVsLocais: {
      // qtdEntradas/qtdSaidas do log incluem AMBAS nos dois totais (dfe-sync).
      entradasLog: qtdEntradasLog,
      entradasLocaisComAmbas,
      confereEntradas: qtdEntradasLog != null ? qtdEntradasLog === entradasLocaisComAmbas : null,
      saidasLog: qtdSaidasLog,
      saidasLocaisComAmbas,
      confereSaidas: qtdSaidasLog != null ? qtdSaidasLog === saidasLocaisComAmbas : null,
    },
    saidaLocalZerada: porDirecao.SAIDA + porDirecao.AMBAS === 0,
    nota: 'instantaneo apos a 1a coleta; a 2a passada (idempotencia) consta nos campos legados fluxo/persistencia',
  }

  return {
    cnpjMascarado: maskDocumento(cnpj),
    cnpjConsultaMascarado: maskDocumento(cnpj),
    ambiente,
    cursor: {
      ultNsu,
      maxNsu,
      pendente,
      drenado: pendente != null ? pendente === 0 && !ahead : null,
      cursorAhead: ahead,
    },
    ultimoLogColeta: ultLog,
    documentosPorDirecao: porDirecao,
    documentosPorDirecaoFonte: fonteDirecao,
    documentosPorModelo: countBy(docs.map((d) => d.modelo || '??')),
    documentosPorStatus: countBy(docs.map((d) => d.status || '??')),
    documentosPorModeloStatus: countBy(docs.map((d) => `${d.modelo || '??'}/${d.status || '??'}`)),
    // dfe_documents nao persiste o schema XSD do docZip (so dfe_inbox_items/
    // dfe_quarantine tem schema_name, e o inbox nao guarda a chave p/ join).
    porSchema: 'nao-persistido',
    porSchemaNota:
      'schema XSD nao e persistido em dfe_documents; existe apenas em dfe_inbox_items.schema_name/dfe_quarantine.schema_name',
    quarentenaAbertaTotal: quarentena.total,
    quarentenaAbertaPorReasonCode: quarentena.porReasonCode,
    quarentenaLeitura: quarentena.disponivel
      ? { disponivel: true, possivelTruncamento: quarentena.possivelTruncamento ?? false }
      : { disponivel: false, motivo: quarentena.motivo ?? 'indisponivel' },
    amostrasMascaradas: {
      entrada: amostraMascarada(
        docs.find((d) => d.direcao === 'ENTRADA') ?? docs.find((d) => d.direcao === 'AMBAS'),
      ),
      saida: amostraMascarada(
        docs.find((d) => d.direcao === 'SAIDA') ?? docs.find((d) => d.direcao === 'AMBAS'),
      ),
    },
    checagens,
  }
}

function soapSimulado(): string {
  const chave = '35200112345678000199550010000000011000000019'
  const resNFe = `<?xml version="1.0"?><resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave}</chNFe><CNPJ>12345678000199</CNPJ><xNome>EMITENTE EXEMPLO</xNome><dhEmi>2026-01-15T10:00:00-03:00</dhEmi><vNF>123.45</vNF><cSitNFe>1</cSitNFe></resNFe>`
  const b64 = gzipSync(Buffer.from(resNFe)).toString('base64')
  return `<?xml version="1.0"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>1</tpAmb><cStat>138</cStat><xMotivo>Documento(s) localizado(s)</xMotivo><ultNSU>000000000000001</ultNSU><maxNSU>000000000000001</maxNSU><loteDistDFeInt><docZip NSU="000000000000001" schema="resNFe_v1.01.xsd">${b64}</docZip></loteDistDFeInt></retDistDFeInt></soap12:Body></soap12:Envelope>`
}

async function main(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfe-flow-'))
  const { db, sqlite, close } = createDatabase(path.join(dir, 'flow.db'))
  const existing = sqlite.prepare('select id from clients where document = ?').get(cnpj) as
    { id: string } | undefined
  const companyId =
    existing?.id ?? createClient(db, { name: 'EMPRESA TESTE DFE', document: cnpj, type: 'PJ' }).id

  const fetchImpl = simulado
    ? ((async () => new Response(soapSimulado(), { status: 200 })) as typeof fetch)
    : createMtlsFetch({
        pfx: fs.readFileSync(certPath as string),
        passphrase: passphrase as string,
      })
  const rootPath = path.join(dir, 'storage')
  const rawPath = path.join(dir, 'response.soap.xml')

  // Cursor por (cnpj, ambiente): todas as leituras/escritas abaixo passam o
  // ambiente do script (sem isso, homologacao lia/escrevia o cursor de producao).
  const before = nsuRepo.get(db, companyId, cnpj, ambiente)
  const first = await syncCompany(db, companyId, cnpj, ambiente, fetchImpl, rootPath, {
    origem: 'verify-dfe-flow',
  })
  if (first.raw) fs.writeFileSync(rawPath, first.raw)
  const afterFirst = nsuRepo.get(db, companyId, cnpj, ambiente)
  const docsAfterFirst = docRepo.listByCompanyAndModelo(db, companyId)

  // Instantâneo por empresa (cursor/log/direção/quarentena/equações) tirado
  // AQUI, após a 1a coleta e antes do reset de idempotência abaixo.
  const empresa = montarEmpresa({
    db,
    sqlite,
    companyId,
    cnpj,
    ambiente,
    docs: docsAfterFirst,
    cursor: afterFirst ? { ultNsu: afterFirst.ultNsu, maxNsu: afterFirst.maxNsu } : null,
  })

  // Idempotência: voltar ao NSU inicial e reprocessar o MESMO lote sem nova chamada à SEFAZ.
  nsuRepo.upsert(db, companyId, cnpj, { ultNsu: '000000000000000', status: 'idle' }, ambiente)
  const raw = fs.existsSync(rawPath) ? fs.readFileSync(rawPath, 'utf8') : ''
  // Manter apenas um docZip para evitar loop infinito no mock.
  const docRegex = /<docZip[^>]*>[\s\S]*?<\/docZip>/g
  const rawDocs = raw.match(docRegex) ?? []
  let reducedRaw = raw
  for (const doc of rawDocs.slice(1)) reducedRaw = reducedRaw.replace(doc, '')
  const mockFetch = (async () => new Response(reducedRaw, { status: 200 })) as typeof fetch
  const second = await syncCompany(db, companyId, cnpj, ambiente, mockFetch, rootPath, {
    origem: 'verify-dfe-flow',
  })
  const docsAfterSecond = docRepo.listByCompanyAndModelo(db, companyId)

  const sample = docsAfterFirst[0]
  const xmlExists = sample?.xmlPath ? fs.existsSync(path.join(rootPath, sample.xmlPath)) : false
  const xmlHashOk = sample?.xmlPath
    ? (await import('node:crypto'))
        .createHash('sha256')
        .update(fs.readFileSync(path.join(rootPath, sample.xmlPath)))
        .digest('hex') === sample.xmlHash
    : false

  const evidence = {
    executedAt: new Date().toISOString(),
    ambiente,
    simulado,
    cnpj: cnpj.replace(/^(\d{2})\d{4}(\d{4})\d{4}(\d{2})$/, '$1****$2****$3'),
    fluxo: {
      primeiraConsulta: {
        cStat: first.cStat,
        qtdDocumentos: first.qtdDocumentos,
        qtdEventos: first.qtdEventos,
        erro: first.erro ?? null,
      },
      segundaConsultaMesmoLote: {
        cStat: second.cStat,
        qtdDocumentos: second.qtdDocumentos,
        qtdEventos: second.qtdEventos,
        erro: second.erro ?? null,
      },
    },
    nsu: {
      ultNsuInicial: before?.ultNsu ?? '000000000000000',
      ultNsuAposPrimeira: afterFirst?.ultNsu ?? null,
      ultNsuAposSegunda: nsuRepo.get(db, companyId, cnpj, ambiente)?.ultNsu ?? null,
    },
    persistencia: {
      documentosAposPrimeira: docsAfterFirst.length,
      documentosAposSegunda: docsAfterSecond.length,
      duplicatas: docsAfterFirst.length - new Set(docsAfterFirst.map((d) => d.chaveAcesso)).size,
      status: [...new Set(docsAfterFirst.map((d) => d.status))],
      modelos: [...new Set(docsAfterFirst.map((d) => d.modelo))],
    },
    storage: {
      xmlGravado: xmlExists,
      hashConfere: xmlHashOk,
    },
    empresas: [empresa],
    amostra: sample
      ? {
          chave: maskChave(sample.chaveAcesso),
          modelo: sample.modelo,
          tipo: sample.tipo,
          status: sample.status,
          emitente: sample.emitenteNome,
          valor: sample.valorTotal,
          dataEmissao: sample.dataEmissao,
        }
      : null,
  }

  const pendenteEmpresa = (empresa.cursor as { pendente: number | null }).pendente
  if (pendenteEmpresa != null && pendenteEmpresa > 0) {
    console.warn(
      `ALERTA pendente>0 (pendente=${pendenteEmpresa}): ultNSU<maxNSU — coleta nao drenada, repetir ate ultNsu==maxNsu`,
    )
  }

  fs.mkdirSync(path.dirname(evidencePath), { recursive: true })
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n')
  console.log(JSON.stringify(evidence, null, 2))
  close()
}

void main()
