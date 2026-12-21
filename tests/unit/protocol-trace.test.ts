import { describe, expect, it } from 'vitest'
import {
  formatProtocolTrace,
  isProtocolTraceCode,
  protocolTraceBody,
  PROTOCOL_TRACE_ALPHABET,
} from '../../shared/protocol-trace'

describe('código de rastreio do protocolo (AUR-XXXXXX-000)', () => {
  it('monta o formato com sequência de 3 dígitos e reinicia em 999', () => {
    expect(formatProtocolTrace('ABC234', 7)).toBe('AUR-ABC234-007')
    expect(formatProtocolTrace('ABC234', 999)).toBe('AUR-ABC234-999')
    expect(formatProtocolTrace('ABC234', 1000)).toBe('AUR-ABC234-000')
    expect(formatProtocolTrace('ABC234', 1234)).toBe('AUR-ABC234-234')
  })

  it('gera 6 caracteres do alfabeto sem ambiguidade visual', () => {
    const low = protocolTraceBody(() => 0)
    expect(low).toBe('AAAAAA')
    const high = protocolTraceBody(() => 0.999999)
    expect(high).toHaveLength(6)
    expect([...high].every((char) => PROTOCOL_TRACE_ALPHABET.includes(char))).toBe(true)
    expect(high).toBe(PROTOCOL_TRACE_ALPHABET.slice(-1).repeat(6))
  })

  it('valida códigos novos e os retro-preenchidos em hex', () => {
    expect(isProtocolTraceCode('AUR-ABC234-007')).toBe(true)
    expect(isProtocolTraceCode('AUR-00A1F3-042')).toBe(true)
    expect(isProtocolTraceCode('aur-abc234-007')).toBe(true)
    expect(isProtocolTraceCode('AUR-ABC23-007')).toBe(false)
    expect(isProtocolTraceCode('AUR-ABC234-7')).toBe(false)
    expect(isProtocolTraceCode('PV-202611-ABCDEFGH-01')).toBe(false)
    expect(isProtocolTraceCode(null)).toBe(false)
  })
})
