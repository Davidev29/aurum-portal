# ADR 0017 — Fail-closed e auditoria bloqueante; sem "modo livre" de certificado

- **Status:** Aceito
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0004/0005 (cofre), 0011

## Contexto

Emissão fiscal tem consequência jurídica. Mandato vencido, cofre bloqueado, chain inválida
ou leiaute desconhecido não podem permitir assinatura/envio. A trilha precisa ser
bloqueante, não apenas detectiva.

## Decisão

1. Fail-closed: cofre bloqueado, mandato vencido, chain inválida, leiaute desconhecido
   ou catálogo ausente ⇒ nenhuma assinatura e nenhuma requisição.
2. Trilha estendida com campos: `timestamp_utc` (NTP), `actor_id` nominal, `client_id`
   (prestador), `mandate_id`, `resource`, `action`, `outcome`, `session_id`,
   `correlation_id`, `protocolo_do_portal`, `hash_do_documento`,
   `actor_certificate_thumbprint`, `on_behalf_of`, `approver_id`, `id_dps`,
   `idempotency_key`, `chave_acesso_hash`, `previous_hash`/`event_hash`.
3. `verifyChain()` bloqueante no boot; outbox para auditoria.
4. RBAC + ABAC + SoD: administrador não emite; quem habilita não aprova a própria
   habilitação; quem emite não aprova cancelamento de alto valor; auditor somente
   leitura. Negar por padrão.
5. Redação: PFX, senha, PIN, token, cookie, `Authorization`, PEM, XML cru e chave de
   acesso completa nunca entram em log/auditoria/UI.
6. Revogação vale na próxima requisição (cache invalidado em ≤ 60 s), nunca só no
   próximo login.

## Consequências

- Positiva: postura fail-closed; trilha auditável.
- Negativa: depende de parecer jurídico/AC para retenção e LGPD.
