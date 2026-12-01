/** Normalizações de identificadores civis usadas pelo Robô e pelo Main. */
export function onlyDigits(value: string): string {
  return value.replace(/\D+/g, '')
}

export function isValidCnpj(value: string): boolean {
  const digits = onlyDigits(value)
  if (digits.length !== 14 || /^(\d)\1{13}$/.test(digits)) return false
  const calc = (slice: string, weights: number[]): number => {
    const sum = [...slice].reduce((acc, char, index) => acc + Number(char) * weights[index]!, 0)
    const rest = sum % 11
    return rest < 2 ? 0 : 11 - rest
  }
  const firstDigit = calc(digits.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  const secondDigit = calc(digits.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2])
  return firstDigit === Number(digits[12]) && secondDigit === Number(digits[13])
}

/** Rejeita campos com mais de um CNPJ válido, para não escolher um por acaso. */
export function extractUniqueCnpj(value: string): string | null {
  const digits = onlyDigits(value)
  const candidates = new Set<string>()
  if (digits.length === 14 && isValidCnpj(digits)) candidates.add(digits)
  if (digits.length > 14) {
    for (let start = 0; start <= digits.length - 14; start += 1) {
      const candidate = digits.slice(start, start + 14)
      if (isValidCnpj(candidate)) candidates.add(candidate)
    }
  }
  return candidates.size === 1 ? [...candidates][0]! : null
}

/** Comparação forte, ignorando apenas acentos, caixa, espaços e pontuação. */
export function clientLegalNameMatches(extracted: string, registered: string): boolean {
  const normalize = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
  let candidate = normalize(extracted)
  for (const prefix of ['NOMERAZAOSOCIAL', 'RAZAOSOCIAL', 'NOMEEMPRESARIAL']) {
    if (candidate.startsWith(prefix)) {
      candidate = candidate.slice(prefix.length)
      break
    }
  }
  return candidate.length > 0 && candidate === normalize(registered)
}
