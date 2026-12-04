import { describe, expect, it } from 'vitest'
import { AppError } from '../../electron/main/errors'
import {
  XSD_VALIDATOR_FAIL_CLOSED_CODE,
  assertXsdValidationPassed,
  createFailClosedXsdValidator,
  validateXmlAgainstXsd,
  type XsdValidationResult,
} from '../../electron/main/nfse/infrastructure/xsd-validator'

describe('nfse xsd-validator scaffold', () => {
  it('retorna fail-closed quando validador real não está configurado', async () => {
    const result = await validateXmlAgainstXsd('<DPS/>', {
      ambiente: 'homologacao',
      schemaName: 'dps',
    })

    expect(result.ok).toBe(false)
    expect(result.validatedByRealEngine).toBe(false)
    expect(result.engine).toBe('placeholder-fail-closed')
    expect(result.ambiente).toBe('homologacao')
    expect(result.schemaName).toBe('dps')
    expect(result.issues[0]?.code).toBe(XSD_VALIDATOR_FAIL_CLOSED_CODE)
  })

  it('retorna erro tipado para XML vazio', async () => {
    const result = await validateXmlAgainstXsd('   ', {
      ambiente: 'producao',
      schemaName: 'dps',
    })

    expect(result.ok).toBe(false)
    expect(result.issues[0]?.code).toBe('XML_EMPTY')
  })

  it('permite injetar validador real e preserva metadados', async () => {
    const realValidator = async (): Promise<XsdValidationResult> => ({
      ok: true,
      ambiente: 'homologacao',
      schemaName: 'dps',
      schemaVersion: 'v1.01-20260209',
      schemaHash: 'sha256:real',
      issues: [],
      validatedByRealEngine: true,
      engine: 'fake-real-validator',
      validatedAt: '2026-12-03T00:00:00.000Z',
    })

    const result = await validateXmlAgainstXsd(
      '<DPS/>',
      { ambiente: 'homologacao', schemaName: 'dps' },
      { realValidator },
    )

    expect(result.ok).toBe(true)
    expect(result.validatedByRealEngine).toBe(true)
    expect(result.engine).toBe('fake-real-validator')
    expect(result.schemaHash).toBe('sha256:real')
  })

  it('throwOnPlaceholder lança AppError fail-closed', async () => {
    await expect(
      validateXmlAgainstXsd(
        '<DPS/>',
        { ambiente: 'producao', schemaName: 'dps' },
        { throwOnPlaceholder: true },
      ),
    ).rejects.toBeInstanceOf(AppError)
  })

  it('createFailClosedXsdValidator pode lançar em modo estrito', () => {
    const validator = createFailClosedXsdValidator({ throwOnPlaceholder: true })
    expect(() => validator('<DPS/>', { ambiente: 'producao', schemaName: 'dps' })).toThrow(
      AppError,
    )
  })

  it('assertXsdValidationPassed lança quando resultado não ok', () => {
    expect(() =>
      assertXsdValidationPassed({
        ok: false,
        ambiente: 'homologacao',
        schemaName: 'dps',
        schemaVersion: null,
        schemaHash: null,
        issues: [{ code: 'X', message: 'falha', severity: 'error' }],
        validatedByRealEngine: false,
        engine: 'placeholder-fail-closed',
        validatedAt: new Date().toISOString(),
      }),
    ).toThrow(/Validação XSD falhou/)
  })
})
