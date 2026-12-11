import { describe, expect, it } from 'vitest'
import { createSeedingProgressGate } from '@/lib/files/progress-gate'

describe('createSeedingProgressGate', () => {
  it('ignora eventos antes de qualquer operação iniciada aqui', () => {
    const gate = createSeedingProgressGate()
    expect(gate.accept({ phase: 'start' })).toBe(false)
    expect(gate.accept({ phase: 'client' })).toBe(false)
    expect(gate.accept({ phase: 'done' })).toBe(false)
    expect(gate.accept({ phase: 'error' })).toBe(false)
  })

  it('só aceita client/done depois de um start da operação corrente', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    expect(gate.accept({ phase: 'client' })).toBe(false)
    expect(gate.accept({ phase: 'done' })).toBe(false)
    expect(gate.accept({ phase: 'start' })).toBe(true)
    expect(gate.accept({ phase: 'client' })).toBe(true)
    expect(gate.accept({ phase: 'done' })).toBe(true)
  })

  it('descarta done/error de semeadura disparada por outra operação (sem start)', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    // Outra operação (ex.: salvar cliente) emite client/done sem start.
    expect(gate.accept({ phase: 'client' })).toBe(false)
    expect(gate.accept({ phase: 'done' })).toBe(false)
    // A operação corrente continua aguardando o próprio start.
    expect(gate.accept({ phase: 'start' })).toBe(true)
  })

  it('não aceita start repetido nem desfecho duplicado', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    expect(gate.accept({ phase: 'start' })).toBe(true)
    expect(gate.accept({ phase: 'start' })).toBe(false)
    expect(gate.accept({ phase: 'error' })).toBe(true)
    expect(gate.accept({ phase: 'done' })).toBe(false)
    expect(gate.accept({ phase: 'error' })).toBe(false)
  })

  it('finish mantém a correlação para um done tardio, mas não para um start alheio', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    expect(gate.accept({ phase: 'start' })).toBe(true)
    gate.finish()
    expect(gate.accept({ phase: 'start' })).toBe(false)
    expect(gate.accept({ phase: 'client' })).toBe(false)
    expect(gate.accept({ phase: 'done' })).toBe(true)
  })

  it('finish sem start encerra a espera: evento de outra operação não entra', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    gate.finish()
    expect(gate.accept({ phase: 'start' })).toBe(false)
    expect(gate.accept({ phase: 'done' })).toBe(false)
  })

  it('reset encerra a correlação e begin abre uma nova janela', () => {
    const gate = createSeedingProgressGate()
    gate.begin()
    expect(gate.accept({ phase: 'start' })).toBe(true)
    gate.reset()
    expect(gate.accept({ phase: 'done' })).toBe(false)
    gate.begin()
    expect(gate.accept({ phase: 'start' })).toBe(true)
    expect(gate.accept({ phase: 'error' })).toBe(true)
  })
})
