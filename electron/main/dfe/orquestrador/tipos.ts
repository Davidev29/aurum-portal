import type { DfeErrorClasse } from '../dfe-error-classification'

/**
 * Contratos do orquestrador autônomo da coleta de saída.
 *
 * Nada aqui toca banco, rede ou relógio: são tipos e regras puras que a
 * política e os especialistas usam. A máquina de estados é a fonte única das
 * transições permitidas (ver docs/estudos/ORQUESTRADOR_AUTONOMO_COLETA_SAIDA.md).
 */

export type CasoTipo = 'chave' | 'competencia'

export type CasoEstado =
  | 'novo'
  | 'em_coleta'
  | 'aguardando_janela'
  | 'xml_recebido'
  | 'ingerido'
  | 'conciliado'
  | 'divergente'
  | 'quarentena'
  | 'recuperado'
  | 'estacionado'
  | 'resolvido'
  | 'fundido'
  | 'cancelado'

export const ESTADOS_TERMINAIS: readonly CasoEstado[] = ['resolvido', 'fundido', 'cancelado']

export function estadoEhTerminal(estado: CasoEstado): boolean {
  return ESTADOS_TERMINAIS.includes(estado)
}

/**
 * Transições permitidas. `resolvido` não sai daqui: reabertura é ato do dono,
 * auditado, e nunca decisão do sistema (invariante I13).
 */
const TRANSICOES: Record<CasoEstado, readonly CasoEstado[]> = {
  novo: ['em_coleta', 'aguardando_janela', 'estacionado', 'fundido', 'cancelado'],
  em_coleta: [
    'xml_recebido',
    'aguardando_janela',
    'recuperado',
    'quarentena',
    'estacionado',
    'cancelado',
  ],
  aguardando_janela: ['em_coleta', 'estacionado', 'cancelado'],
  recuperado: ['em_coleta', 'estacionado', 'cancelado'],
  xml_recebido: ['ingerido', 'quarentena', 'estacionado', 'cancelado'],
  ingerido: ['conciliado', 'divergente', 'estacionado', 'cancelado'],
  conciliado: ['resolvido', 'divergente', 'estacionado', 'cancelado'],
  divergente: ['em_coleta', 'estacionado', 'cancelado'],
  quarentena: ['estacionado', 'em_coleta', 'cancelado'],
  estacionado: ['em_coleta', 'cancelado'],
  resolvido: [],
  fundido: [],
  cancelado: [],
}

export function podeTransitar(de: CasoEstado, para: CasoEstado): boolean {
  return TRANSICOES[de].includes(para)
}

export function transicoesDe(estado: CasoEstado): readonly CasoEstado[] {
  return TRANSICOES[estado]
}

/**
 * Ordem de avanço do caso. Estados laterais (`estacionado`,
 * `aguardando_janela`, `recuperado`) não provam posse de documento e podem
 * reentrar em `em_coleta`; os estados abaixo de posse de XML são os que nunca
 * podem regredir.
 */
const ORDEM_ESTADO: Record<CasoEstado, number> = {
  novo: 0,
  em_coleta: 1,
  aguardando_janela: 1,
  recuperado: 1,
  estacionado: 1,
  quarentena: 3,
  xml_recebido: 3,
  ingerido: 4,
  divergente: 4,
  conciliado: 5,
  resolvido: 6,
  fundido: 6,
  cancelado: 6,
}

/** Estados que afirmam um documento já recebido: não podem voltar a coletar. */
const ESTADOS_COM_DOCUMENTO: ReadonlySet<CasoEstado> = new Set([
  'xml_recebido',
  'ingerido',
  'conciliado',
])

/**
 * A transição `de → para` abandona um estado de posse de documento e volta a
 * um estado anterior? Terminal e `estacionado` explícito nunca contam como
 * regressão: fechar e estacionar são decisões auditadas, não perda de estado.
 */
export function estadoRegride(de: CasoEstado, para: CasoEstado): boolean {
  if (de === para) return false
  if (!ESTADOS_COM_DOCUMENTO.has(de)) return false
  if (para === 'estacionado' || estadoEhTerminal(para)) return false
  return ORDEM_ESTADO[para] < ORDEM_ESTADO[de]
}

/**
 * Caminho mais curto entre dois estados pela máquina (BFS). O despachante usa
 * para aplicar um desfecho sem pular etapa: `resolvido` a partir de
 * `em_coleta` percorre xml_recebido → ingerido → conciliado → resolvido.
 */
export function caminhoMaisCurto(de: CasoEstado, para: CasoEstado): CasoEstado[] | null {
  if (de === para) return [de]
  const fila: CasoEstado[][] = [[de]]
  const vistos = new Set<CasoEstado>([de])
  while (fila.length > 0) {
    const caminho = fila.shift()!
    const atual = caminho[caminho.length - 1]!
    for (const proximo of TRANSICOES[atual]) {
      if (vistos.has(proximo)) continue
      const novo = [...caminho, proximo]
      if (proximo === para) return novo
      vistos.add(proximo)
      fila.push(novo)
    }
  }
  return null
}

