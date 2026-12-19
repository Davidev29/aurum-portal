/**
 * Classificação única de erros da coleta DF-e (NF-e/NFC-e).
 *
 * Antes cada lane decidia retry × terminal por texto (`includes('656')`) e
 * conjuntos de cStat duplicados. Aqui a decisão é tipada e testável: a mesma
 * entrada produz a mesma classe, com backoff sugerido e ação em pt-BR.
 */

export type DfeErrorClasse =
  | 'TRANSIENTE'
  | 'THROTTLE'
  | 'SEM_ACESSO'
  | 'AUSENTE'
  | 'PERMANENTE'
  | 'SESSAO'
  | 'CERTIFICADO'
  | 'CAPTCHA'
  | 'DESCONHECIDO'

export interface DfeClassificacao {
  classe: DfeErrorClasse
  cstat: string | null
  /** Backoff sugerido em ms; null = não retentar automaticamente. */
  retryMs: number | null
  /** Não deve consumir tentativas para sempre (DLQ explícita). */
  terminal: boolean
  /** Interrompe o lote (bloqueio do serviço/cota). */
  stopBatch: boolean
  /** Texto humano, sem dados sensíveis. */
  acao: string
}

const MIN = 60_000
const HORA = 60 * MIN

interface Regra {
  classe: DfeErrorClasse
  retryMs: number | null
  terminal?: boolean
  stopBatch?: boolean
  acao: string
}

/** Tabela canônica de cStat (uma linha por código, sem duplicar em cada lane). */
const REGRAS_CSTAT: Record<string, Regra> = {
  '108': {
    classe: 'TRANSIENTE',
    retryMs: 15 * MIN,
    acao: 'Serviço paralisado momentaneamente; tentar de novo.',
  },
  '109': {
    classe: 'TRANSIENTE',
    retryMs: HORA,
    acao: 'Serviço paralisado sem previsão; aguardar.',
  },
  '137': {
    classe: 'AUSENTE',
    retryMs: 24 * HORA,
    acao: 'Documento ainda não disponível na distribuição.',
  },
  '138': {
    classe: 'DESCONHECIDO',
    retryMs: 5 * MIN,
    acao: 'Documento localizado; processar o lote.',
  },
  '215': {
    classe: 'PERMANENTE',
    retryMs: null,
    terminal: true,
    acao: 'Falha de schema: corrigir o envelope.',
  },
  '225': {
    classe: 'PERMANENTE',
    retryMs: null,
    terminal: true,
    acao: 'Falha de schema do lote: corrigir o XML.',
  },
  '217': {
    classe: 'AUSENTE',
    retryMs: 7 * 24 * HORA,
    acao: 'Chave inexistente no autorizador; rechecar depois.',
  },
  '472': {
    classe: 'CERTIFICADO',
    retryMs: 6 * HORA,
    acao: 'Certificado divergente do contribuinte.',
  },
  '588': {
    classe: 'PERMANENTE',
    retryMs: null,
    terminal: true,
    acao: 'Mensagem malformada: corrigir o envelope.',
  },
  '596': {
    classe: 'TRANSIENTE',
    retryMs: 24 * HORA,
    acao: 'Ciência fora do prazo; tentar confirmação.',
  },
  '618': {
    classe: 'SEM_ACESSO',
    retryMs: 72 * HORA,
    acao: 'NFC-e não é distribuível por chave; usar o portal.',
  },
  '632': {
    classe: 'SEM_ACESSO',
    retryMs: 30 * 24 * HORA,
    acao: 'Fora da janela de 90 dias da distribuição.',
  },
  '640': {
    classe: 'SEM_ACESSO',
    retryMs: 7 * 24 * HORA,
    acao: 'CNPJ consultado não tem permissão para esta nota.',
  },
  '641': {
    classe: 'SEM_ACESSO',
    retryMs: 48 * HORA,
    acao: 'Nota própria: a distribuição não entrega ao emitente.',
  },
  '653': {
    classe: 'PERMANENTE',
    retryMs: 7 * 24 * HORA,
    acao: 'Nota cancelada; conciliar o status.',
  },
  '654': {
    classe: 'PERMANENTE',
    retryMs: 7 * 24 * HORA,
    acao: 'Nota denegada; conciliar o status.',
  },
  '656': {
    classe: 'THROTTLE',
    retryMs: HORA,
    stopBatch: true,
    acao: 'Consumo indevido: aguardar a janela da SEFAZ.',
  },
  '730': {
    classe: 'TRANSIENTE',
    retryMs: 5 * MIN,
    acao: 'NSU fora da janela; reposicionar no NSUMin.',
  },
}

