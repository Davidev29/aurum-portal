/**
 * Sanitizador da borda de persistência do orquestrador.
 *
 * Nada que venha de portal, sessão ou certificado chega cru ao censo, à
 * evidência ou ao log: segredos são removidos, documentos fiscais são
 * mascarados e o texto é truncado. O objetivo é preservar o suficiente para
 * diagnosticar sem vazar credencial, chave ou dado pessoal.
 */

/** Campos cujo valor nunca é persistido, comparados sem caixa, `-` ou `_`. */
export const CAMPOS_SENSIVEIS: readonly string[] = [
  'authorization',
  'bearer',
  'cookie',
  'set-cookie',
  'x-xsrf-token',
  'password',
  'senha',
  'pfx',
  'chave_privada',
  'token',
  'sessionid',
  'jsessionid',
]

const MAX_TEXTO_PADRAO = 500
const PROFUNDIDADE_MAXIMA = 6
const MAX_ITENS_VETOR = 200

function normalizarNomeCampo(nome: string): string {
  return nome.toLowerCase().replace(/[\s_-]+/g, '')
}

const CAMPOS_SENSIVEIS_NORMALIZADOS = new Set(CAMPOS_SENSIVEIS.map(normalizarNomeCampo))

function campoSensivel(nome: string): boolean {
  return CAMPOS_SENSIVEIS_NORMALIZADOS.has(normalizarNomeCampo(nome))
}

function somenteDigitos(texto: string): string {
  return texto.replace(/\D+/g, '')
}

/** Mantém só as bordas do documento: reconhece sem permitir reuso. */
function mascararDocumento(digitos: string, inicio: number, fim: number): string {
  if (digitos.length <= inicio + fim) return '[documento]'
  return `${digitos.slice(0, inicio)}****${digitos.slice(-fim)}`
}

/**
 * Remove segredos e mascara documentos em texto livre. O resultado nunca passa
 * de `max` caracteres (reticências contam no limite; padrão 500).
 */
export function sanitizarTexto(texto: string, max = MAX_TEXTO_PADRAO): string {
  const bruto = typeof texto === 'string' ? texto : String(texto ?? '')
  const limpo = bruto
    // Blocos PEM (PFX, chave privada, certificado): o conteúdo inteiro some.
    .replace(/-----BEGIN [^-\r\n]+-----[\s\S]*?-----END [^-\r\n]+-----/g, '[CONTEUDO-REDACTED]')
    // Cabeçalhos de autenticação e cookies valem até o fim da linha.
    .replace(/\b((?:proxy-)?authorization)\s*[:=]\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(/\b((?:set-)?cookie)\s*[:=]\s*[^\r\n]+/gi, '$1: [REDACTED]')
    // Pares senha/segredo = valor, com ou sem aspas.
    .replace(
      /\b(password|passwd|pwd|senha|secret|segredo)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      '$1=[REDACTED]',
    )
    // Tokens nomeados de sessão/CSRF que aparecem soltos no texto.
    .replace(
      /\b(x-xsrf-token|xsrf-token|access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?id|jsessionid)\s*[:=]\s*[^\s,;&]+/gi,
      '$1=[REDACTED]',
    )
    // Bearer solto no meio da mensagem.
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    // Caminho de partição persistente do Electron.
    .replace(/persist:[^\s"'<>]+/gi, 'persist:[REDACTED]')
    // Blobs base64 gigantes (PFX cru, corpo de resposta, imagem).
    .replace(/[A-Za-z0-9+/]{120,}={0,2}/g, '[BLOB]')
    // Chave de acesso (44) formatada em grupos de 4: 6 primeiros + 6 últimos.
    .replace(/\b(?:\d{4}[\s.]?){10}\d{4}\b/g, (trecho) =>
      mascararDocumento(somenteDigitos(trecho), 6, 6),
    )
    // Chave de acesso crua.
    .replace(/\b\d{44}\b/g, (trecho) => mascararDocumento(trecho, 6, 6))
    // CNPJ formatado ou cru: 2 primeiros + 2 últimos.
    .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, (trecho) =>
      mascararDocumento(somenteDigitos(trecho), 2, 2),
    )
    .replace(/\b\d{14}\b/g, (trecho) => mascararDocumento(trecho, 2, 2))
    // CPF formatado ou cru: 2 primeiros + 2 últimos.
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, (trecho) =>
      mascararDocumento(somenteDigitos(trecho), 2, 2),
    )
    .replace(/\b\d{11}\b/g, (trecho) => mascararDocumento(trecho, 2, 2))

  const limite = Number.isFinite(max) ? Math.floor(max) : MAX_TEXTO_PADRAO
  if (limite <= 0) return ''
  return limpo.length > limite ? `${limpo.slice(0, limite - 1)}…` : limpo
}

/**
 * Sanitiza um detalhe arbitrário (objeto, vetor, erro, binário) para
 * persistência. Nunca lança: referência circular vira `[circular]`,
 * profundidade excessiva vira `[profundidade-maxima]` e falha de leitura vira
 * `[indisponivel]`.
 */
export function sanitizarDetalhe(valor: unknown, maxTexto = MAX_TEXTO_PADRAO): unknown {
  try {
    return sanitizarValor(valor, new WeakSet<object>(), 0, maxTexto)
  } catch {
    return '[detalhe-indisponivel]'
  }
}

function sanitizarValor(
  valor: unknown,
  vistos: WeakSet<object>,
  profundidade: number,
  maxTexto: number,
): unknown {
  if (valor === null || valor === undefined) return valor
  const tipo = typeof valor
  if (tipo === 'string') return sanitizarTexto(valor as string, maxTexto)
  if (tipo === 'number' || tipo === 'boolean') return valor
  if (tipo === 'bigint') return sanitizarTexto(String(valor), maxTexto)
  if (tipo !== 'object') return `[${tipo}]`

  if (profundidade >= PROFUNDIDADE_MAXIMA) return '[profundidade-maxima]'

  const objeto = valor as object
  if (vistos.has(objeto)) return '[circular]'
  vistos.add(objeto)
  try {
    if (objeto instanceof Date) {
      return Number.isNaN(objeto.getTime())
        ? '[data-invalida]'
        : sanitizarTexto(objeto.toISOString(), maxTexto)
    }
    if (objeto instanceof Error) {
      return { nome: objeto.name, mensagem: sanitizarTexto(objeto.message, maxTexto) }
    }
    if (objeto instanceof ArrayBuffer) return `[binario ${objeto.byteLength} bytes]`
    if (ArrayBuffer.isView(objeto)) return `[binario ${objeto.byteLength} bytes]`
    if (Array.isArray(objeto)) {
      const itens = objeto
        .slice(0, MAX_ITENS_VETOR)
        .map((item) => sanitizarValor(item, vistos, profundidade + 1, maxTexto))
      if (objeto.length > MAX_ITENS_VETOR) itens.push(`[+${objeto.length - MAX_ITENS_VETOR} itens]`)
      return itens
    }

    const entradas: [string, unknown][] = []
    for (const chave of Object.keys(objeto)) {
      if (campoSensivel(chave)) {
        entradas.push([chave, '[REDACTED]'])
        continue
      }
      try {
        entradas.push([
          chave,
          sanitizarValor(
            (objeto as Record<string, unknown>)[chave],
            vistos,
            profundidade + 1,
            maxTexto,
          ),
        ])
      } catch {
        entradas.push([chave, '[indisponivel]'])
      }
    }
    return Object.fromEntries(entradas)
  } finally {
    vistos.delete(objeto)
  }
}
