import { describe, expect, it } from 'vitest'
import {
  MANDATE_UI_STRINGS,
  autoProtocolLabel,
  mandateStateLabel,
  mandateUiState,
  validateConsentAt,
  validateMandateId,
} from '@/lib/files/anchor-geometry'
import { MANDATE_ID_MAX } from '@shared/constants'

describe('files-mandate-ui — mapa de estados e rótulos', () => {
  it('distingue mandato ativo, desativado e ausente', () => {
    expect(mandateUiState(null)).toBe('missing')
    expect(mandateUiState(undefined)).toBe('missing')
    expect(mandateUiState({ active: true })).toBe('active')
    expect(mandateUiState({ active: false })).toBe('inactive')
  })

  it('usa strings pt-BR exatas para os estados', () => {
    expect(mandateStateLabel('active')).toBe('Mandato ativo')
    expect(mandateStateLabel('inactive')).toBe('Mandato desativado')
    expect(mandateStateLabel('missing')).toBe('Sem mandato — é necessária conferência')
    expect(MANDATE_UI_STRINGS.title).toBe('Mandato para esta obrigação')
    expect(MANDATE_UI_STRINGS.autoProtocol).toBe('Protocolar direto')
    expect(MANDATE_UI_STRINGS.inherited).toBe('Herda o padrão global')
    expect(MANDATE_UI_STRINGS.save).toBe('Salvar mandato')
    expect(MANDATE_UI_STRINGS.required).toContain('Atenção necessária')
  })

  it('mostra o badge correto no cartão verde', () => {
    expect(autoProtocolLabel({ enabled: true }, false)).toBe('1 clique')
    expect(autoProtocolLabel({ enabled: false }, true)).toBe('Conferência')
    expect(autoProtocolLabel(null, true)).toBe('Herda o padrão global')
    expect(autoProtocolLabel(null, false)).toBe('Conferência')
  })
})

describe('files-mandate-ui — validação do mandato', () => {
  it('aceita um identificador válido', () => {
    expect(validateMandateId('MANDATO-2026-001')).toBeNull()
    expect(validateMandateId('  MANDATO-2026-001  ')).toBeNull()
  })

  it('rejeita vazio, longo demais e caracteres de controle', () => {
    expect(validateMandateId('   ')).toBe('Informe o identificador do mandato.')
    expect(validateMandateId('x'.repeat(MANDATE_ID_MAX + 1))).toBe(
      `O identificador deve ter no máximo ${MANDATE_ID_MAX} caracteres.`,
    )
    const withControl = 'abc' + String.fromCharCode(0) + 'def'
    expect(validateMandateId(withControl)).toBe('O identificador contém caracteres inválidos.')
  })

  it('valida a data de consentimento sem exigir que ela exista', () => {
    expect(validateConsentAt('')).toBeNull()
    expect(validateConsentAt('2026-11-28')).toBeNull()
    expect(validateConsentAt('2026-11-28T12:00:00.000Z')).toBeNull()
    expect(validateConsentAt('28/11/2026')).toBe('Informe uma data válida.')
  })
})
