import { FILES_ANCHOR_MIN_RATIO, MANDATE_ID_MAX } from '@shared/constants'
import type { AnchorBbox, AttentionReason, DocumentAnchor } from '@shared/types'

/**
 * Geometria pura do editor de âncoras (plano §7.1 / D19).
 *
 * Coordenadas em memória são normalizadas 0..1 na página NÃO rotacionada
 * (mesmo espaço dos bboxes extraídos pelo worker). A conversão para a tela
 * aplica `/Rotate` e o zoom; a conversão inversa desfaz os dois. Assim, zoom,
 * pan e rotação nunca alteram o template.
 */

export type PageRotation = 0 | 90 | 180 | 270

export interface PageView {
  /** Largura exibida da página em px lógicos, antes do zoom. */
  width: number
  /** Altura exibida da página em px lógicos, antes do zoom. */
  height: number
  zoom: number
  /** /Rotate normalizado do pdf.js. */
  rotation?: PageRotation
}

export interface Point {
  x: number
  y: number
}

export interface ScreenRect extends Point {
  width: number
  height: number
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Identidade estável da âncora dentro do template (página + campo). */
export function anchorKey(anchor: Pick<DocumentAnchor, 'page' | 'fieldName'>): string {
  return `${anchor.page}:${anchor.fieldName}`
}

/** Normaliza um ponto 0..1 → ponto exibido 0..1 (sentido horário). */
export function rotateNormPoint(point: Point, rotation: PageRotation = 0): Point {
  switch (rotation) {
    case 90:
      return { x: 1 - point.y, y: point.x }
    case 180:
      return { x: 1 - point.x, y: 1 - point.y }
    case 270:
      return { x: point.y, y: 1 - point.x }
    default:
      return { x: point.x, y: point.y }
  }
}

/** Normaliza um ponto exibido 0..1 → ponto 0..1 da página original. */
export function unrotateNormPoint(point: Point, rotation: PageRotation = 0): Point {
  switch (rotation) {
    case 90:
      return { x: point.y, y: 1 - point.x }
    case 180:
      return { x: 1 - point.x, y: 1 - point.y }
    case 270:
      return { x: 1 - point.y, y: point.x }
    default:
      return { x: point.x, y: point.y }
  }
}

/** px relativos ao canvas → normalizado (desfaz zoom e /Rotate). */
export function screenToNorm(point: Point, view: PageView): Point {
  const width = Math.max(1, view.width)
  const height = Math.max(1, view.height)
  const zoom = view.zoom > 0 ? view.zoom : 1
  return unrotateNormPoint(
    { x: point.x / (width * zoom), y: point.y / (height * zoom) },
    view.rotation ?? 0,
  )
}

/** normalizado → px relativos ao canvas (aplica /Rotate e zoom). */
export function normToScreen(bbox: AnchorBbox, view: PageView): ScreenRect {
  const a = rotateNormPoint({ x: bbox.x, y: bbox.y }, view.rotation ?? 0)
  const b = rotateNormPoint({ x: bbox.x + bbox.width, y: bbox.y + bbox.height }, view.rotation ?? 0)
  const zoom = view.zoom > 0 ? view.zoom : 1
  const x = Math.min(a.x, b.x) * view.width * zoom
  const y = Math.min(a.y, b.y) * view.height * zoom
  return {
    x,
    y,
    width: Math.abs(b.x - a.x) * view.width * zoom,
    height: Math.abs(b.y - a.y) * view.height * zoom,
  }
}

/**
 * Clamp amigável: mantém a região dentro da página e respeita o mínimo real
 * de 0,05% (1 caractere) sem deixar de existir quando o usuário arrasta
 * para fora dos limites.
 */
export function clampBbox(bbox: AnchorBbox): AnchorBbox {
  const width = clamp(bbox.width, FILES_ANCHOR_MIN_RATIO, 1)
  const height = clamp(bbox.height, FILES_ANCHOR_MIN_RATIO, 1)
  return {
    x: clamp(bbox.x, 0, 1 - width),
    y: clamp(bbox.y, 0, 1 - height),
    width,
    height,
  }
}

/** Arrastar da direita para esquerda/de baixo para cima nunca gera retângulo inválido. */
export function normalizeDrag(start: Point, end: Point): AnchorBbox {
  return clampBbox({
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  })
}

/** Move a região por deltas normalizados (Setas = 1%, Shift+Setas = 10%). */
export function nudgeBbox(bbox: AnchorBbox, dx: number, dy: number): AnchorBbox {
  return clampBbox({ ...bbox, x: bbox.x + dx, y: bbox.y + dy })
}

/**
 * Redimensiona por uma das 8 alças. `keepAspect` (Shift) e `fromCenter`
 * (Alt) são opcionais — o padrão é totalmente livre (D19).
 */
export function resizeBbox(
  original: AnchorBbox,
  handle: ResizeHandle,
  delta: Point,
  options: { keepAspect?: boolean; fromCenter?: boolean } = {},
): AnchorBbox {
  let left = original.x
  let top = original.y
  let right = original.x + original.width
  let bottom = original.y + original.height

  if (handle.includes('w')) left += delta.x
  if (handle.includes('e')) right += delta.x
  if (handle.includes('n')) top += delta.y
  if (handle.includes('s')) bottom += delta.y

  if (options.fromCenter) {
    if (handle.includes('w')) left -= delta.x
    if (handle.includes('e')) right += delta.x
    if (handle.includes('n')) top -= delta.y
    if (handle.includes('s')) bottom += delta.y
  }

  // Arrasto negativo: os lados cruzaram → inverte o lado fixo.
  if (right < left) [left, right] = [right, left]
  if (bottom < top) [top, bottom] = [bottom, top]

  let width = right - left
  let height = bottom - top
  if (options.keepAspect && original.width > 0 && original.height > 0) {
    const ratio = original.width / original.height
    if (Math.abs(delta.x) > Math.abs(delta.y)) height = width / ratio
    else width = height * ratio
    if (handle.includes('n')) top = bottom - height
    else bottom = top + height
    if (handle.includes('w')) left = right - width
    else right = left + width
  }

  return clampBbox({ x: left, y: top, width, height })
}

/** Regiões grandes leem todo o texto dentro (estratégia padrão region-text). */
export function isWideRegion(bbox: AnchorBbox): boolean {
  return bbox.width >= 0.35 || bbox.height >= 0.35
}

/** Área relativa — usada no aria-label e no aviso de região ampla. */
export function regionLabel(bbox: AnchorBbox): string {
  return `${Math.round(bbox.width * 100)}% × ${Math.round(bbox.height * 100)}%`
}

/* ---------------------------------------------------------------------------
 * Contratos de UI puros (strings e mapeamento motivo → ação). Vivem aqui para
 * que testes unitários não precisem carregar o renderer / `window`.
 * ------------------------------------------------------------------------- */

/** Textos do plano §9.4 — ponto único de verdade para UI e testes. */
export const FILES_UI_STRINGS = {
  moduleTitle: 'Arquivos e Automação Documental',
  rootDirectory: 'Diretório raiz dos arquivos',
  validateRoot: 'Validar e salvar diretório',
  importTemplate: 'Importar modelo de documento',
  dragToMark: 'Arraste para marcar o campo',
  addAnchor: 'Adicionar âncora',
  confirmMove: 'Confirmar movimentação',
  undoMove: 'Desfazer movimentação',
  ambiguousCompetence: 'Encontrei mais de uma competência possível. Escolha a correta:',
  unchanged: 'O arquivo não foi alterado. Nenhuma movimentação foi realizada.',
  onBehalf: (client: string) =>
    `Você está acessando os arquivos de ${client} em seu nome. Esta ação será registrada.`,
  organized: 'Arquivo organizado. A prova de entrega é o recibo/protocolo do portal.',
  sessionClosed: 'Sessão encerrada por inatividade.',
  readyTitle: (count: number) => `Prontos para protocolar (${count})`,
  attentionTitle: (count: number) => `Atenção necessária (${count})`,
  protocol: 'Protocolar',
  protocolAll: (count: number) => `Protocolar todos os ${count}`,
  conflict: 'Já existe protocolo para esta competência. O que deseja fazer?',
  replace: 'Substituir',
  complement: 'Complementar',
  keep: 'Manter atual',
  wideRegion: 'Região ampla — ler todo o texto dentro',
  noText: 'Nenhum texto detectado — reposicione ou marque como âncora por região',
  moduleUnavailable: 'Módulo de arquivos indisponível nesta instalação.',
} as const

export type AttentionActionKey =
  | 'parameterize'
  | 'chooseCompetence'
  | 'informCompetence'
  | 'review'
  | 'discard'
  | 'informProtocol'
  | 'downloadWithoutProtocol'
  | 'conflict'
  | 'merge'
  | 'keepAsCopy'
  | 'ignore'
  | 'viewReason'
  | 'removeQueue'

export interface AttentionAction {
  key: AttentionActionKey
  label: string
  secondary?: string
}

/** Mapeamento fechado motivo → ação (plano §7.3.2). */
export const ATTENTION_ACTIONS: Record<AttentionReason, AttentionAction> = {
  'no-template': { key: 'parameterize', label: 'Parametrizar', secondary: 'Usar outro template' },
  'template-mismatch': {
    key: 'parameterize',
    label: 'Parametrizar',
    secondary: 'Usar outro template',
  },
  'ambiguous-competence': { key: 'chooseCompetence', label: 'Escolher competência' },
  'missing-competence': { key: 'informCompetence', label: 'Informar competência' },
  'invalid-month': { key: 'informCompetence', label: 'Informar competência' },
  'low-confidence': { key: 'review', label: 'Conferir', secondary: 'Descartar para staging' },
  'protocol-missing': {
    key: 'informProtocol',
    label: 'Informar protocolo',
    secondary: 'Baixar sem protocolo',
  },
  'protocol-exists': {
    key: 'conflict',
    label: 'Substituir',
    secondary: 'Complementar / Manter atual',
  },
  duplicate: { key: 'merge', label: 'Mesclar ao existente', secondary: 'Manter como (2)' },
  encrypted: { key: 'viewReason', label: 'Ver motivo', secondary: 'Remover da fila' },
  corrupt: { key: 'viewReason', label: 'Ver motivo', secondary: 'Remover da fila' },
}

export const ATTENTION_LABELS: Record<AttentionReason, string> = {
  'no-template': 'Sem template',
  'template-mismatch': 'Layout diferente',
  'ambiguous-competence': 'Competência ambígua',
  'missing-competence': 'Competência ausente',
  'invalid-month': 'Mês inválido',
  'low-confidence': 'Baixa confiança',
  'protocol-missing': 'Protocolo ausente',
  'protocol-exists': 'Já existe protocolo',
  duplicate: 'Duplicado',
  encrypted: 'Criptografado',
  corrupt: 'Corrompido',
}

export function attentionAction(reason: AttentionReason | null | undefined): AttentionAction {
  return (reason && ATTENTION_ACTIONS[reason]) || { key: 'review', label: 'Conferir' }
}

/** Converte `MM.AAAA` (digitação do operador) para a competência canônica AAAA-MM. */
export function parseCompetenceBr(value: string): string | null {
  const match = /^\s*(0[1-9]|1[0-2])\s*[./-]\s*((?:19|20)\d{2})\s*$/.exec(value)
  if (!match) return null
  return `${match[2]}-${match[1]}`
}

export function formatCompetenceBr(competence: string): string {
  const [year, month] = competence.split('-')
  return year && month ? `${month}.${year}` : competence
}

const FRIENDLY_ERRORS: Record<string, string> = {
  VALIDATION: 'Confira os dados informados e tente novamente.',
  NOT_FOUND: 'O arquivo não foi encontrado no diretório configurado.',
  CONFLICT: 'O arquivo foi alterado por outra operação. Nada foi movido.',
  UNAVAILABLE: FILES_UI_STRINGS.moduleUnavailable,
  FORBIDDEN: 'É necessário desbloquear o cofre para acessar os arquivos.',
  PROTOCOL_CONFLICT: FILES_UI_STRINGS.conflict,
  AUTO_PROTOCOL_DISABLED: 'O protocolo automático está desligado para este cliente/obrigação.',
  MANDATE_REQUIRED: 'Não há mandato registrado para este cliente.',
  ANCHOR_INVALID_REGION: FILES_UI_STRINGS.noText,
  FILE_TOO_LARGE: 'O arquivo ultrapassa o limite de 50 MB.',
  ENCRYPTED_PDF: 'Este PDF está criptografado e não pode ser processado.',
  WORKER_TIMEOUT: 'A leitura demorou demais. Tente novamente.',
  OUTSIDE_ROOT: 'O caminho está fora do diretório raiz permitido.',
  TEMPLATE_MISMATCH: 'O layout do documento é diferente do modelo parametrizado.',
}

function codeOf(error: unknown): string | null {
  if (error instanceof Error) {
    const maybe = error as Error & { code?: string }
    if (typeof maybe.code === 'string' && maybe.code) return maybe.code
    if (error.name && error.name !== 'Error') return error.name
  }
  return null
}

export function friendlyFileError(error: unknown): string {
  const code = codeOf(error)
  return (code && FRIENDLY_ERRORS[code]) || 'Não foi possível concluir a operação.'
}

/* ---------------------------------------------------------------------------
 * Mandato e auto-protocol por par cliente/obligação (decisão 28/nov/2026).
 * ------------------------------------------------------------------------- */

export const MANDATE_UI_STRINGS = {
  title: 'Mandato para esta obrigação',
  mandateId: 'Identificador do mandato',
  finalidade: 'Finalidade',
  consentAt: 'Data do consentimento',
  save: 'Salvar mandato',
  deactivate: 'Desativar mandato',
  active: 'Mandato ativo',
  inactive: 'Mandato desativado',
  missing: 'Sem mandato — é necessária conferência',
  autoProtocol: 'Protocolar direto',
  inherited: 'Herda o padrão global',
  disabled: 'Conferência obrigatória',
  required: 'Sem mandato válido, o documento vai para “Atenção necessária”.',
  auditNote: 'O salvamento e a desativação são registrados na auditoria.',
} as const

export type MandateUiState = 'active' | 'inactive' | 'missing'

export function mandateUiState(mandate: { active: boolean } | null | undefined): MandateUiState {
  if (!mandate) return 'missing'
  return mandate.active ? 'active' : 'inactive'
}

export function mandateStateLabel(state: MandateUiState): string {
  switch (state) {
    case 'active':
      return MANDATE_UI_STRINGS.active
    case 'inactive':
      return MANDATE_UI_STRINGS.inactive
    default:
      return MANDATE_UI_STRINGS.missing
  }
}

/** Badge do cartão verde: 1 clique quando o par habilita o protocolo direto. */
export function autoProtocolLabel(
  setting: { enabled: boolean } | null | undefined,
  globalDefault = true,
): string {
  if (setting) return setting.enabled ? '1 clique' : 'Conferência'
  return globalDefault ? 'Herda o padrão global' : 'Conferência'
}

/** Validação amigável do identificador de mandato antes de chamar o IPC. */
export function validateMandateId(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return 'Informe o identificador do mandato.'
  if (trimmed.length > MANDATE_ID_MAX) {
    return `O identificador deve ter no máximo ${MANDATE_ID_MAX} caracteres.`
  }
  if ([...trimmed].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))
    return 'O identificador contém caracteres inválidos.'
  return null
}

/** Data de consentimento em ISO (AAAA-MM-DD ou datetime); vazia é permitida. */
export function validateConsentAt(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = new Date(trimmed)
  if (Number.isNaN(parsed.getTime())) return 'Informe uma data válida.'
  return null
}
