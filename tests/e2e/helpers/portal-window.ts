import type { AurumBitPortalApi } from '../../../shared/contracts'

/**
 * Janela do aplicativo dentro de `page.evaluate`: expõe o preload com tipos
 * reais (`AurumBitPortalApi`) em vez de `any`, além do DOM mínimo usado nas
 * asserções de isolamento (CSP, ausência de Node no renderer).
 *
 * Uso (somente em posição de tipo — apagado em runtime, seguro em evaluate):
 * `(globalThis as unknown as PortalTestWindow).aurumBitPortal.clients.list()`
 */
export interface PortalTestWindow {
  aurumBitPortal: AurumBitPortalApi
  location: { href: string }
  require?: unknown
  process?: unknown
}
