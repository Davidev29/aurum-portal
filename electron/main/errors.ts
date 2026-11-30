import { ZodError } from 'zod'
import { FILE_ERROR_CODES, type FileErrorCode } from '../../shared/constants'

export type AppErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FORBIDDEN'
  | 'UNAVAILABLE'
  | 'CERTIFICATE_INVALID'
  | 'CERTIFICATE_MISSING'
  | 'CERTIFICATE_NOT_INSTALLED'
  | 'CERTIFICATE_EXPIRED'
  | 'CREDENTIAL_MISSING'
  | 'SESSION_LIMIT'
  | 'VAULT_UNAVAILABLE'
  // Módulo de arquivos (aditivo — códigos anteriores intactos).
  | 'ANCHOR_INVALID_REGION'
  | 'PROTOCOL_CONFLICT'
  | 'AUTO_PROTOCOL_DISABLED'
  | 'MANDATE_REQUIRED'
  | 'INTERNAL'

export class AppError extends Error {
  constructor(
    public readonly code: AppErrorCode,
    message: string,
    public readonly userMessage = message,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export function asAppError(error: unknown): AppError {
  if (error instanceof AppError) return error
  if (error instanceof ZodError) {
    const message = error.issues
      .map((issue) => issue.message)
      .filter(Boolean)
      .join('; ')
    const userMessage = message || 'Dados invalidos. Verifique os campos e tente novamente.'
    return new AppError('VALIDATION', userMessage, userMessage)
  }
  // Erros de domínio do módulo PDF (CmsError/TsaError/SignPdfError ou
  // mensagens equivalentes vindas do worker) devem ser fail-closed com
  // mensagem útil, não INTERNAL genérico.
  const name = error instanceof Error ? error.name : ''
  const rawMessage = error instanceof Error ? error.message : 'Erro inesperado'
  const message = rawMessage.slice(0, 500)
  if (name === 'CmsError' || name === 'TsaError' || name === 'SignPdfError') {
    if (name === 'TsaError' || /tsa|carimbo de tempo|TimeStamp/i.test(message)) {
      return new AppError('UNAVAILABLE', message, message)
    }
    if (
      /senha do pfx|pfx.*corrompid|nao contem.*chave|nao contem certificado|associar o certificado/i.test(
        message,
      )
    ) {
      return new AppError('CERTIFICATE_INVALID', message, message)
    }
    if (/vencido/i.test(message)) {
      return new AppError('CERTIFICATE_EXPIRED', message, message)
    }
    return new AppError('VALIDATION', message, message)
  }
  // Worker devolve apenas string; mapear por conteúdo para não perder contexto.
  if (/tsa|carimbo de tempo|TimeStamp|12 s/i.test(message)) {
    return new AppError('UNAVAILABLE', message, message)
  }
  if (/senha do pfx|pfx.*corrompid|chave privada rsa/i.test(message)) {
    return new AppError('CERTIFICATE_INVALID', message, message)
  }
  if (/certificado vencido/i.test(message)) {
    return new AppError('CERTIFICATE_EXPIRED', message, message)
  }
  if (
    /pdf protegido|pdf.*corrompid|nao foi possivel ler o pdf|pdf sem paginas|pagina.*fora do documento|posicao do carimbo|pdf vazio|50 mb/i.test(
      message,
    )
  ) {
    return new AppError('VALIDATION', message, message)
  }
  if (/tempo esgotado|encerrou inesperadamente|resposta invalida do assinador/i.test(message)) {
    return new AppError('UNAVAILABLE', message, message)
  }
  return new AppError('INTERNAL', message, 'Nao foi possivel concluir a operacao.')
}

/**
 * Erro de domínio do módulo de arquivos. O código estável vai em
 * `details.code` (contrato §4.2) e o `AppErrorCode` classify a resposta IPC
 * sem alterar o comportamento dos handlers existentes.
 */
export function fileAppError(
  code: FileErrorCode | AppErrorCode,
  message: string,
  userMessageOrDetails?: string | Record<string, unknown>,
  extraDetails?: Record<string, unknown>,
): AppError {
  const isDomainCode = (FILE_ERROR_CODES as readonly string[]).includes(code)
  const category: AppErrorCode = isDomainCode
    ? code === 'PROTOCOL_CONFLICT' || code === 'DUPLICATE_JOB'
      ? 'CONFLICT'
      : code === 'AUTO_PROTOCOL_DISABLED' ||
          code === 'MANDATE_REQUIRED' ||
          code === 'CONFIG_INVALID'
        ? 'FORBIDDEN'
        : code === 'WORKER_TIMEOUT'
          ? 'UNAVAILABLE'
          : 'VALIDATION'
    : (code as AppErrorCode)
  const userMessage = typeof userMessageOrDetails === 'string' ? userMessageOrDetails : message
  const details: Record<string, unknown> = {
    ...(typeof userMessageOrDetails === 'object' && userMessageOrDetails !== null
      ? userMessageOrDetails
      : {}),
    ...extraDetails,
  }
  if (isDomainCode) details.code = code
  return new AppError(category, message, userMessage, details)
}

export function assertFound<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) {
    throw new AppError('NOT_FOUND', message)
  }
  return value
}
