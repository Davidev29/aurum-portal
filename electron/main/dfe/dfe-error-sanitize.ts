/**
 * Sanitiza mensagens de erro do portal antes de persistir/logar: nunca vaza
 * CNPJ (14 dígitos, cru ou formatado) nem chave de acesso (44 dígitos, crua ou
 * mascarada em grupos de 4).
 */
export function sanitizeDfePortalError(message: string, maxLength = 240): string {
  return (
    message
      // Chave mascarada: "1234 5678 9012 ..." (10 grupos de 4 + 4).
      .replace(/\b(?:\d{4}[\s.]?){10}\d{4}\b/g, '[REDACTED]')
      // CNPJ formatado ou sem máscara.
      .replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, '[REDACTED]')
      .replace(/\b\d{44}\b/g, '[REDACTED]')
      .replace(/\b\d{14}\b/g, '[REDACTED]')
      .slice(0, maxLength)
  )
}
