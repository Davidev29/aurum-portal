import { AppError } from '../../errors'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'

export type XsdValidationAmbiente = 'producao' | 'homologacao'

export type NfseXsdSchemaName = 'dps' | 'nfse' | 'pedRegEvento' | 'evento' | (string & {})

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

/**
 * Resolve o diretório dos XSD vendored. Ordem: env NFSE_XSD_DIR, depois
 * resources/nfse-xsd/<versão> relativo ao cwd, depois relativo a este módulo.
 */
export function resolveXsdDir(version: string = 'v1.01'): string | null {
  const candidates = [
    process.env.NFSE_XSD_DIR,
    path.resolve(process.cwd(), 'resources', 'nfse-xsd', version),
    path.resolve(process.cwd(), 'resources', 'nfse-xsd', 'v1.01'),
    path.resolve(__dirname, '..', '..', '..', '..', 'resources', 'nfse-xsd', version),
  ].filter(Boolean) as string[]
  for (const c of candidates) {
    if (existsSync(path.join(c, 'DPS_v1.01.xsd'))) return c
  }
  return null
}

/**
 * Validador XSD real baseado em Python + xmlschema (dev/homologação).
 * Retorna null se python/xmlschema indisponíveis. Em produção, substituir por
 * validador nativo (libxml2-wasm ou binário vendored) — esta função é ponte.
 */
export function createPythonXsdValidator(xsdDir?: string | null): XsdValidatorFn | null {
  const dir = xsdDir ?? resolveXsdDir('v1.01')
  if (!dir) return null
  let pythonBin = process.env.NFSE_PYTHON_BIN || 'python'
  try {
    execFileSync(pythonBin, ['-c', 'import xmlschema; print("ok")'], {
      stdio: 'pipe',
      timeout: 5000,
    })
  } catch {
    // tenta python3
    try {
      execFileSync('python3', ['-c', 'import xmlschema; print("ok")'], {
        stdio: 'pipe',
        timeout: 5000,
      })
      pythonBin = 'python3'
    } catch {
      return null
    }
  }
  const schemaPath = path.join(dir, 'DPS_v1.01.xsd')
  if (!existsSync(schemaPath)) return null

  return (xml: string, input: XsdValidatorInput): XsdValidationResult => {
    const tmpXml = path.join(dir, '__validate_tmp.xml')
    try {
      // escreve XML temporário
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fs = require('node:fs') as typeof import('node:fs')
      fs.writeFileSync(tmpXml, xml, 'utf8')
      const script = `import xmlschema, json, sys
try:
    sch = xmlschema.XMLSchema(r"${schemaPath.replace(/\\/g, '/')}")
    sch.validate(r"${tmpXml.replace(/\\/g, '/')}")
    print(json.dumps({"ok": True}))
except Exception as e:
    print(json.dumps({"ok": False, "message": str(e)}))
`
      const out = execFileSync(pythonBin, ['-c', script], { stdio: 'pipe', timeout: 30000 })
      const parsed = JSON.parse(out.toString('utf8').trim() || '{"ok":false,"message":"sem saida"}')
      const issues: XsdValidationIssue[] = parsed.ok
        ? []
        : [
            {
              code: 'XSD_VALIDATION_ERROR',
              message: String(parsed.message ?? 'falha XSD'),
              severity: 'error',
            },
          ]
      return {
        ok: parsed.ok === true,
        ambiente: input.ambiente,
        schemaName: input.schemaName,
        schemaVersion: input.schemaVersion ?? 'v1.01',
        schemaHash: input.schemaHash ?? null,
        issues,
        validatedByRealEngine: true,
        engine: 'python-xmlschema',
        validatedAt: new Date().toISOString(),
      }
    } catch (e) {
      return {
        ok: false,
        ambiente: input.ambiente,
        schemaName: input.schemaName,
        schemaVersion: input.schemaVersion ?? 'v1.01',
        schemaHash: input.schemaHash ?? null,
        issues: [
          {
            code: 'XSD_VALIDATOR_ERROR',
            message: e instanceof Error ? e.message : String(e),
            severity: 'error',
          },
        ],
        validatedByRealEngine: true,
        engine: 'python-xmlschema',
        validatedAt: new Date().toISOString(),
      }
    } finally {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const fs = require('node:fs') as typeof import('node:fs')
        if (existsSync(tmpXml)) fs.unlinkSync(tmpXml)
      } catch {
        /* best-effort */
      }
    }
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
