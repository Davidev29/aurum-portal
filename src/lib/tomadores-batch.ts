'use client'

/**
 * Lote de tomadores — parsing de planilha (CSV) no renderer.
 * O envio ao banco continua linha-a-linha via IPC (create), com relatório
 * por linha { linha, documento, status, erro }. XLSX é aceito como CSV
 * exportado; para .xlsx binário o usuário converte (orientação na UI).
 */

export interface TomadorLinha {
  linha: number
  nome: string
  documento: string
  email?: string
  telefone?: string
  cep?: string
  logradouro?: string
  numero?: string
  complemento?: string
  bairro?: string
  municipio?: string
  cMun?: string
  uf?: string
  observacao?: string
}

export interface TomadorLoteResultado {
  total: number
  criados: number
  duplicados: number
  falhas: number
  detalhes: Array<{
    linha: number
    documento: string
    status: 'criado' | 'duplicado' | 'falha'
    erro?: string
  }>
}

function splitCsvLine(line: string, sep: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"'
        i++
      } else {
        inQuotes = !inQuotes
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur.trim())
  return out.map((v) => v.replace(/^"|"$/g, '').trim())
}

const HEADER_MAP: Record<string, keyof TomadorLinha> = {
  nome: 'nome',
  'razão social': 'nome',
  'razao social': 'nome',
  'nome / razão social': 'nome',
  documento: 'documento',
  cpf: 'documento',
  cnpj: 'documento',
  'cpf/cnpj': 'documento',
  email: 'email',
  'e-mail': 'email',
  telefone: 'telefone',
  fone: 'telefone',
  cep: 'cep',
  logradouro: 'logradouro',
  rua: 'logradouro',
  numero: 'numero',
  número: 'numero',
  nro: 'numero',
  complemento: 'complemento',
  compl: 'complemento',
  bairro: 'bairro',
  municipio: 'municipio',
  município: 'municipio',
  cidade: 'municipio',
  cmun: 'cMun',
  'código ibge': 'cMun',
  'codigo ibge': 'cMun',
  uf: 'uf',
  estado: 'uf',
  observacao: 'observacao',
  observação: 'observacao',
  obs: 'observacao',
}

export function parseTomadoresCsv(text: string): TomadorLinha[] {
  const normalized = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
  const lines = normalized.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length < 2) return []
  const first = lines[0] ?? ''
  const sep = (first.match(/;/g) ?? []).length >= (first.match(/,/g) ?? []).length ? ';' : ','
  const headers = splitCsvLine(first, sep).map((h) => h.toLowerCase())
  const idx: Record<string, number> = {}
  headers.forEach((h, i) => {
    const key = HEADER_MAP[h]
    if (key && idx[key as string] === undefined) idx[key as string] = i
  })
  const out: TomadorLinha[] = []
  for (let li = 1; li < lines.length; li++) {
    const cols = splitCsvLine(lines[li] ?? '', sep)
    const get = (k: keyof TomadorLinha): string => {
      const i = idx[k as string]
      return i === undefined ? '' : (cols[i] ?? '').trim()
    }
    const nome = get('nome')
    const documento = get('documento')
    if (!nome && !documento) continue
    out.push({
      linha: li + 1,
      nome,
      documento,
      email: get('email') || undefined,
      telefone: get('telefone') || undefined,
      cep: get('cep')?.replace(/\D/g, '') || undefined,
      logradouro: get('logradouro') || undefined,
      numero: get('numero') || undefined,
      complemento: get('complemento') || undefined,
      bairro: get('bairro') || undefined,
      municipio: get('municipio') || undefined,
      cMun: get('cMun')?.replace(/\D/g, '') || undefined,
      uf: get('uf')?.toUpperCase() || undefined,
      observacao: get('observacao') || undefined,
    })
  }
  return out.slice(0, 5000)
}

/** Modelo de planilha para download. */
export function modeloTomadoresCsv(): string {
  return [
    'nome;documento;email;telefone;cep;logradouro;numero;complemento;bairro;municipio;cMun;uf;observacao',
    'Exemplo Ltda;12.345.678/0001-95;financeiro@exemplo.com.br;(11) 99999-0000;01310-100;Av. Paulista;1000;Sala 1;Bela Vista;São Paulo;3550308;SP;Cliente mensal',
  ].join('\n')
}
