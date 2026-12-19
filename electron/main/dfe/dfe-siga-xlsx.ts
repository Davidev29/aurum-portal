import { createHash } from 'node:crypto'
import { extractZipEntries } from './dfe-saida-ingest'

/**
 * Parser do XLSX exportado pelo SIGA/SEFAZ-CE (Informações Fiscais > NF-e/NFC-e,
 * visão EMISSOR), usado como **fonte de chaves de saída** para a fila do portal.
 *
 * Dois layouts conhecidos:
 *  - `indicadores`: resumo agregado mês×tipo (o "Baixar Tabela" da tela de
 *    Indicadores). NÃO contém chaves — 0 extraíveis por construção. Serve de
 *    oráculo de conciliação (contagem esperada por competência×situação).
 *  - `analitico`: listagem por documento (a calibrar contra a exportação real
 *    do SIGA). Extrai as chaves de 44 dígitos com DV módulo-11 válido.
 *
 * Fail-closed: layout desconhecido, coluna de chave ausente ou conjunto de
 * CNPJs emitentes vazio lança SigaXlsxError — nunca devolve "0 notas" por
 * planilha ilegível. O XLSX bruto nunca é persistido por este módulo (parse
 * em memória); quem chama guarda só sha256 + contagens.
 */

export class SigaXlsxError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'SigaXlsxError'
    this.code = code
  }
}

export type SigaSituacao = 'autorizada' | 'cancelada' | 'denegada' | 'desconhecida'

export interface SigaIndicadoresLinha {
  competencia: string
  tipo: string
  qtdEmitidas: number
  qtdAutorizadas: number
  qtdCanceladas: number
  qtdDenegadas: number
  valorAutorizadasCentavos: number | null
}

export interface SigaChaveExtraida {
  chaveAcesso: string
  modelo: '55' | '65'
  competencia: string
  emitenteCnpj: string
  numero: string
  serie: string
  situacao: SigaSituacao
  valorCentavos: number | null
  linhaOrigem: number
}

export interface SigaChaveRejeitada {
  linha: number
  motivo: string
  valorMascarado: string
}

export interface ParseSigaXlsxInput {
  bytes: Buffer
  nomeArquivo: string
  /** CNPJs (14d) que podem ser emitentes — chave de outra empresa é rejeitada. */
  cnpjsPermitidos: string[]
  /** Ano dos meses do layout Indicadores (o arquivo não traz o ano). */
  anoReferencia: number
  /** Filtro opcional de competência (AAAA-MM) da chave: fora vira rejeitada. */
  periodoIni?: string
  periodoFim?: string
  modelosAceitos?: Array<'55' | '65'>
  /** SAIDA (default) valida emitente; ENTRADA valida pelo escopo da unidade. */
  direcao?: 'SAIDA' | 'ENTRADA'
}

export interface ParseSigaXlsxResult {
  layout: 'indicadores' | 'analitico'
  arquivo: { nome: string; bytes: number; sha256: string }
  chavesUnicas: SigaChaveExtraida[]
  ocorrencias: number
  duplicadas: number
  rejeitadas: SigaChaveRejeitada[]
  indicadores?: SigaIndicadoresLinha[]
  diagnosticos: string[]
}

/** DV módulo-11 da chave de acesso (43 dígitos base → DV esperado). */
export function dvEsperadoChave(base43: string): number {
  let soma = 0
  let peso = 2
  for (let i = base43.length - 1; i >= 0; i -= 1) {
    soma += Number(base43[i]) * peso
    peso = peso === 9 ? 2 : peso + 1
  }
  const resto = soma % 11
  return resto < 2 ? 0 : 11 - resto
}

export function chaveNFeDVValido(chave: string): boolean {
  if (!/^\d{44}$/.test(chave)) return false
  return dvEsperadoChave(chave.slice(0, 43)) === Number(chave[43])
}

export function mascararChave(chave: string): string {
  const d = chave.replace(/\D/g, '')
  if (d.length < 8) return '***'
  return `${d.slice(0, 4)}…${d.slice(-4)}`
}

