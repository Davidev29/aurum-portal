/**
 * Estado de bloqueio do cofre compartilhado entre o IPC (`app:lock`/`app:unlock`)
 * e os workers autônomos. Antes cada worker recebia `() => true` e continuava
 * abrindo sessões de portal mesmo depois de o operador bloquear o aplicativo.
 */
let vaultUnlocked = true

export function isAppVaultUnlocked(): boolean {
  return vaultUnlocked
}

export function setAppVaultUnlocked(value: boolean): void {
  vaultUnlocked = value
}
