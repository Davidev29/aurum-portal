import { describe, expect, it } from 'vitest'
import { dfeEventoLabel, dfeEventoStatusDisplay } from '../../src/lib/dfe-format'

describe('rótulos de eventos DF-e na UI', () => {
  it('traduz os códigos conhecidos e cai na descrição quando desconhecido', () => {
    expect(dfeEventoLabel('110111')).toBe('Cancelamento')
    expect(dfeEventoLabel('110110')).toBe('Carta de Correção')
    expect(dfeEventoLabel('210200')).toBe('Confirmação da Operação')
    expect(dfeEventoLabel('210210')).toBe('Ciência da Operação')
    expect(dfeEventoLabel('999999', 'Evento municipal')).toBe('Evento municipal')
    expect(dfeEventoLabel('999999')).toBe('Evento 999999')
    expect(dfeEventoLabel(null)).toBe('Evento')
  })

  it('status de absorção tem texto próprio (nunca só cor)', () => {
    expect(dfeEventoStatusDisplay('aplicado')).toMatchObject({ label: 'Aplicado à nota' })
    expect(dfeEventoStatusDisplay('pendente')).toMatchObject({ label: 'Aguardando nota' })
    expect(dfeEventoStatusDisplay('ignorado')).toMatchObject({ label: 'Informativo' })
    expect(dfeEventoStatusDisplay('outro')).toMatchObject({ label: 'outro' })
  })
})
