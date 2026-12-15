# ADR 0013 — Fila persistente com lease, idempotência e consulta pré-retry

- **Status:** Aceita; arquitetura de emissão superada em parte pelo [ADR 0019](0019-nfse-somente-coleta.md) (coleta)
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0009 (fila document_jobs), 0011

## Contexto

Emissão síncrona pode falhar por timeout/429 após aceite. Reenviar geraria duplicidade
de ISS. Necessário idempotência e consulta pré-retry.

## Decisão

1. Tabela `nfse_jobs` com `idempotency_key` única, `kind`, `status`, `attempts`,
   `lease_until`, `payload_hash`, `leiauteVersion`.
2. `idempotency_key` persistida; reenviar a mesma requisição devolve o mesmo `jobId`.
3. Antes de qualquer retry após timeout: `HEAD/GET /dps/{id}`; se a nota já existe,
   adotar a chave; nunca gerar novo número.
4. Backoff exponencial com jitter; `429` respeita `Retry-After`; `4xx` de regra fiscal
   e `E0718` são permanentes.
5. `leaseUntil` (10 min, renovação a cada 3 min) por `(cliente, série)` e por
   certificado; concorrência 1 por prestador, teto global configurável.
6. Número consumido por rejeição fiscal gera gap auditado; nunca reutilizado.
   Homologação e produção têm contadores separados.

## Consequências

- Positiva: evita duplicidade; recuperável.
- Negativa: complexidade operacional; DLQ exige revisão humana.
