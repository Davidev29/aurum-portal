/**
 * Estado do Bearer observado numa partição (memória; nunca persistido).
 *
 * O token é um recurso compartilhado entre lanes da mesma partição. Cada
 * valor aceito ganha uma GERAÇÃO; um resultado 401 carrega a geração do token
 * que ele de fato usou. Assim um 401 atrasado da lane A não apaga o token
 * novo que a lane B acabou de renovar (invariante I4 do desenho da fonte de
 * token). Tudo aqui é puro: relógio entra por parâmetro.
 */
export interface TokenCapturado {
  valor: string
  /** Expiração do JWT (ms) ou null para token opaco. */
  expMs: number | null
  /** Sobe a cada token NOVO aceito; repetir o mesmo valor não gera nova. */
  geracao: number
}

/** Token ainda utilizável no instante dado (opaco sem exp é aceito). */
export function tokenUtilizavel(
  token: TokenCapturado | null | undefined,
  agoraMs: number,
): boolean {
  if (!token) return false
  return token.expMs === null || token.expMs > agoraMs
}

/**
 * Estado a gravar ao observar `valor`: mesmo token mantém a geração (só
 * atualiza o exp conhecido); token diferente abre uma geração nova.
 */
export function aoObservarToken(
  atual: TokenCapturado | null | undefined,
  observado: { valor: string; expMs: number | null },
): TokenCapturado {
  if (atual && atual.valor === observado.valor) {
    return { ...atual, expMs: observado.expMs ?? atual.expMs }
  }
  return { ...observado, geracao: (atual?.geracao ?? 0) + 1 }
}

/**
 * Um 401 só pode esquecer o token que ele de fato usou. Sem geração conhecida
 * (chamador antigo) ou sem token atual, a invalidação é permitida.
 */
export function podeInvalidar(
  atual: TokenCapturado | null | undefined,
  geracaoUsada: number | undefined,
): boolean {
  if (!atual) return true
  if (geracaoUsada === undefined) return true
  return atual.geracao === geracaoUsada
}