// ---------------------------------------------------------------------------
// OOXML mínimo (sem nova dependência): reusa o leitor ZIP já endurecido.
// Suporta inlineStr (exportador POI do SIGA), sharedStrings e células
// numéricas (marcadas p/ rejeitar chave vinda como número — perde precisão).
// ---------------------------------------------------------------------------

interface Celula {
  valor: string
  numerica: boolean
}

function desescaparXml(texto: string): string {
  return texto
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function normalizarTexto(texto: string): string {
  return texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function indiceColuna(ref: string): number {
  const letras = ref.replace(/[^A-Za-z]/g, '').toUpperCase()
  let idx = 0
  for (const ch of letras) idx = idx * 26 + (ch.charCodeAt(0) - 64)
  return Math.max(0, idx - 1)
}

function textosDe(fragmento: string): string {
  const partes: string[] = []
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(fragmento)) !== null) partes.push(desescaparXml(m[1] ?? ''))
  return partes.join('')
}

interface Planilha {
  linhas: Map<number, Map<number, Celula>>
}

function lerPlanilha(sheetXml: string, sharedStrings: string[]): Planilha {
  const linhas = new Map<number, Map<number, Celula>>()
  const reRow = /<row\b([^>]*)>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  let sequencial = 0
  while ((rowMatch = reRow.exec(sheetXml)) !== null) {
    sequencial += 1
    const attrs = rowMatch[1] ?? ''
    const rAttr = attrs.match(/\br="(\d+)"/)
    const numLinha = rAttr ? Number(rAttr[1]) : sequencial
    const celulas = new Map<number, Celula>()
    const reCell = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = reCell.exec(rowMatch[2] ?? '')) !== null) {
      const cAttrs = cellMatch[1] ?? ''
      const inner = cellMatch[2] ?? ''
      const ref = cAttrs.match(/\br="([A-Za-z]+\d+)"/)?.[1]
      if (!ref) continue
      const tipo = cAttrs.match(/\bt="([^"]+)"/)?.[1] ?? ''
      let celula: Celula
      if (tipo === 'inlineStr') {
        celula = { valor: textosDe(inner), numerica: false }
      } else if (tipo === 's') {
        const idx = Number(inner.replace(/<[^>]+>/g, '').trim())
        celula = { valor: sharedStrings[idx] ?? '', numerica: false }
      } else if (tipo === 'str') {
        celula = { valor: desescaparXml(inner.replace(/<[^>]+>/g, '')), numerica: false }
      } else {
        const bruto = inner.replace(/<[^>]+>/g, '').trim()
        celula = { valor: bruto, numerica: bruto !== '' }
      }
      celulas.set(indiceColuna(ref), celula)
    }
    if (celulas.size > 0) linhas.set(numLinha, celulas)
  }
  return { linhas }
}

function lerSharedStrings(xml: string | undefined): string[] {
  if (!xml) return []
  const vals: string[] = []
  const reSi = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let m: RegExpExecArray | null
  while ((m = reSi.exec(xml)) !== null) vals.push(textosDe(m[1] ?? ''))
  return vals
}

function celulaTexto(linha: Map<number, Celula> | undefined, col: number): Celula | null {
  return linha?.get(col) ?? null
}

/** Valor monetário pt-BR ("1.234,56", "-", "") → centavos inteiros. */
export function valorPtBrParaCentavos(bruto: string | null | undefined): number | null {
  if (bruto == null) return null
  const t = bruto.trim()
  if (t === '' || t === '-') return null
  const limpo = t
    .replace(/[R$\s]/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '')
    .replace(',', '.')
  const n = Number(limpo)
  if (!Number.isFinite(n)) return null
  return Math.round(n * 100)
}

function inteiroDe(bruto: string | undefined): number {
  const n = parseInt((bruto ?? '').replace(/\D/g, ''), 10)
  return Number.isFinite(n) ? n : 0
}

const MESES: Record<string, number> = {
  janeiro: 1,
  jan: 1,
  fevereiro: 2,
  fev: 2,
  marco: 3,
  mar: 3,
  abril: 4,
  abr: 4,
  maio: 5,
  mai: 5,
  junho: 6,
  jun: 6,
  julho: 7,
  jul: 7,
  agosto: 8,
  ago: 8,
  setembro: 9,
  set: 9,
  outubro: 10,
  out: 10,
  novembro: 11,
  nov: 11,
  dezembro: 12,
  dez: 12,
}

