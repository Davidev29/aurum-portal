# ADR 0014 — Tenant = prestador; tomador filho; perfil versionado por competência com snapshot

- **Status:** Aceita; arquitetura de emissão superada em parte pelo [ADR 0019](0019-nfse-somente-coleta.md) (coleta)
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0011

## Contexto

No sistema, "cliente" = prestador de serviço. Tomador é cliente do cliente. Perfil de
serviço varia por competência e por município.

## Decisão

1. Tomador é entidade filha: tabela `nfse_tomadores` com `unique(client_id, documento)`.
2. Perfil de serviço é por prestador e versionado por vigência de competência:
   `nfse_service_profiles` (lógico) + `nfse_service_profile_versions` (imutável,
   `valid_from/valid_to`).
3. A nota congela: perfil vigente, tomador, parâmetros municipais e catálogo NBS.
4. Editar perfil cria nova versão — nunca `UPDATE` em versão já usada.
5. Se não houver versão vigente na competência, a emissão é bloqueada.
6. `nfseEmissionEnabled` entra no cadastro do cliente com autor, timestamp, motivo e
   aprovação de segundo usuário (SoD).

## Consequências

- Positiva: rastreabilidade e imutabilidade fiscal.
- Negativa: maior volume de versões; requer UI de versionamento.