/** Identidade estável do caso: tipo + empresa + ambiente + fato fiscal. */
export function identidadeCaso(input: {
  tipo: CasoTipo
  companyId: string
  ambiente: string
  chaveAcesso?: string | null
  modelo?: string | null
  competencia?: string | null
  direcao?: string | null
}): string {
  if (input.tipo === 'chave') {
    return `chave:${input.companyId}:${input.ambiente}:${input.chaveAcesso ?? ''}`
  }
  return `competencia:${input.companyId}:${input.ambiente}:${input.modelo ?? ''}:${
    input.competencia ?? ''
  }:${input.direcao ?? 'SAIDA'}`
}

// ---------------------------------------------------------------------------
// Especialistas
// ---------------------------------------------------------------------------

export type EspecialistaId =
  | 'sessao-siga'
  | 'coleta-competencias'
  | 'oraculo-conciliacao'
  | 'aquisicao-xml'
  | 'reparador-sessao'
  | 'reparador-contrato'
  | 'censo-erros'
  | 'guardiao-integridade'
  | 'reconciliador'
  | 'verificacao-status'
  | 'verificador'

export type DimensaoOrcamento = 'sefaz' | 'svrs' | 'siga' | 'certificado' | 'empresa'

export interface ReservaOrcamento {
  dimensao: DimensaoOrcamento
  chave: string
  n: number
}

export interface ContextoAcao {
  agora: Date
  prazoMs: number
  sinalAborto: AbortSignal
  /** Token de fencing do lease de certificado. Toda escrita valida o token. */
  lease: { token: number; certificadoId: string; dono: string }
}

export type Desfecho =
  | { tipo: 'resolvido'; evidencia: string; motivo?: string }
  | { tipo: 'progresso'; proximoEm: string; motivo?: string }
  | { tipo: 'aguardar'; motivo: string; proximoEm: string }
  | { tipo: 'delegar'; para: EspecialistaId; motivo: string }
  | { tipo: 'estacionar'; motivo: string; recheckEm: string }
  | { tipo: 'falha'; classe: DfeErrorClasse; erro: string }

export interface CasoResumo {
  id: string
  tipo: CasoTipo
  companyId: string
  ambiente: string
  chaveAcesso: string | null
  modelo: string | null
  competencia: string | null
  direcao: string | null
  estado: CasoEstado
  tentativas: number
  versao: number
}

export interface FatosDoCaso {
  caso: CasoResumo
  agoraMs: number
  documento: {
    status: string
    xmlPath: string | null
    /** Hash gravado do XML; ausente = projeção antiga sem prova. */
    xmlHash?: string | null
    /** Emitente projetado do documento (posse). */
    emitenteCnpj?: string | null
  } | null
  filaChave: { status: string; attempts: number; nextRetryAt: string | null } | null
  competencia: { status: string; attempts: number; nextRetryAt: string | null } | null
  statusCheck: { situacao: string; proximaConsultaAt: string | null } | null
  ultimaFalha: { classe: DfeErrorClasse; motivo: string } | null
  janela: { bloqueadoAte: string | null; cotaRestante: number | null }
  leaseLivre: boolean
  censoAberto: number
  /** CNPJ efetivamente consultado (âncora/certificado) para a cota SEFAZ. */
  cnpjConsulta: string | null
  /** IP público atual para a cota SVRS; null = desconhecido (conservador). */
  ipPortal: string | null
  /** Certificado que será usado na ativação (chave do lease). */
  certificadoId: string | null
  /** Último evento da trilha do caso (roteamento e diagnóstico). */
  ultimaAcao?: { agente: string; acao: string; desfecho: string } | null
}

export type Despacho =
  | {
      tipo: 'executar'
      agente: EspecialistaId
      motivo: string
      reservas: ReservaOrcamento[]
    }
  | { tipo: 'aguardar'; motivo: string; proximoEm: string }
  | { tipo: 'estacionar'; motivo: string; recheckEm: string }
  | { tipo: 'resolver'; motivo: string }

export interface Especialista {
  id: EspecialistaId
  versao: string
  podeAgir(fatos: FatosDoCaso): boolean
  agir(fatos: FatosDoCaso, contexto: ContextoAcao): Promise<Desfecho>
}

/** Máximo de delegações encadeadas dentro de uma ativação. */
export const MAX_DELEGACOES = 3

/** Vocabulário fechado de desfechos persistidos na trilha. */
export const DESFECHOS_PERSISTIDOS: readonly Desfecho['tipo'][] = [
  'resolvido',
  'progresso',
  'aguardar',
  'delegar',
  'estacionar',
  'falha',
]