function situacaoDe(bruto: string): SigaSituacao {
  const t = normalizarTexto(bruto)
  if (t.includes('deneg')) return 'denegada'
  if (t.includes('cancel')) return 'cancelada'
  if (t.includes('autoriz')) return 'autorizada'
  return 'desconhecida'
}

const PRECEDENCIA_SITUACAO: Record<SigaSituacao, number> = {
  cancelada: 3,
  autorizada: 2,
  desconhecida: 1,
  denegada: 0,
}

/**
 * Faz o parse completo (nunca parcial): em layout analítico, qualquer linha
 * inválida vai para `rejeitadas` com motivo; o chamador só enfileira o que
 * passou por todas as validações.
 */
export function parseSigaXlsx(input: ParseSigaXlsxInput): ParseSigaXlsxResult {
  const permitidos = new Set(
    (input.cnpjsPermitidos ?? [])
      .map((c) => c.replace(/\D/g, ''))
      .filter((c) => /^\d{14}$/.test(c)),
  )
  if (permitidos.size === 0) {
    throw new SigaXlsxError(
      'cnpjs-permitidos-ausentes',
      'Nenhum CNPJ emitente permitido informado para validar as chaves do SIGA.',
    )
  }
  const sha256 = createHash('sha256').update(input.bytes).digest('hex')
  const base = {
    arquivo: { nome: input.nomeArquivo, bytes: input.bytes.length, sha256 },
    chavesUnicas: [] as SigaChaveExtraida[],
    ocorrencias: 0,
    duplicadas: 0,
    rejeitadas: [] as SigaChaveRejeitada[],
    diagnosticos: [] as string[],
  }

  let entries
  try {
    entries = extractZipEntries(Buffer.from(input.bytes))
  } catch (err) {
    throw new SigaXlsxError('xlsx-invalido', `XLSX do SIGA ilegível: ${(err as Error).message}`)
  }
  const porNome = new Map(entries.map((e) => [e.name, e.data]))
  const sheetXmlEntry =
    entries.find((e) => /worksheets\/sheet1\.xml$/i.test(e.name)) ??
    entries.find((e) => /worksheets\/[^/]+\.xml$/i.test(e.name))
  if (!sheetXmlEntry) {
    throw new SigaXlsxError('xlsx-sem-planilha', 'XLSX do SIGA sem aba de planilha.')
  }
  const shared = lerSharedStrings(porNome.get('xl/sharedStrings.xml')?.toString('utf8'))
  const planilha = lerPlanilha(sheetXmlEntry.data.toString('utf8'), shared)
  const numerosLinha = [...planilha.linhas.keys()].sort((a, b) => a - b)
  if (numerosLinha.length === 0) {
    throw new SigaXlsxError('xlsx-vazio', 'XLSX do SIGA sem linhas de dados.')
  }
  const linhaCabecalhoNum = numerosLinha[0]!
  const linhaCabecalho = planilha.linhas.get(linhaCabecalhoNum)!
  const colunas: Array<{ col: number; texto: string; norm: string }> = []
  for (const [col] of [...linhaCabecalho.entries()].sort((a, b) => a[0] - b[0])) {
    const texto = celulaTexto(linhaCabecalho, col)?.valor ?? ''
    colunas.push({ col, texto, norm: normalizarTexto(texto) })
  }
  const acharColuna = (pred: (norm: string) => boolean): number | null =>
    colunas.find((c) => pred(c.norm))?.col ?? null

  const ehIndicadores =
    acharColuna((n) => n === 'qtd nf-e emitidas' || n === 'qtd nf-e emitidas autorizadas') !== null

  if (ehIndicadores) {
    const cMes = acharColuna((n) => n === 'mes')
    const cTipo = acharColuna((n) => n === 'tipo')
    const cEmit = acharColuna((n) => n === 'qtd nf-e emitidas')
    const cAut = acharColuna((n) => n === 'qtd nf-e emitidas autorizadas')
    const cCan = acharColuna((n) => n === 'qtd nf-e emitidas canceladas')
    const cDen = acharColuna((n) => n === 'qtd nf-e emitidas denegadas')
    const cValAut = acharColuna((n) => n === 'valor r$ nf-e emitidas autorizadas')
    const indicadores: SigaIndicadoresLinha[] = []
    for (const num of numerosLinha.slice(1)) {
      const linha = planilha.linhas.get(num)
      const mesNome = cMes != null ? (celulaTexto(linha, cMes)?.valor ?? '') : ''
      const mes = MESES[normalizarTexto(mesNome)]
      if (!mes) continue
      const val = (col: number | null): string | undefined =>
        col != null ? (celulaTexto(linha, col)?.valor ?? undefined) : undefined
      indicadores.push({
        competencia: `${input.anoReferencia}-${String(mes).padStart(2, '0')}`,
        tipo: cTipo != null ? (celulaTexto(linha, cTipo)?.valor ?? '') : '',
        qtdEmitidas: inteiroDe(val(cEmit)),
        qtdAutorizadas: inteiroDe(val(cAut)),
        qtdCanceladas: inteiroDe(val(cCan)),
        qtdDenegadas: inteiroDe(val(cDen)),
        valorAutorizadasCentavos: valorPtBrParaCentavos(val(cValAut)),
      })
    }
    return {
      ...base,
      layout: 'indicadores',
      indicadores,
      diagnosticos: [...base.diagnosticos, 'sem-coluna-chave'],
    }
  }

  // Layout analítico: coluna de chave por alias "chave…".
  const cChave = acharColuna((n) => n.includes('chave'))
  if (cChave == null) {
    const encontrados = colunas
      .map((c) => c.texto)
      .filter(Boolean)
      .join(' | ')
    throw new SigaXlsxError(
      'coluna-chave-nao-encontrada',
      `Exportação do SIGA sem coluna de chave de acesso. Cabeçalhos: ${encontrados || '(nenhum)'}`,
    )
  }
  const cSituacao = acharColuna(
    (n) => n.includes('situacao') || n.includes('status') || n.includes('condicao'),
  )
  const cValor = acharColuna((n) => n.startsWith('valor'))
  const modelosAceitos = new Set(input.modelosAceitos ?? ['55', '65'])
  const porChave = new Map<string, SigaChaveExtraida>()
  const diagnosticos = [...base.diagnosticos]
  let ocorrencias = 0
  let duplicadas = 0
  const rejeitadas: SigaChaveRejeitada[] = []

  for (const num of numerosLinha.slice(1)) {
    const linha = planilha.linhas.get(num)
    const celulaChave = celulaTexto(linha, cChave)
    if (!celulaChave || celulaChave.valor.trim() === '') continue
    // Cabeçalho repetido no meio do arquivo: pula e conta como diagnóstico.
    if (
      normalizarTexto(celulaChave.valor) ===
      normalizarTexto(linhaCabecalho.get(cChave)?.valor ?? '')
    ) {
      diagnosticos.push('cabecalho-repetido-ignorado')
      continue
    }
    ocorrencias += 1
    const rejeitar = (motivo: string): void => {
      rejeitadas.push({ linha: num, motivo, valorMascarado: mascararChave(celulaChave.valor) })
    }
    if (celulaChave.numerica) {
      rejeitar('chave-numerica')
      continue
    }
    const chave = celulaChave.valor.replace(/\D/g, '')
    if (chave.length !== 44) {
      rejeitar('tamanho')
      continue
    }
    if (!chaveNFeDVValido(chave)) {
      rejeitar('dv-invalido')
      continue
    }
    const modelo = chave.slice(20, 22)
    if (modelo !== '55' && modelo !== '65') {
      rejeitar('modelo-nao-aceito')
      continue
    }
    if (!modelosAceitos.has(modelo as '55' | '65')) {
      rejeitar('modelo-nao-solicitado')
      continue
    }
    const aa = chave.slice(2, 4)
    const mm = chave.slice(4, 6)
    const mesNum = Number(mm)
    if (mesNum < 1 || mesNum > 12) {
      rejeitar('competencia-invalida')
      continue
    }
    const competencia = `20${aa}-${mm}`
    if (
      (input.periodoIni && competencia < input.periodoIni) ||
      (input.periodoFim && competencia > input.periodoFim)
    ) {
      rejeitar('fora-do-periodo')
      continue
    }
    const emitenteCnpj = chave.slice(6, 20)
    // ENTRADA: o emitente é o fornecedor, não a empresa. O escopo da consulta
    // (/unidades/{cnpj}) já limita ao contribuinte; a posse final é validada
    // na ingestão do XML (polos reais). SAIDA mantém o gate do emitente.
    if (input.direcao !== 'ENTRADA' && !permitidos.has(emitenteCnpj)) {
      rejeitar('emitente-divergente')
      continue
    }
    const situacaoBruta = cSituacao != null ? (celulaTexto(linha, cSituacao)?.valor ?? '') : ''
    const situacao = situacaoBruta ? situacaoDe(situacaoBruta) : 'desconhecida'
    const extraida: SigaChaveExtraida = {
      chaveAcesso: chave,
      modelo: modelo as '55' | '65',
      competencia,
      emitenteCnpj,
      numero: chave.slice(25, 34).replace(/^0+(?=\d)/, ''),
      serie: chave.slice(22, 25),
      situacao,
      valorCentavos:
        cValor != null ? valorPtBrParaCentavos(celulaTexto(linha, cValor)?.valor) : null,
      linhaOrigem: num,
    }
    const existente = porChave.get(chave)
    if (existente) {
      duplicadas += 1
      if (PRECEDENCIA_SITUACAO[situacao] > PRECEDENCIA_SITUACAO[existente.situacao]) {
        if (existente.situacao !== 'desconhecida' && situacao !== 'desconhecida') {
          diagnosticos.push('situacao-conflitante')
        }
        porChave.set(chave, { ...extraida, linhaOrigem: existente.linhaOrigem })
      }
      continue
    }
    porChave.set(chave, extraida)
  }

  return {
    layout: 'analitico',
    arquivo: base.arquivo,
    chavesUnicas: [...porChave.values()],
    ocorrencias,
    duplicadas,
    rejeitadas,
    diagnosticos,
  }
}

