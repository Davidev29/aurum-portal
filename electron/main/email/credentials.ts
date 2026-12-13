import type { AppDatabase } from '../db/database'
import type { VaultService } from '../vault/service'
import { getEmailCredential, upsertEmailCredential } from './repository'

export type EmailSecretKind = 'password' | 'access_token' | 'refresh_token'

/** Cifra e grava um segredo de conta. O valor em claro nunca toca o banco. */
export function saveEmailSecret(
  db: AppDatabase,
  vault: VaultService,
  accountId: string,
  kind: EmailSecretKind,
  value: string,
  expiresAt?: string | null,
): void {
  const secretEnc = vault.sealEmailSecret(accountId, kind, value)
  upsertEmailCredential(db, {
    accountId,
    kind,
    secretEnc,
    vaultRef: `email_accounts:${accountId}:${kind}`,
    expiresAt: expiresAt ?? null,
  })
}

/** Lê e decifra um segredo de conta; null quando não configurado. */
export function readEmailSecret(
  db: AppDatabase,
  vault: VaultService,
  accountId: string,
  kind: EmailSecretKind,
): string | null {
  const row = getEmailCredential(db, accountId, kind)
  if (!row) return null
  return vault.openEmailSecret(accountId, kind, row.secretEnc)
}
