import { AppError } from '../../errors'

export type XsdValidationAmbiente = 'producao' | 'homologacao'

export type NfseXsdSchemaName =
  | 'dps'
  | 'nfse'
  | 'pedRegEvento'
  | 'evento'
  | (string & {})

export interface XsdValidationIssue {
  code: string
  message: string
  /** Caminho XPath/local quando o validador real fornecer. */
  path?: string | null
  line?: number | null
  column?: number | null
  severity: 'error' | 'warning'
}

export interface XsdValidationResult {
  ok: boolean
  ambiente: XsdValidationAmbiente
  schemaName: NfseXsdSchemaName
  /** Identificador/versão do XSD usado; PENDENTE no placeholder. */
  schemaVersion: string | null
  /** SHA-256 do pacote/arquivo XSD usado; PENDENTE no placeholder. */
  schemaHash: string | null
  issues: XsdValidationIssue[]
  /** true quando a validação foi executada por validador real (não placeholder). */
  validatedByRealEngine: boolean
  engine: string
  validatedAt: string
}

export interface XsdValidatorInput {
  ambiente: XsdValidationAmbiente
  schemaName: NfseXsdSchemaName
  /** Permite apontar pacote XSD específico por ambiente/versão. */
  schemaPath?: string | null
  schemaVersion?: string | null
  schemaHash?: string | null
}

export type XsdValidatorFn = (
  xml: string,
  input: XsdValidatorInput,
) => Promise<XsdValidationResult> | XsdValidationResult

export interface XsdValidatorOptions {
  /**
   * Validador real injetável (ex.: wrapper para xmllint, libxml2, java xerces).
   * Quando ausente, usa placeholder fail-closed.
   */
  realValidator?: XsdValidatorFn
  /** Quando true, o placeholder lança AppError em vez de retornar ok:false. */
  throwOnPlaceholder?: boolean
}

const FAIL_CLOSED_CODE = 'XSD_VALIDATOR_NOT_CONFIGURED'

function nowIso(): string {
  return new Date().toISOString()
}

function baseResult(
  input: XsdValidatorInput,
  overrides: Partial<XsdValidationResult>,
): XsdValidationResult {
  return {
    ok: false,
    ambiente: input.ambiente,
    schemaName: input.schemaName,
    schemaVersion: input.schemaVersion ?? null,
    schemaHash: input.schemaHash ?? null,
    issues: [],
    validatedByRealEngine: false,
    engine: 'placeholder-fail-closed',
    validatedAt: nowIso(),
    ...overrides,
  }
}

/**
 * Placeholder fail-closed: NÃO valida contra XSD real.
 *
 * Objetivo: fornecer contrato estável para wiring futuro sem fingir conformidade.
 * Em produção, a ausência de validador real deve bloquear o fluxo antes de
 * assinar/enviar (fail-closed).
 *
 * TODO: implementar validador real por ambiente, carregando o pacote XSD
 * correspondente ao manifesto de versões e verificando hash antes de validar.
 * CONFIRMAR NO XSD/NT: schema raiz por tipo (DPS/NFSe/PedRegEvento), imports,
 * namespaces e versão exata por ambiente (Produção vs Produção Restrita).
 */
export function createFailClosedXsdValidator(
  options: { throwOnPlaceholder?: boolean } = {},
): XsdValidatorFn {
  return (xml: string, input: XsdValidatorInput): XsdValidationResult => {
    if (!xml || !xml.trim()) {
      const empty = baseResult(input, {
        issues: [
          {
            code: 'XML_EMPTY',
            message: 'XML vazio para validação XSD.',
            severity: 'error',
          },
        ],
      })
      if (options.throwOnPlaceholder) {
        throw new AppError('VALIDATION', 'XML vazio para validação XSD')
      }
      return empty
    }

    const result = baseResult(input, {
      ok: false,
      issues: [
        {
          code: FAIL_CLOSED_CODE,
          message:
            'Validador XSD real não configurado. Validação oficial não executada (fail-closed). ' +
            'Configure um realValidator com o pacote XSD do ambiente/versão correto.',
          severity: 'error',
        },
      ],
    })

    if (options.throwOnPlaceholder) {
      throw new AppError(
        'UNAVAILABLE',
        'Validador XSD real não configurado (fail-closed). Emissão/bloqueio deve impedir avanço sem XSD oficial.',
      )
    }

    return result
  }
}

export async function validateXmlAgainstXsd(
  xml: string,
  input: XsdValidatorInput,
  options: XsdValidatorOptions = {},
): Promise<XsdValidationResult> {
  if (options.realValidator) {
    const result = await options.realValidator(xml, input)
    return {
      ...result,
      ambiente: input.ambiente,
      schemaName: input.schemaName,
      schemaVersion: result.schemaVersion ?? input.schemaVersion ?? null,
      schemaHash: result.schemaHash ?? input.schemaHash ?? null,
      validatedAt: result.validatedAt || nowIso(),
    }
  }

  const placeholder = createFailClosedXsdValidator({
    throwOnPlaceholder: options.throwOnPlaceholder,
  })
  return await placeholder(xml, input)
}

export function assertXsdValidationPassed(result: XsdValidationResult): void {
  if (!result.ok) {
    const first = result.issues[0]
    const detail = first ? `${first.code}: ${first.message}` : 'falha desconhecida'
    throw new AppError(
      result.validatedByRealEngine ? 'VALIDATION' : 'UNAVAILABLE',
      `Validação XSD falhou (${result.schemaName}/${result.ambiente}): ${detail}`,
    )
  }
}

export const XSD_VALIDATOR_FAIL_CLOSED_CODE = FAIL_CLOSED_CODE