export interface ParseSigaItensInput {
  itens: Array<Record<string, unknown>>
  /** CNPJs (14d) que podem ser emitentes — chave de outra empresa é rejeitada. */
  cnpjsPermitidos: string[]
  periodoIni?: string
  periodoFim?: string
  modelosAceitos?: Array<'55' | '65'>
  /** SAIDA (default) valida emitente; ENTRADA valida pelo escopo da unidade. */
  direcao?: 'SAIDA' | 'ENTRADA'
}

/**
 * Parse da listagem por documento (`/documentos-fiscais/<modelo>/itens`).
 *
 * O formato JSON da SPA não é versionado: em vez de fixar nomes de campo,
 * varre cada item e reconhece a chave de acesso pelo próprio valor (44
 * dígitos) e a situação pelos campos vizinhos. As validações são as mesmas do
 * XLSX: DV módulo-11, modelo aceito, competência no período e emitente na
 * lista permitida. Zero chaves devolve diagnóstico, nunca exceção (um mês
 * pode legitimamente não ter notas).
 */
export function parseSigaItens(input: ParseSigaItensInput): ParseSigaXlsxResult {
  const permitidos = new Set(
    (input.cnpjsPermitidos ?? [])
      .map((c) => c.replace(/\D/g, ''))
      .filter((c) => /^\d{14}$/.test(c)),
  )
  if (permitidos.size === 0) {
    throw new SigaXlsxError(
      'cnpjs-permitidos-ausentes',
      'Nenhum CNPJ emitente permitido informado para validar as chaves do SIGA.',
    )
  }
  const json = JSON.stringify(input.itens)
  const sha256 = createHash('sha256').update(json).digest('hex')
  const modelosAceitos = new Set(input.modelosAceitos ?? ['55', '65'])
  const porChave = new Map<string, SigaChaveExtraida>()
  const rejeitadas: SigaChaveRejeitada[] = []
  const diagnosticos: string[] = ['layout-json-itens']
  let ocorrencias = 0
  let duplicadas = 0
  let linha = 0

  const situacaoDoObjeto = (obj: Record<string, unknown>): string => {
    const partes: string[] = []
    for (const [campo, valor] of Object.entries(obj)) {
      if (typeof valor !== 'string') continue
      if (/situacao|status|condicao|cancel|deneg|resultado/i.test(campo)) partes.push(valor)
    }
    return partes.join(' ')
  }
  const valorDoObjeto = (obj: Record<string, unknown>): string | null => {
    for (const [campo, valor] of Object.entries(obj)) {
      if (typeof valor === 'string' && /valor|vlr/i.test(campo)) return valor
      if (typeof valor === 'number' && /valor|vlr/i.test(campo)) return String(valor)
    }
    return null
  }

  const visitar = (valor: unknown): void => {
    if (Array.isArray(valor)) {
      for (const item of valor) visitar(item)
      return
    }
    if (!valor || typeof valor !== 'object') return
    const obj = valor as Record<string, unknown>
    linha += 1
    for (const v of Object.values(obj)) {
      // Número com 15+ dígitos perde precisão no JSON: nunca pode virar chave.
      if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) >= 1e15) {
        ocorrencias += 1
        rejeitadas.push({
          linha,
          motivo: 'chave-numerica',
          valorMascarado: mascararChave(String(v)),
        })
        continue
      }
      if (typeof v !== 'string') continue
      const digitos = v.replace(/\D/g, '')
      if (digitos.length !== 44 || v.length > 60) continue
      ocorrencias += 1
      const rejeitar = (motivo: string): void => {
        rejeitadas.push({ linha, motivo, valorMascarado: mascararChave(digitos) })
      }
      if (!chaveNFeDVValido(digitos)) {
        rejeitar('dv-invalido')
        continue
      }
      const modelo = digitos.slice(20, 22)
      if (modelo !== '55' && modelo !== '65') {
        rejeitar('modelo-nao-aceito')
        continue
      }
      if (!modelosAceitos.has(modelo as '55' | '65')) {
        rejeitar('modelo-nao-solicitado')
        continue
      }
      const mesNum = Number(digitos.slice(4, 6))
      if (mesNum < 1 || mesNum > 12) {
        rejeitar('competencia-invalida')
        continue
      }
      const competencia = `20${digitos.slice(2, 4)}-${digitos.slice(4, 6)}`
      if (
        (input.periodoIni && competencia < input.periodoIni) ||
        (input.periodoFim && competencia > input.periodoFim)
      ) {
        rejeitar('fora-do-periodo')
        continue
      }
      const emitenteCnpj = digitos.slice(6, 20)
      // ENTRADA: emitente é o fornecedor; o gate é o escopo da unidade e a
      // validação final de posse na ingestão. SAIDA mantém o gate atual.
      if (input.direcao !== 'ENTRADA' && !permitidos.has(emitenteCnpj)) {
        rejeitar('emitente-divergente')
        continue
      }
      const situacaoBruta = situacaoDoObjeto(obj)
      const situacao = situacaoBruta ? situacaoDe(situacaoBruta) : 'desconhecida'
      const extraida: SigaChaveExtraida = {
        chaveAcesso: digitos,
        modelo: modelo as '55' | '65',
        competencia,
        emitenteCnpj,
        numero: digitos.slice(25, 34).replace(/^0+(?=\d)/, ''),
        serie: digitos.slice(22, 25),
        situacao,
        valorCentavos: valorPtBrParaCentavos(valorDoObjeto(obj)),
        linhaOrigem: linha,
      }
      const existente = porChave.get(digitos)
      if (existente) {
        duplicadas += 1
        if (PRECEDENCIA_SITUACAO[situacao] > PRECEDENCIA_SITUACAO[existente.situacao]) {
          porChave.set(digitos, { ...extraida, linhaOrigem: existente.linhaOrigem })
        }
        continue
      }
      porChave.set(digitos, extraida)
    }
    for (const v of Object.values(obj)) visitar(v)
  }

  for (const item of input.itens) visitar(item)
  if (ocorrencias === 0) diagnosticos.push('json-sem-chaves')

  return {
    layout: 'analitico',
    arquivo: { nome: 'itens-json', bytes: Buffer.byteLength(json), sha256 },
    chavesUnicas: [...porChave.values()],
    ocorrencias,
    duplicadas,
    rejeitadas,
    diagnosticos,
  }
}
