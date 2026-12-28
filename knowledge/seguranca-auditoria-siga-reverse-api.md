---
title: Segurança e auditoria — API reverse SIGA (DF-e saída)
type: note
tags:
  - dfe
  - sefaz-ce
  - siga
  - seguranca
  - auditoria
permalink: aurumbit-portal/seguranca-auditoria-siga-reverse-api
---

# Segurança e auditoria — API reverse SIGA (DF-e saída)

- [proposta] Seção de segurança e auditoria do plano de criação de uma API reverse-engineered
  do SIGA para coleta de saída (NF-e 55/NFC-e 65). Documento completo em
  `docs/estudos/SEGURANCA_AUDITORIA_SIGA_REVERSE_API.md`.
- [ameacas] Exposição de endpoints não oficiais, vazamento de Bearer/cookies, PII (CNPJ, chaves,
  valores), captcha, zip bomb, replay de status terminal, abuso de rate limit, tampering da
  trilha, partição persistente.
- [controles] RBAC/SoD, auditoria append-only com autoria, cofre, redação, allowlist mTLS, teto
  de download, parser fail-closed, lease durável, proveniência nos jobs, breaker de rate limit.
- [credenciais] Bearer só no main, geração com invalidação CAS, cookies escopados por host,
  partição isolada, certificado no cofre, rotação via Keycloak.
- [rate-limit] Quota SVRS ~10/h por IP, contador único em `dfe_orcamentos`, breaker escalonado
  1h→6h, pausa da lane de chaves, proibido spoofing de IP/headers.
- [integridade] XMLDSig, DV mod-11, posse por `dfe-ownership`, idempotência, não sobrescrever
  arquivos, tetos HTTP/inflate, DOCTYPE/ENTITY recusados.
- [lgpd] Cookies persistentes, acervo em claro (gap), consentimento, retenção/expurgo pendente
  de compliance, exclusão com tombstone.
- [auditoria-gaps] Campos ausentes na trilha DF-e: `actor_auth_method`, `protocolo_do_portal`,
  `origin_ip`; migração para cadeia append-only com autoria pendente.
- [go-no-go] 16 critérios de aceite P0; calibração viva em 1 empresa CE.
- [residuais] Remoção física da trilha, SHA-1, cadeia ICP-Brasil não validada, operador único,
  acervo em claro.
- [compliance] 8 decisões dependem de jurídico/compliance; segurança não substitui.

- relates_to [[Módulo DF-e]]
- relates_to [[Segurança e Cofre]]
- relates_to [[Calibração da fonte SIGA (gaps mapeados)]]
- relates_to [[Portal SIGA CE e NF-e por chave]]