/** Classifica um cStat (com o motivo como desempate quando o código é genérico). */
export function classificarCStat(
  cStat: string | null | undefined,
  xMotivo?: string | null,
): DfeClassificacao {
  const codigo = String(cStat ?? '').trim()
  const regra = REGRAS_CSTAT[codigo]
  if (regra) {
    return {
      classe: regra.classe,
      cstat: codigo || null,
      retryMs: regra.retryMs,
      terminal: regra.terminal ?? false,
      stopBatch: regra.stopBatch ?? false,
      acao: regra.acao,
    }
  }
  const motivo = (xMotivo ?? '').toLowerCase()
  if (/consumo indevido|m[uú]ltiplas consultas/.test(motivo)) {
    return {
      classe: 'THROTTLE',
      cstat: codigo || null,
      retryMs: HORA,
      terminal: false,
      stopBatch: true,
      acao: 'Consumo indevido: aguardar a janela.',
    }
  }
  if (/captcha|rob[oô]/.test(motivo)) {
    return {
      classe: 'CAPTCHA',
      cstat: codigo || null,
      retryMs: null,
      terminal: false,
      stopBatch: true,
      acao: 'Captcha: intervenção humana necessária.',
    }
  }
  if (/sess[aã]o|login|autentica/.test(motivo)) {
    return {
      classe: 'SESSAO',
      cstat: codigo || null,
      retryMs: 10 * MIN,
      terminal: false,
      stopBatch: false,
      acao: 'Sessão expirada: reautenticar uma vez.',
    }
  }
  if (/certificado/.test(motivo)) {
    return {
      classe: 'CERTIFICADO',
      cstat: codigo || null,
      retryMs: 6 * HORA,
      terminal: false,
      stopBatch: false,
      acao: 'Problema de certificado: verificar o A1 vinculado.',
    }
  }
  return {
    classe: 'DESCONHECIDO',
    cstat: codigo || null,
    retryMs: HORA,
    terminal: false,
    stopBatch: false,
    acao: 'Erro não mapeado; retentar com backoff e registrar o código.',
  }
}

/** Classifica um HTTP de transporte (sem cStat). */
export function classificarHttp(
  httpStatus: number | null | undefined,
  retryAfterMs?: number | null,
): DfeClassificacao {
  const status = Number(httpStatus ?? 0)
  const base = { cstat: null as string | null }
  if (status === 401 || status === 403) {
    return {
      ...base,
      classe: 'SESSAO',
      retryMs: 10 * MIN,
      terminal: false,
      stopBatch: false,
      acao: 'Autenticação recusada: renovar a sessão uma vez.',
    }
  }
  if (status === 429) {
    return {
      ...base,
      classe: 'THROTTLE',
      retryMs: retryAfterMs ?? HORA,
      terminal: false,
      stopBatch: true,
      acao: 'Limite de consultas: aguardar a janela.',
    }
  }
  if (status === 408 || status >= 500) {
    return {
      ...base,
      classe: 'TRANSIENTE',
      retryMs: retryAfterMs ?? 15 * MIN,
      terminal: false,
      stopBatch: false,
      acao: 'Indisponibilidade do serviço; retentar.',
    }
  }
  if (status >= 400) {
    return {
      ...base,
      classe: 'PERMANENTE',
      retryMs: null,
      terminal: true,
      stopBatch: false,
      acao: 'Requisição recusada; corrigir antes de repetir.',
    }
  }
  return {
    ...base,
    classe: 'DESCONHECIDO',
    retryMs: 5 * MIN,
    terminal: false,
    stopBatch: false,
    acao: 'Resposta inesperada; registrar e retentar.',
  }
}
